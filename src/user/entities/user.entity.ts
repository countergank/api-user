import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Exclude } from 'class-transformer';
import { Base } from '../../common/class/base';

export enum UserRole {
  ADMIN = 'admin',
  USER = 'user',
  VIEWER = 'viewer',
}

@Schema({
  autoIndex: true,
  timestamps: true,
  versionKey: false,
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class User extends Base {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  lastName: string;

  @Prop({ unique: true, required: true })
  email: string;

  @Prop({ unique: true, required: true })
  userName: string;

  @Exclude()
  @Prop({ required: true, select: false })
  password: string;

  @Prop({ enum: UserRole, default: UserRole.USER })
  role: UserRole;

  @Prop({ type: [String], default: [] })
  permissions: string[];

  @Prop({ default: false })
  isActive: boolean;

  /**
   * Public URL of the profile photo served from the local uploads directory
   * (issue #539). Unset while the user never uploaded a photo.
   */
  @Prop()
  avatarUrl?: string;

  /**
   * Durable, monotonic session epoch (S16). Every refresh token is stamped with
   * the value current at issue time (`tv`), and rejecting `tv < sessionEpoch`
   * invalidates every token issued before the last bump.
   *
   * It lives in the user document on purpose: a counter kept in a store with a
   * TTL eventually expires and restarts, resurrecting tokens the user already
   * revoked. The default of 0 keeps existing documents valid without a
   * migration.
   */
  @Prop({ default: 0 })
  sessionEpoch: number;

  @Prop()
  resetPasswordToken?: string;

  @Prop()
  resetPasswordExpires?: Date;

  @Prop()
  emailVerificationToken?: string;

  @Prop()
  emailVerificationExpires?: Date;

  @Prop()
  pendingEmail?: string;

  @Prop()
  pendingEmailToken?: string;

  @Prop()
  pendingEmailExpires?: Date;

  /**
   * Who started the in-flight email change: 'self' (the user proved control of
   * the current mailbox with the 6-digit code) or the admin's user id (an admin
   * opened the change without touching any mailbox). Set together with
   * `pendingEmail*` and cleared with them, so a pending change always carries
   * its initiator. Optional: changes opened before this field existed are
   * treated as 'self'.
   */
  @Prop()
  emailChangeInitiatedBy?: string;

  /**
   * Identity-proof code state (S2/S11). The code itself is never persisted:
   * only its sha256 hash (salted with the user id) is stored, so a database dump
   * cannot be replayed against `POST /users/change-email`.
   *
   * `emailChangeCodeAttempts` counts failed validations and
   * `emailChangeCodeSentAt` enforces the 60 s resend throttle. Every field is
   * optional, so existing documents stay valid without a migration.
   */
  @Prop()
  emailChangeCodeHash?: string;

  @Prop({ type: Date, default: undefined })
  emailChangeCodeExpires?: Date;

  @Prop({ default: 0 })
  emailChangeCodeAttempts?: number;

  @Prop({ type: Date, default: undefined })
  emailChangeCodeSentAt?: Date;

  /**
   * Revert window state (S13). Set when the email change is applied, so the
   * previous address can undo the change during the next 72 h.
   *
   * `previousEmail` is unset by the revert itself, which makes the operation
   * idempotent (S6): a second call finds the token, no expired window and no
   * address to restore, so it answers 200 without touching the document.
   */
  @Prop()
  previousEmail?: string;

  @Prop()
  emailRevertToken?: string;

  @Prop({ type: Date, default: undefined })
  emailRevertExpires?: Date;

  /**
   * TOTP second-factor state (#566). The stored value is the AES-256-GCM
   * ciphertext of the base32 secret — never the plaintext — and the field is
   * excluded from every default query so it cannot leak into DTOs, caches or
   * logs; only the two-factor flow selects it explicitly.
   *
   * `twoFactorAttempts` counts failed activations of the pending secret. When
   * it reaches the budget the secret is purged and the user must re-enroll.
   */
  @Prop({ select: false })
  twoFactorSecret?: string;

  @Prop({ default: false })
  twoFactorEnabled: boolean;

  @Prop({ default: 0 })
  twoFactorAttempts?: number;

  /**
   * sha256 hashes of the one-time recovery codes (#568), salted with the
   * user id — never the plaintext codes. `select: false` keeps them out of
   * every default query, DTO, cache and log, mirroring `twoFactorSecret`;
   * only the recovery-code flows select them explicitly. Consumption and
   * regeneration are single atomic writes against this array.
   */
  @Prop({ type: [String], select: false })
  recoveryCodeHashes?: string[];

  /**
   * Emailed fallback code state for the pending login challenge (#569).
   *
   * The code itself is never persisted: only its sha256 hash (salted with the
   * user id) is stored. Every field of the group is excluded from default
   * queries — the hash because it is a credential, the metadata because it
   * would otherwise leak whether a code is pending, for how long, how many
   * attempts it burned and when it was last sent — so only the challenge flow
   * selects them explicitly. `twoFactorEmailCodeExpires` bounds the 10 minute life,
   * `twoFactorEmailCodeAttempts` counts the 5 allowed validations and
   * `twoFactorEmailCodeSentAt` enforces the 60 s resend throttle.
   */
  @Prop({ select: false })
  twoFactorEmailCodeHash?: string;

  @Prop({ type: Date, default: undefined, select: false })
  twoFactorEmailCodeExpires?: Date;

  @Prop({ default: 0, select: false })
  twoFactorEmailCodeAttempts?: number;

  @Prop({ type: Date, default: undefined, select: false })
  twoFactorEmailCodeSentAt?: Date;

  @Prop({ default: 0 })
  failedLoginAttempts: number;

  @Prop({ type: Date, default: undefined })
  lockedUntil?: Date;

  @Prop({ type: Date, default: undefined })
  deletedAt?: Date;

  // A user is unverified while the verification token is present; verifyEmail unsets it.
  static readonly UNVERIFIED_EMAIL_FILTER: Record<string, unknown> = {
    emailVerificationToken: { $exists: true, $ne: null },
  };
}

export const UserSchema = SchemaFactory.createForClass(User);
