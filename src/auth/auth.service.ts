import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { AuditAction } from '../common/audit/audit.decorator';
import { SessionContext as SessionContextBase } from '../common/decorators/extract-session-context.helper';
import { DomainError } from '../common/errors/domain.error';
import { runInTransaction } from '../common/utils/transaction';
import { CacheService } from '../config/cache';
import { EmailEvents } from '../email/constants/email.events';
import { mergeEffectivePermissions } from '../rbac/services/effective-permissions';
import { RoleService } from '../rbac/services/role.service';
import { ActiveSessionService } from '../session/active-session.service';
import { SessionRevocationService } from '../session/session-revocation.service';
import { User, UserRole } from '../user/entities/user.entity';
import { EMAIL_REVERT_WINDOW_MS } from '../user/service/email-change-code';
import { UserService } from '../user/service/user.service';
import { TwoFactorChallengeService } from './two-factor/totp-challenge';

/**
 * Detects a MongoDB duplicate-key error (code `11000`) thrown by the unique
 * email index. The pre-write uniqueness check is only advisory: two racing
 * changes targeting the same free address both pass it, and the index is what
 * actually rejects the loser — mapped here to the domain conflict instead of
 * surfacing as a 500 (issue #556 review R3-uniqueness-tocou).
 */
const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
  /**
   * Session version claim: the durable `sessionEpoch` of the user at issue
   * time. Refresh tokens have always carried it; payloads without it are
   * pre-session tokens and only stay valid while `sessionEpoch` is still 0.
   */
  tv?: number;
  /**
   * Stable id of the active session the token belongs to. Only access tokens
   * carry it; tokens without it predate the claim and cannot be rotated as
   * an acting session.
   */
  sid?: string;
}

/**
 * Refresh token payload. Refresh tokens carry two extra claims that make them
 * revocable without changing the token format:
 * - `jti`: token id, used as the denylist key on logout (S2/S6).
 * - `tv`: token version, the durable `sessionEpoch` of the user at issue time
 *   (S8/S9/S16). Rejecting `tv < sessionEpoch` invalidates every token issued
 *   before the last bump, and the epoch never expires at 1.
 * Both tokens of the pair carry `tv`; the refresh payload adds only `jti`,
 * while the access token also carries the session id (`sid`).
 */
export interface RefreshTokenPayload extends JwtPayload {
  jti: string;
  tv: number;
  /** Standard JWT expiration claim (epoch seconds), emitted by the signer. */
  exp?: number;
}

export interface AuthResponse {
  /** Stable id of the active session this token pair belongs to. */
  sessionId: string;
  user: {
    id: string;
    email: string;
    userName: string;
    name: string;
    lastName: string;
  };
  accessToken: string;
  refreshToken: string;
  verificationToken?: string;
}

/**
 * Login outcome for a user with the second factor enabled: the password
 * already validated, but no tokens exist until the challenge is settled.
 */
export interface TwoFactorChallengeResponse {
  twoFactorRequired: true;
  challengeToken: string;
}

