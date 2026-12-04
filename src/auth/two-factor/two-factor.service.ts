import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { authenticator } from 'otplib';
import { DomainError } from '../../common/errors/domain.error';
import { User } from '../../user/entities/user.entity';
import { UserService } from '../../user/service/user.service';
import {
  RECOVERY_CODE_LENGTH,
  deriveRecoveryCodeHmacKey,
  generateRecoveryCodes,
  hashRecoveryCode,
} from './recovery-code';
import { decryptTotpSecret, encryptTotpSecret } from './totp-cipher';

/**
 * Failed activations allowed against a pending secret before it is purged and
 * the user has to re-enroll (#566, S3). Same budget as the email-change code
 * family, which faces the same retyping friction.
 */
export const TWO_FACTOR_MAX_ATTEMPTS = 5;

/** Symmetric TOTP time tolerance in time steps (one step of 30 s each side). */
const TOTP_WINDOW_STEPS = 1;

export interface TwoFactorEnrollment {
  secret: string;
  otpauthUrl: string;
}

export interface TwoFactorActivation {
  twoFactorEnabled: true;
  /** Plaintext recovery codes, shown exactly once in this response. */
  recoveryCodes: string[];
}

export interface TwoFactorDisable {
  twoFactorEnabled: false;
}

@Injectable()
export class TwoFactorService {
  private readonly logger = new Logger(TwoFactorService.name);

  /** Cloned with a ±1 step window so clock drift between phone and server
   * does not reject a valid code; the global preset stays untouched. */
  private readonly totp = authenticator.clone({ window: TOTP_WINDOW_STEPS });

  private recoveryCodeHmacKey?: Buffer;

