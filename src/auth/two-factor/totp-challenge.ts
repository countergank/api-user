import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { authenticator } from 'otplib';
import { DomainError } from '../../common/errors/domain.error';
import { RedisService } from '../../config/redis';
import { User } from '../../user/entities/user.entity';
import { UserService } from '../../user/service/user.service';
import { RECOVERY_CODE_LENGTH, deriveRecoveryCodeHmacKey, hashRecoveryCode } from './recovery-code';
import {
  TWO_FACTOR_EMAIL_CODE_MAX_ATTEMPTS,
  TWO_FACTOR_EMAIL_CODE_RESEND_INTERVAL_MS,
  TWO_FACTOR_EMAIL_CODE_TTL_MS,
  generateTwoFactorEmailCode,
  hashTwoFactorEmailCode,
  isTwoFactorEmailCodeShape,
  isTwoFactorEmailCodeValid,
} from './email-code';
import { decryptTotpSecret } from './totp-cipher';

/** Wrong codes allowed against one challenge, the valid attempt included. */
export const TWO_FACTOR_CHALLENGE_ATTEMPTS = 5;

/** Lifetime of a pending challenge. */
export const TWO_FACTOR_CHALLENGE_TTL_SECONDS = 300;

const CHALLENGE_KEY_PREFIX = '2fa:challenge:';

/** Symmetric TOTP time tolerance in time steps (one step of 30 s each side). */
const TOTP_WINDOW_STEPS = 1;

/** Which factor settled a submission, for the compensation after a lost claim. */
type SettledFactor = 'totp' | 'recovery' | 'email';

export interface PendingEmailCode {
  /** Owner of the pending challenge, for the audit-free email event. */
  userId: string;
  /** Verified address the code is mailed to. */
  email: string;
  name: string;
  /** Plaintext code, handed to the caller in memory only — never persisted. */
  code: string;
  expires: Date;
}

// challenge:consume — burns one budget unit atomically: nil for a missing
// challenge, -1 once the budget is spent (the key dies with it), otherwise
// {userId, remaining}. HINCRBY mutates in place, so the TTL is never refreshed.
const CONSUME_ATTEMPT_SCRIPT = `
-- challenge:consume
if redis.call('EXISTS', KEYS[1]) == 0 then
  return nil
end
local remaining = redis.call('HINCRBY', KEYS[1], 'attempts', -1)
if remaining < 0 then
  redis.call('DEL', KEYS[1])
  return -1
end
return { redis.call('HGET', KEYS[1], 'userId'), remaining }
`;

// challenge:claim — deletes the key and hands out the userId to exactly one caller; race losers get nil.
const CLAIM_CHALLENGE_SCRIPT = `
-- challenge:claim
local userId = redis.call('HGET', KEYS[1], 'userId')
if redis.call('DEL', KEYS[1]) == 1 then
  return userId
end
return nil
`;

/**
 * Pending login challenges for the second factor. The plaintext token is
 * handed to the client exactly once; Redis keeps only its sha256 as key, so
 * the store never holds a value an attacker could replay elsewhere. TTL-based
 * expiry needs no cron, and the attempt budget bounds brute force per
 * challenge.
 *
 * Budget burn and the single-use success claim run as atomic Lua scripts, so
 * concurrent submissions share neither a budget unit nor a success.
 */
@Injectable()
export class TwoFactorChallengeService {
  /** Cloned with a ±1 step window so clock drift between phone and server
   * does not reject a valid code; the global preset stays untouched. */
  private readonly totp = authenticator.clone({ window: TOTP_WINDOW_STEPS });

  private recoveryCodeHmacKey?: Buffer;

  constructor(
    private readonly userService: UserService,
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
  ) {}

  /**
   * Opens a pending challenge for a user whose password already validated and
   * returns the single-use plaintext token.
   *
   * @param {string} userId - Owner of the pending challenge.
   * @returns {Promise<string>} Token to hand to the client exactly once.
   */
  async startChallenge(userId: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const key = this.challengeKey(token);
    const client = this.redisService.getClient();
    await client.hset(key, 'userId', userId, 'attempts', TWO_FACTOR_CHALLENGE_ATTEMPTS);
    await client.expire(key, TWO_FACTOR_CHALLENGE_TTL_SECONDS);
    return token;
  }