export interface SessionContext extends SessionContextBase {
  /** `jti` of the refresh token being rotated (refresh exchanges only). */
  rotateFromJti?: string;
  /** Stable session id being rotated in place (password change on the acting session). */
  rotateFromSessionId?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private userService: UserService,
    private jwtService: JwtService,
    private eventEmitter: EventEmitter2,
    private configService: ConfigService,
    @InjectConnection() private readonly connection: Connection,
    private readonly cacheService: CacheService,
    private readonly roleService: RoleService,
    private readonly sessionRevocation: SessionRevocationService,
    private readonly activeSession: ActiveSessionService,
    private readonly twoFactorChallenge: TwoFactorChallengeService,
  ) {}

  @AuditAction({
    action: 'auth.register',
    resource: 'auth',
    getResourceId: (result) => (result as AuthResponse).user.id,
    getAfter: (result) => ({ userId: (result as AuthResponse).user.id, email: (result as AuthResponse).user.email }),
  })
  async register(
    email: string,
    userName: string,
    password: string,
    name: string,
    lastName: string,
    lang?: string,
    session?: SessionContext,
  ): Promise<AuthResponse> {
    const existing = await this.userService.existsByEmailOrUsername(email, userName);
    if (existing) {
      throw DomainError.fromKind('EMAIL_OR_USERNAME_EXISTS');
    }

    const verificationToken = randomUUID();
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const user = await runInTransaction(this.connection, async () => {
      const created = await this.userService.createWithRole({
        email,
        userName,
        password,
        name,
        lastName,
        role: UserRole.USER,
        permissions: [],
        isActive: false,
      });

      await this.userService.update(created.id, {
        emailVerificationToken: verificationToken,
        emailVerificationExpires: verificationExpires,
      } as any);

      return created;
    });

    this.eventEmitter.emit(EmailEvents.USER_REGISTERED, {
      userId: user.id,
      email: user.email,
      name: user.name,
      verificationToken,
      lang: lang,
    });

    return this.generateAuthResponse(user, verificationToken, session);
  }

  async login(
    email: string,
    password: string,
    session?: SessionContext,
  ): Promise<AuthResponse | TwoFactorChallengeResponse> {
    const user = await this.userService.findByEmail(email, { includePassword: true });
    if (!user) {
      throw DomainError.fromKind('INVALID_CREDENTIALS');
    }

    // Check lockout BEFORE password validation (security: skip bcrypt if locked)
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw DomainError.fromKind('ACCOUNT_LOCKED');
    }

    const isValid = await this.userService.validatePassword(password, user.password);
    if (!isValid) {
      const failedAttempts = (user.failedLoginAttempts || 0) + 1;
      const maxAttempts = this.configService.get<number>('MAX_LOGIN_ATTEMPTS', 5);
      const lockoutDuration = this.configService.get<number>('LOCKOUT_DURATION_MINUTES', 15);

      const updateData: { failedLoginAttempts: number; lockedUntil?: Date } = {
        failedLoginAttempts: failedAttempts,
      };

      if (failedAttempts >= maxAttempts) {
        updateData.lockedUntil = new Date(Date.now() + lockoutDuration * 60 * 1000);
      }

      await this.userService.update(user.id, updateData);
      throw DomainError.fromKind('INVALID_CREDENTIALS');
    }

    // Successful login: reset lockout state if it existed
    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await this.userService.update(user.id, {
        failedLoginAttempts: 0,
        lockedUntil: null as any,
      });
    }

    if (!user.isActive) {
      throw DomainError.fromKind('ACCOUNT_INACTIVE');
    }

    if (user.twoFactorEnabled) {
      // The password proved the identity, but no session exists until the
      // second factor settles: the challenge token is the only proof carried
      // forward, and it lives minutes, not days.
      const challengeToken = await this.twoFactorChallenge.startChallenge(user.id);
      return { twoFactorRequired: true, challengeToken };
    }

    return this.generateAuthResponse(user, undefined, session);
  }

  /**
   * Settles a pending second-factor challenge and issues the token pair
   * through the same session registration path as the password login.
   *
   * @param {string} challengeToken - Plaintext token returned by login.
   * @param {string} code - TOTP code from the authenticator app.
   * @param {SessionContext} session - Request context recorded on the session.
   * @returns {Promise<AuthResponse>} Token pair and session record.
   * @throws {DomainError} INVALID_TWO_FACTOR_CHALLENGE when the challenge is
   * unknown, expired or exhausted; INVALID_TWO_FACTOR_CODE on a wrong code.
   */
  async completeTwoFactorChallenge(
    challengeToken: string,
    code: string,
    session?: SessionContext,
  ): Promise<AuthResponse> {
    const userId = await this.twoFactorChallenge.verifyChallenge(challengeToken, code);
    const user = await this.userService.findById(userId);
    if (!user) {
      throw DomainError.fromKind('USER_NOT_FOUND');
    }

    return this.generateAuthResponse(user, undefined, session);
  }

  /**
   * Mails the emailed second-factor fallback code for a pending challenge
   * (#569 S1): the way in for a user who has neither the authenticator app nor
   * a recovery code.
   *
   * The challenge token is the proof — same as the TOTP challenge — so no
   * session is required. The plaintext code never reaches the response, the
   * audit trail or the logs: it travels only to the mail listener.
   *
   * @param {string} challengeToken - Plaintext token returned by login.
   * @param {string} lang - Request language for the email.
   * @throws {DomainError} INVALID_TWO_FACTOR_CHALLENGE when the challenge is
   * unknown or expired; TWO_FACTOR_NOT_ENROLLED when the factor was disabled
   * while pending; VALIDATION_ERROR on an unverified address or inside the
   * resend throttle.
   */
  async requestTwoFactorEmailCode(challengeToken: string, lang?: string): Promise<void> {
    const pending = await this.twoFactorChallenge.requestEmailCode(challengeToken);
    this.eventEmitter.emit(EmailEvents.TWO_FACTOR_EMAIL_CODE_REQUESTED, {
      userId: pending.userId,
      email: pending.email,
      name: pending.name,
      code: pending.code,
      expiresAt: pending.expires,
      lang,
    });
  }

  async validateUser(userId: string): Promise<User | null> {
    const cacheKey = `user:${userId}`;

    const cached = await this.cacheService.get<User>(cacheKey);
    if (cached) {
      return this.withEffectivePermissions(cached);
    }

    const user = await this.userService.findById(userId);
    await this.cacheService.set(cacheKey, user);
    return this.withEffectivePermissions(user);
  }

  /**
   * Returns a plain merged object whose `permissions` are the effective set
   * resolved from the user's role (role as base, explicit permissions additive,
   * deduplicated). The source/cached document is never mutated and the effective
   * set is never cached.
   */
  private async withEffectivePermissions(user: User): Promise<User> {
    const rolePermissions = (await this.roleService.getPermissionsForRole(user.role)) ?? [];
    const permissions = mergeEffectivePermissions(rolePermissions, user.permissions ?? []);
    return { ...this.toPlainUser(user), permissions };
  }

  /**
   * Returns a plain object with the document's fields (including virtuals such as
   * `id`) without sharing the Mongoose document's internal `_doc`, so the
   * effective permissions can be overridden without mutating the source document.
   * The schema already enables `toObject: { virtuals: true }`, so `id` is present.
   */
  private toPlainUser(user: User): User {
    const source = user as unknown as { toObject?: () => Record<string, unknown> };
    return (typeof source.toObject === 'function' ? source.toObject() : { ...user }) as User;
  }

  @AuditAction({
    action: 'auth.forgot-password',
    resource: 'auth',
    getBefore: (...args) => ({ email: args[0] }),
  })
  async forgotPassword(email: string, lang?: string): Promise<void> {
    const user = await this.userService.findByEmail(email);
    if (!user) {
      return;
    }

    const resetToken = randomUUID();
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await this.userService.update(user.id, {
      resetPasswordToken: resetToken,
      resetPasswordExpires: expires,
    });

    this.eventEmitter.emit(EmailEvents.FORGOT_PASSWORD, {
      userId: user.id,
      email: user.email,
      name: user.name,
      resetToken,
      lang,
    });
  }

  @AuditAction({
    action: 'auth.reset-password',
    resource: 'auth',
    getBefore: () => ({ passwordChanged: true }),
  })
  async resetPassword(token: string, newPassword: string, lang?: string): Promise<void> {
    const user = await this.userService.findByResetToken(token);
    if (!user || !user.resetPasswordExpires || user.resetPasswordExpires < new Date()) {
      throw DomainError.fromKind('EXPIRED_RESET_TOKEN');
    }

    // Hash the new password before updating
    const hashedPassword = await this.userService.hashPassword(newPassword);

    // S14 + S17: a reset is a password change performed by someone who proved
    // control of the mailbox, so every session opened with the old password must
    // die — and it must die in the same transaction as the new password. If the
    // bump fails, the password change is not committed either.
    await runInTransaction(this.connection, async (session) => {
      await this.userService.update(
        user.id,
        {
          password: hashedPassword,
          resetPasswordToken: undefined,
          resetPasswordExpires: undefined,
        } as any,
        session,
      );
      await this.userService.bumpSessionEpoch(user.id, session);
    });

    this.eventEmitter.emit(EmailEvents.PASSWORD_CHANGED, {
      userId: user.id,
      email: user.email,
      name: user.name,
      lang: lang,
    } as any);
  }

  @AuditAction({
    action: 'auth.verify-email',
    resource: 'auth',
    getAfter: () => ({ emailVerified: true }),
  })
  async verifyEmail(token: string): Promise<void> {
    const user = await this.userService.findByEmailVerificationToken(token);
    if (!user || !user.emailVerificationExpires || user.emailVerificationExpires < new Date()) {
      throw DomainError.fromKind('EXPIRED_VERIFICATION_TOKEN');
    }

    await runInTransaction(this.connection, async () => {
      await this.userService.update(user.id, { isActive: true } as any);
      await this.userService.unsetFields(user.id, ['emailVerificationToken', 'emailVerificationExpires']);
    });
  }

  @AuditAction({
    action: 'auth.confirm-email-change',
    resource: 'auth',
    getBefore: () => ({ emailChangeConfirmed: true }),
  })
  async confirmEmailChange(token: string, lang?: string): Promise<void> {
    const user = await this.userService.findByPendingEmailToken(token);
    if (!user || !user.pendingEmailExpires || user.pendingEmailExpires < new Date()) {
      throw DomainError.fromKind('EXPIRED_CONFIRMATION_TOKEN');
    }

    const newEmail = user.pendingEmail;
    if (!newEmail) {
      throw DomainError.fromKind('NO_PENDING_EMAIL_CHANGE');
    }

    const previousEmail = user.email;
    // S13: the previous address is kept so the change can be undone for 72 h,
    // and the token is the only proof the revert endpoint accepts (S17).
    const revertToken = randomUUID();
    const revertExpires = new Date(Date.now() + EMAIL_REVERT_WINDOW_MS);

    // S4 + S17: an email change invalidates every session opened with the old
    // identity, in the same transaction as the new email and the revert state.
    try {
      await runInTransaction(this.connection, async (session) => {
        await this.userService.update(
          user.id,
          {
            email: newEmail,
            previousEmail,
            emailRevertToken: revertToken,
            emailRevertExpires: revertExpires,
          } as any,
          session,
        );
        await this.userService.unsetFields(
          user.id,
          ['pendingEmail', 'pendingEmailToken', 'pendingEmailExpires', 'emailChangeInitiatedBy'],
          session,
        );
        await this.userService.bumpSessionEpoch(user.id, session);
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw DomainError.fromKind('EMAIL_ALREADY_EXISTS');
      }
      throw error;
    }

    // S4/S12: the new address is told the change landed…
    this.eventEmitter.emit(EmailEvents.EMAIL_CHANGE_CONFIRMED, {
      userId: user.id,
      email: newEmail,
      name: user.name,
      lang: lang,
    });

    // …and the previous one is told too, with the revert link (S12, S13).
    this.eventEmitter.emit(EmailEvents.EMAIL_CHANGE_REQUESTED_OLD, {
      userId: user.id,
      previousEmail,
      newEmail,
      name: user.name,
      revertToken,
      lang: lang,
    });
  }

  /**
   * Undoes an email change from the link sent to the previous address (S5, S6, S17).
   *
   * The token is the proof: no access token is required, exactly like
   * `/auth/confirm-email-change`, because the owner of the previous mailbox may be
   * logged out of the session that performed the change.
   *
   * @throws DomainError INVALID_TOKEN when the token is unknown.
   * @throws DomainError EMAIL_REVERT_WINDOW_EXPIRED (410) outside the 72 h window.
   */
  @AuditAction({
    action: 'auth.revert-email-change',
    resource: 'auth',
    getBefore: () => ({ emailChangeReverted: true }),
  })
  async revertEmailChange(token: string, lang?: string): Promise<void> {
    const user = await this.userService.findByEmailRevertToken(token);
    if (!user) {
      throw DomainError.fromKind('INVALID_TOKEN');
    }

    // S6: the token stays resolvable after a revert and `previousEmail` is gone,
    // so a second call is a no-op that answers 200 instead of an error, and it
    // cannot reopen the sessions revoked by the first one.
    if (!user.previousEmail) {
      return;
    }

    if (!user.emailRevertExpires || user.emailRevertExpires < new Date()) {
      throw DomainError.fromKind('EMAIL_REVERT_WINDOW_EXPIRED');
    }

    const revertedEmail = user.email;
    const restoredEmail = user.previousEmail;

    // S5: restoring the address and killing every session opened with the
    // reverted identity commit together, or not at all.
    try {
      await runInTransaction(this.connection, async (session) => {
        await this.userService.update(user.id, { email: restoredEmail } as any, session);
        await this.userService.unsetFields(
          user.id,
          ['previousEmail', 'pendingEmail', 'pendingEmailToken', 'pendingEmailExpires', 'emailChangeInitiatedBy'],
          session,
        );
        await this.userService.bumpSessionEpoch(user.id, session);
      });
    } catch (error) {
      // Another account took the restored address while the window was open:
      // the unique index is the only thing that can still catch it.
      if (isDuplicateKeyError(error)) {
        throw DomainError.fromKind('EMAIL_ALREADY_EXISTS');
      }
      throw error;
    }

    // S5/S12: both addresses are notified.
    for (const email of [restoredEmail, revertedEmail]) {
      this.eventEmitter.emit(EmailEvents.EMAIL_CHANGE_REVERTED, {
        userId: user.id,
        email,
        name: user.name,
        lang: lang,
      });
    }
  }

  @AuditAction({
    action: 'auth.resend-verification',
    resource: 'auth',
    getBefore: (...args) => ({ userId: args[0], email: args[1] }),
  })
  async resendVerification(userId: string, email: string, name: string, lang?: string): Promise<void> {
    const verificationToken = randomUUID();
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await this.userService.update(userId, {
      emailVerificationToken: verificationToken,
      emailVerificationExpires: verificationExpires,
    } as any);

    this.eventEmitter.emit(EmailEvents.RESEND_VERIFICATION, {
      userId,
      email,
      name,
      verificationToken,
      lang: lang,
    });
  }

  async findUserByEmail(email: string): Promise<User | null> {
    return this.userService.findByEmail(email);
  }

  @AuditAction({
    action: 'auth.refresh-token',
    resource: 'auth',
    getResourceId: (result) => (result as AuthResponse).user.id,
  })
  async refreshToken(refreshToken: string, session?: SessionContext): Promise<AuthResponse> {
    const payload = this.verifyRefreshPayload(refreshToken);

    // S13: tokens issued before the revocation store existed carry no `jti` and
    // could never be revoked, so they are rejected instead of being honoured.
    if (!payload.jti) {
      throw DomainError.fromKind('INVALID_REFRESH_TOKEN');
    }

    const user = await this.userService.findById(payload.sub);
    if (!user) {
      throw DomainError.fromKind('INVALID_TOKEN');
    }

    const tokenVersion = typeof payload.tv === 'number' ? payload.tv : 0;

    let revoked: boolean;
    try {
      revoked = await this.sessionRevocation.isJtiRevoked(payload.jti);
    } catch {
      // S11: fail-closed. A store that does not answer must never let a refresh
      // exchange through.
      throw DomainError.fromKind('INVALID_REFRESH_TOKEN');
    }

    // S3/S7/S16: denylisted token, or issued before the last revoke-all. The
    // epoch is read from the user document, so it cannot expire and restart.
    const userEpoch = user.sessionEpoch ?? 0;
    if (revoked || tokenVersion < userEpoch) {
      throw DomainError.fromKind('INVALID_REFRESH_TOKEN');
    }

    // Session rotation: the old refresh id must be denylisted before the new
    // tokens are minted. If the denylist write fails the exchange fails closed,
    // so no rotation can leave the superseded refresh token reusable.
    if (typeof payload.exp === 'number') {
      await this.sessionRevocation.revokeJti(payload.jti, payload.exp);
    }

    return this.generateAuthResponse(user, undefined, {
      ...session,
      rotateFromJti: payload.jti,
    });
  }

  /**
   * Revokes the refresh token used to call `POST /auth/logout` (S1/S6/S12).
   * Requires no access token, so a session can be closed after the access token
   * expired.
   * @throws DomainError INVALID_REFRESH_TOKEN when the value is not a valid,
   * revocable refresh token (bad signature, expired, or missing `jti`).
   */
  async logout(refreshToken: string): Promise<void> {
    const payload = this.verifyRefreshPayload(refreshToken);

    if (!payload.jti || typeof payload.exp !== 'number') {
      throw DomainError.fromKind('INVALID_REFRESH_TOKEN');
    }

    await this.sessionRevocation.revokeJti(payload.jti, payload.exp);
    if (payload.sub) {
      await this.activeSession.endByJti(payload.sub, payload.jti);
    }
  }

  /**
   * Revokes every refresh token issued for the user (S1/S8/S16).
   * Failures propagate: reporting a successful logout while the epoch bump could
   * not be persisted would leave every session alive.
   */
  async logoutAll(userId: string): Promise<void> {
    await this.userService.bumpSessionEpoch(userId);
    await this.activeSession.clearForUser(userId);
  }

  /**
   * Rotates the session the caller is acting in right after a successful
   * password change (S7): `UserService.changePassword` already bumped the
   * epoch, killing every OTHER session; the acting session survives with fresh
   * tokens bound to the bumped epoch and a new refresh `jti`, same `sessionId`.
   * @param userId - Owner of the acting session.
   * @param sessionId - Stable session id taken from the access token's `sid`.
   * @param session - Request context (ip, user agent) recorded on the session.
   * @returns {Promise<AuthResponse>} Fresh token pair for the acting session.
   * @throws {DomainError} USER_NOT_FOUND when the user no longer exists.
   */
  async rotateCurrentSession(userId: string, sessionId: string, session?: SessionContext): Promise<AuthResponse> {
    const user = await this.userService.findById(userId);
    if (!user) {
      throw DomainError.fromKind('USER_NOT_FOUND');
    }

    return this.generateAuthResponse(user, undefined, { ...session, rotateFromSessionId: sessionId });
  }

  private verifyRefreshPayload(refreshToken: string): RefreshTokenPayload {
    try {
      return this.jwtService.verify(refreshToken) as RefreshTokenPayload;
    } catch {
      throw DomainError.fromKind('INVALID_REFRESH_TOKEN');
    }
  }

  private async generateAuthResponse(
    user: User,
    verificationToken?: string,
    session?: SessionContext,
  ): Promise<AuthResponse> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };

    // S16: the token version is the durable epoch of the user document, so no
    // store read is needed (and none can fail) while signing.
    const tokenVersion = user.sessionEpoch ?? 0;

    const refreshJti = randomUUID();
    const refreshExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // S7: the session id is resolved before signing so the access token can
    // carry it, and any rotation denylist write happens before new tokens exist.
    const sessionId = await this.resolveSessionId(user, refreshJti, refreshExpiresAt, session);

    const accessToken = this.jwtService.sign({ ...payload, tv: tokenVersion, sid: sessionId } as JwtPayload);
    const refreshToken = this.jwtService.sign({ ...payload, tv: tokenVersion } as RefreshTokenPayload, {
      expiresIn: '7d',
      jwtid: refreshJti,
    });

    return {
      sessionId,
      user: {
        id: user.id,
        email: user.email,
        userName: user.userName,
        name: user.name,
        lastName: user.lastName,
      },
      accessToken,
      refreshToken,
      ...(verificationToken && { verificationToken }),
    };
  }

  /**
   * Resolves the session id for a token pair: keeps (rotating) the existing
   * session, or opens a fresh one. Rotations denylist the superseded refresh
   * token before the new pair is minted, so a failed denylist write can never
   * leave two live refresh tokens for the same session.
   */
  private async resolveSessionId(
    user: User,
    refreshJti: string,
    refreshExpiresAt: Date,
    session?: SessionContext,
  ): Promise<string> {
    if (session?.rotateFromSessionId) {
      const rotated = await this.activeSession.rotateBySessionId(
        user.id,
        session.rotateFromSessionId,
        refreshJti,
        refreshExpiresAt,
      );
      if (rotated) {
        return rotated;
      }
      // No record for the session id (pre-fixture sessions): opening a fresh
      // session instead of resuming an id the store never issued.
      return this.activeSession.start(user.id, refreshJti, refreshExpiresAt, session?.ip, session?.userAgent);
    }

    if (session?.rotateFromJti) {
      const rotated = await this.activeSession.rotate(user.id, session.rotateFromJti, refreshJti, refreshExpiresAt);
      if (!rotated) {
        // The incoming jti no longer owns the session record: a concurrent
        // exchange already consumed it. Fail instead of minting an orphan
        // refresh token the revocation store would never track.
        throw DomainError.fromKind('INVALID_REFRESH_TOKEN');
      }
      return rotated;
    }

    return this.activeSession.start(user.id, refreshJti, refreshExpiresAt, session?.ip, session?.userAgent);
  }
}