  constructor(
    private readonly userService: UserService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Generates a new pending secret and returns it exactly once, together with
   * the `otpauth://` URL for the QR code. Re-enrolling replaces any previous
   * secret and leaves two-factor disabled until the new secret is activated.
   */
  async enroll(userId: string, email: string): Promise<TwoFactorEnrollment> {
    const user = await this.userService.findById(userId);

    // An active factor is a credential in production: enrolling again would
    // silently replace its secret and disable it (#574). Replacing an active
    // factor must be an explicit lifecycle action (disable, #570), never a
    // side effect of opening the profile card.
    if (user.twoFactorEnabled) {
      throw DomainError.fromKind('TWO_FACTOR_ALREADY_ACTIVE');
    }

    const secret = authenticator.generateSecret();
    const otpauthUrl = authenticator.keyuri(email, this.configService.get<string>('TOTP_ISSUER', 'api-user'), secret);
    const encrypted = encryptTotpSecret(secret, this.encryptionPassword);

    // Atomic close of the check-then-act window: the conditional write only
    // matches a still-disabled factor, so a concurrent activate that flips
    // the flag after the read above leaves the active secret intact (#574).
    if (!(await this.userService.startTwoFactorEnrollment(userId, encrypted))) {
      throw DomainError.fromKind('TWO_FACTOR_ALREADY_ACTIVE');
    }

    return { secret, otpauthUrl };
  }

  /**
   * Confirms the pending secret with a code from the authenticator app. A wrong
   * code burns one attempt; exhausting the budget purges the secret so the
   * enrollment dies instead of being brute-forced.
   *
   * A successful activation mints the recovery-code set and persists only its
   * hashes — the plaintext codes leave the server exclusively through this
   * response, once.
   */
  async activate(userId: string, code: string): Promise<TwoFactorActivation> {
    const user = await this.userService.findById(userId, { includeTwoFactorSecret: true });

    if (!user.twoFactorSecret || (user.twoFactorAttempts ?? 0) >= TWO_FACTOR_MAX_ATTEMPTS) {
      throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
    }

    let secret: string;
    try {
      secret = decryptTotpSecret(user.twoFactorSecret, this.encryptionPassword);
    } catch {
      // An undecryptable ciphertext (e.g. after an ENCRYPTION_PASSWORD
      // rotation) is not a usable enrollment.
      throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
    }
    if (this.totp.verify({ token: code, secret })) {
      const recoveryCodes = generateRecoveryCodes();
      await this.userService.update(userId, {
        twoFactorEnabled: true,
        twoFactorAttempts: 0,
        recoveryCodeHashes: recoveryCodes.map((recoveryCode) =>
          hashRecoveryCode(recoveryCode, userId, this.recoveryCodeKey),
        ),
      } as Partial<User>);
      return { twoFactorEnabled: true, recoveryCodes };
    }

    const attempts = (user.twoFactorAttempts ?? 0) + 1;
    if (attempts >= TWO_FACTOR_MAX_ATTEMPTS) {
      // A residual race stays benign: two concurrent final attempts can both
      // purge, and the second purge is a no-op on an already-purged document.
      await this.userService.purgeTwoFactorEnrollment(userId);
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CODE');
    }

    await this.userService.incrementTwoFactorAttempts(userId);
    throw DomainError.fromKind('INVALID_TWO_FACTOR_CODE');
  }

  /**
   * Replaces the whole recovery-code set. The plaintext codes are returned
   * exactly once; every previous code stops being valid because the stored
   * hash array is replaced in a single write. Replacing requires an active
   * factor — there is nothing to recover into otherwise — and the current
   * password, so a stolen bearer token cannot mint a durable credential.
   */
  async regenerateRecoveryCodes(userId: string, currentPassword: string): Promise<string[]> {
    const user = await this.userService.findById(userId, { includePassword: true });

    // Enrollment state first: a cheap field check must never depend on a
    // secret comparison.
    if (!user.twoFactorEnabled) {
      throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
    }

    if (!(await this.userService.validatePassword(currentPassword, user.password))) {
      throw DomainError.fromKind('INVALID_CREDENTIALS');
    }

    const recoveryCodes = generateRecoveryCodes();
    await this.userService.replaceRecoveryCodes(
      userId,
      recoveryCodes.map((recoveryCode) => hashRecoveryCode(recoveryCode, userId, this.recoveryCodeKey)),
    );
    return recoveryCodes;
  }

  private get recoveryCodeKey(): Buffer {
    this.recoveryCodeHmacKey ??= deriveRecoveryCodeHmacKey(this.encryptionPassword);
    return this.recoveryCodeHmacKey;
  }

  /**
   * Removes the second factor after a double identity proof: the current
   * password and one live factor, TOTP code or recovery code (#570).
   *
   * A rejected attempt purges nothing and never spends the activation attempt
   * counter: that budget belongs to pending enrollments, and letting failed
   * guesses drain it would turn brute force into a way to drop the factor
   * without proving identity.
   *
   * @throws {DomainError} TWO_FACTOR_NOT_ENROLLED when the factor is inactive.
   * @throws {DomainError} INVALID_CREDENTIALS when the password does not match.
   * @throws {DomainError} INVALID_TWO_FACTOR_CODE when neither factor settles.
   */
  async disable(userId: string, currentPassword: string, code: string): Promise<TwoFactorDisable> {
    const user = await this.userService.findById(userId, {
      includePassword: true,
      includeTwoFactorSecret: true,
      includeRecoveryCodeHashes: true,
    });

    if (!user.twoFactorEnabled) {
      throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
    }

    if (!(await this.userService.validatePassword(currentPassword, user.password))) {
      throw DomainError.fromKind('INVALID_CREDENTIALS');
    }

    if (!(await this.settleLiveFactor(user, code))) {
      this.warnOnUnrecoverableFactor(user);
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CODE');
    }

    // One write for the whole purge: ciphertext, recovery hashes and state
    // flags go together, so no reusable material survives the disable.
    await this.userService.purgeTwoFactorEnrollment(userId);
    return { twoFactorEnabled: false };
  }

  /**
   * Settles either live factor: the TOTP code against the active secret, or a
   * recovery code matched against the loaded hashes.
   *
   * The recovery code is compared, never consumed: the purge that follows
   * destroys the whole set anyway, so a consume-then-purge pair would only add
   * a write that can fail on its own and strand the user with a spent code and
   * a live factor.
   */
  private async settleLiveFactor(user: User, code: string): Promise<boolean> {
    if (await this.settleLiveFactorWithTotp(user, code)) {
      return true;
    }
    if (code.length !== RECOVERY_CODE_LENGTH) {
      return false;
    }
    const submitted = hashRecoveryCode(code, user.id, this.recoveryCodeKey);
    return (user.recoveryCodeHashes ?? []).includes(submitted);
  }

  /**
   * An active factor with neither a usable secret nor a single recovery code
   * can settle no proof, so the account can neither log in nor drop the
   * factor. Nothing here may bypass the identity proof; the log line makes the
   * state visible for the operator path that #570 explicitly defers.
   */
  private warnOnUnrecoverableFactor(user: User): void {
    if ((user.recoveryCodeHashes ?? []).length) {
      return;
    }
    if (user.twoFactorSecret) {
      try {
        decryptTotpSecret(user.twoFactorSecret, this.encryptionPassword);
        return;
      } catch {
        // Undecryptable secret and no codes left: the unrecoverable state.
      }
    }
    this.logger.warn(
      `Two-factor disable cannot be verified for user ${user.id}: no usable secret and no recovery codes left`,
    );
  }

  private async settleLiveFactorWithTotp(user: User, code: string): Promise<boolean> {
    if (!user.twoFactorSecret) {
      return false;
    }
    let secret: string;
    try {
      secret = decryptTotpSecret(user.twoFactorSecret, this.encryptionPassword);
    } catch {
      // An undecryptable ciphertext (e.g. after an ENCRYPTION_PASSWORD
      // rotation) falls through to the recovery set instead of a 500.
      return false;
    }
    return this.totp.verify({ token: code, secret });
  }

  private get encryptionPassword(): string {
    return this.configService.getOrThrow<string>('ENCRYPTION_PASSWORD');
  }
}