  /**
   * Issues the emailed fallback code for a pending challenge (#569 S1, S2, S4,
   * S5). The challenge token is the proof: it is read without spending a budget
   * unit, so a rejected request leaves the pending login intact.
   *
   * @param {string} token - Plaintext challenge token issued by startChallenge.
   * @returns {Promise<PendingEmailCode>} Recipient, plaintext code and expiry.
   * @throws {DomainError} INVALID_TWO_FACTOR_CHALLENGE when the challenge is
   * unknown or expired.
   * @throws {DomainError} TWO_FACTOR_NOT_ENROLLED when the factor was disabled
   * while the challenge was pending (S5).
   * @throws {DomainError} VALIDATION_ERROR when the account email is not
   * verified (codes never reach an unproved address) or a code was sent less
   * than 60 s ago (S4).
   */
  async requestEmailCode(token: string): Promise<PendingEmailCode> {
    const userId = await this.pendingChallengeUserId(token);
    const user = await this.userService.findById(userId);

    // S5: a factor disabled while the challenge is pending mails nothing.
    if (!user.twoFactorEnabled) {
      throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
    }

    // Non-objective of #569: an address that still carries the verification
    // token was never proved by its owner, so it must not receive a code.
    if (user.emailVerificationToken) {
      throw DomainError.fromKind('VALIDATION_ERROR', {
        message: 'The account email is not verified, so no second-factor code can be sent to it',
      });
    }

    const now = Date.now();
    const code = generateTwoFactorEmailCode();
    const expires = new Date(now + TWO_FACTOR_EMAIL_CODE_TTL_MS);

    // S4: one code per minute, measured from the last *send*, so a failed
    // validation cannot let the caller mint a fresh attempt budget. The
    // throttle and the issue share one conditional write: a check followed by
    // an unconditional save would let concurrent requests all pass the window
    // and each mail a code (review R4-email-code-throttle-toctou).
    const issued = await this.userService.issueTwoFactorEmailCode(userId, {
      hash: hashTwoFactorEmailCode(code, userId),
      expires,
      sentAt: new Date(now),
      windowStart: new Date(now - TWO_FACTOR_EMAIL_CODE_RESEND_INTERVAL_MS),
    });
    if (!issued) {
      throw DomainError.fromKind('VALIDATION_ERROR', {
        message: 'A second-factor code was sent recently, please wait before requesting a new one',
      });
    }

    return { userId: user.id, email: user.email, name: user.name, code, expires };
  }

  /**
   * Settles a pending challenge with a TOTP code, a recovery code or the
   * emailed fallback code.
   *
   * @param {string} token - Plaintext challenge token issued by startChallenge.
   * @param {string} code - TOTP code from the authenticator app, a one-time
   * recovery code, or the six-digit code delivered by email.
   * @returns {Promise<string>} userId of the challenge owner, for token minting.
   * @throws {DomainError} INVALID_TWO_FACTOR_CHALLENGE when the challenge is
   * unknown, expired, exhausted, claimed by a concurrent submission, or its
   * factor was disabled while pending.
   * @throws {DomainError} INVALID_TWO_FACTOR_CODE on a wrong code with budget
   * left, and on the attempt that exhausts the budget.
   * @throws {DomainError} TWO_FACTOR_NOT_ENROLLED when the stored secret
   * cannot be decrypted and there is no recovery set to fall back to.
   */
  async verifyChallenge(token: string, code: string): Promise<string> {
    const key = this.challengeKey(token);
    const client = this.redisService.getClient();
    const consumed = await client.eval(CONSUME_ATTEMPT_SCRIPT, 1, key);
    if (!Array.isArray(consumed)) {
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CHALLENGE');
    }

    const user = await this.userService.findById(consumed[0], {
      includeTwoFactorSecret: true,
      includeRecoveryCodeHashes: true,
      includeTwoFactorEmailCode: true,
    });
    // An enabled factor with neither a secret nor a recovery set is a broken
    // state; like a disabled factor, it kills the challenge instead of
    // burning budget against nothing.
    if (
      !user ||
      !user.twoFactorEnabled ||
      (!user.twoFactorSecret && !(user.recoveryCodeHashes ?? []).length)
    ) {
      await client.del(key);
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CHALLENGE');
    }

    const factor = await this.settleFactor(user, code);
    if (!factor) {
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CODE');
    }

    const claimed = (await client.eval(CLAIM_CHALLENGE_SCRIPT, 1, key)) as string | null;
    if (claimed === null) {
      // A concurrent submission already claimed the challenge: give the burned
      // fallback code back instead of letting it die with the losing
      // submission. A concurrent regenerate or a fresh send could theoretically
      // re-arm a stale value; losing a one-time code permanently to a double
      // submit is the worse and far more common failure.
      await this.restoreFallbackFactor(user, code, factor);
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CHALLENGE');
    }
    return user.id;
  }

  /**
   * Settles the submission with whichever factor its shape belongs to: the TOTP
   * of the active secret first (the primary channel), then the ten-character
   * recovery code or, for six digits, the emailed fallback (#569 S3).
   *
   * @returns the factor that settled, or `null` when none did.
   */
  private async settleFactor(user: User, code: string): Promise<SettledFactor | null> {
    if (await this.settleWithTotp(user, code)) {
      return 'totp';
    }
    if (code.length === RECOVERY_CODE_LENGTH) {
      return (await this.settleWithRecoveryCode(user, code)) ? 'recovery' : null;
    }
    return (await this.settleWithEmailCode(user, code)) ? 'email' : null;
  }

  /**
   * Re-arms the fallback code a losing submission consumed. TOTP is not
   * consumed at all, so it has nothing to restore.
   */
  private async restoreFallbackFactor(user: User, code: string, factor: SettledFactor): Promise<void> {
    if (factor === 'recovery') {
      await this.userService.restoreRecoveryCode(
        user.id,
        hashRecoveryCode(code, user.id, this.recoveryCodeKey),
      );
      return;
    }
    if (factor === 'email' && user.twoFactorEmailCodeHash && user.twoFactorEmailCodeExpires) {
      await this.userService.restoreTwoFactorEmailCode(
        user.id,
        user.twoFactorEmailCodeHash,
        user.twoFactorEmailCodeExpires,
      );
    }
  }

  /**
   * Resolves the owner of a pending challenge without spending a budget unit,
   * for flows that need the challenge as proof but must not consume it.
   */
  private async pendingChallengeUserId(token: string): Promise<string> {
    const userId = await this.redisService.getClient().hget(this.challengeKey(token), 'userId');
    if (!userId) {
      throw DomainError.fromKind('INVALID_TWO_FACTOR_CHALLENGE');
    }
    return userId;
  }

  /**
   * Verifies and consumes the emailed code (#569 S2, S3).
   *
   * Every failure counts against the 5 attempt budget and destroys the code
   * once it is spent, so a leaked hash cannot be brute-forced later. A valid
   * code is consumed by the same atomic write that matches it, so two
   * concurrent submissions cannot both settle.
   */
  private async settleWithEmailCode(user: User, code: string): Promise<boolean> {
    if (!isTwoFactorEmailCodeShape(code)) {
      return false;
    }

    const hash = user.twoFactorEmailCodeHash;
    const expires = user.twoFactorEmailCodeExpires;
    const attempts = user.twoFactorEmailCodeAttempts ?? 0;

    if (!hash || !expires || expires < new Date() || attempts >= TWO_FACTOR_EMAIL_CODE_MAX_ATTEMPTS) {
      if (hash) {
        await this.clearEmailCode(user.id);
      }
      return false;
    }

    if (!isTwoFactorEmailCodeValid(code, user.id, hash)) {
      // The budget is counted by the server, never from the value this read
      // returned: a read-modify-write here would let concurrent wrong
      // submissions collapse into one increment (review
      // R3-email-attempt-budget-race).
      const failedAttempts = await this.userService.incrementTwoFactorEmailCodeAttempts(user.id);
      if (failedAttempts >= TWO_FACTOR_EMAIL_CODE_MAX_ATTEMPTS) {
        await this.clearEmailCode(user.id);
      }
      return false;
    }

    return this.userService.consumeTwoFactorEmailCode(user.id, hash);
  }

  /**
   * Destroys the emailed code (single use, exhausted or expired). The last send
   * timestamp survives: it is what holds the 60 s resend throttle (S4).
   */
  private async clearEmailCode(userId: string): Promise<void> {
    await this.userService.unsetFields(userId, ['twoFactorEmailCodeHash', 'twoFactorEmailCodeExpires']);
    await this.userService.update(userId, { twoFactorEmailCodeAttempts: 0 });
  }

  private async settleWithTotp(user: User, code: string): Promise<boolean> {
    if (!user.twoFactorSecret) {
      return false;
    }
    let secret: string;
    try {
      secret = decryptTotpSecret(user.twoFactorSecret, this.configService.getOrThrow<string>('ENCRYPTION_PASSWORD'));
    } catch {
      // An undecryptable ciphertext (e.g. after an ENCRYPTION_PASSWORD
      // rotation) leaves the recovery set as the only way in.
      if (!(user.recoveryCodeHashes ?? []).length) {
        throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
      }
      return false;
    }
    return this.totp.verify({ token: code, secret });
  }

  /**
   * Consumes the recovery code matching the submission — case-insensitively,
   * because the code is retyped by hand — through the atomic `$pull`, so a
   * reused or regenerated code settles nothing.
   */
  private async settleWithRecoveryCode(user: User, code: string): Promise<boolean> {
    if (!(user.recoveryCodeHashes ?? []).length) {
      return false;
    }
    return this.userService.consumeRecoveryCode(
      user.id,
      hashRecoveryCode(code, user.id, this.recoveryCodeKey),
    );
  }

  private get recoveryCodeKey(): Buffer {
    this.recoveryCodeHmacKey ??= deriveRecoveryCodeHmacKey(
      this.configService.getOrThrow<string>('ENCRYPTION_PASSWORD'),
    );
    return this.recoveryCodeHmacKey;
  }

  private challengeKey(token: string): string {
    return `${CHALLENGE_KEY_PREFIX}${createHash('sha256').update(token).digest('hex')}`;
  }
}
