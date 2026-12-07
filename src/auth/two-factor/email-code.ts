import {
  generateSixDigitCode,
  hashSixDigitCode,
  isSixDigitCodeShape,
  isSixDigitCodeValid,
} from '../../common/utils/six-digit-code';

/**
 * Second-factor email fallback code policy (#569).
 *
 * The fallback exists for the user who still has neither the authenticator app
 * nor a recovery code, so it faces the same retyping friction as the
 * email-change proof and reuses its scheme (S2): six CSPRNG digits hashed with
 * the user id as salt, a 10 minute life, a 5 attempt budget and a 60 s resend
 * throttle. Only the policy numbers live here; the drawing and hashing scheme
 * is shared.
 */

/** Lifetime of an emailed second-factor code. */
export const TWO_FACTOR_EMAIL_CODE_TTL_MS = 10 * 60 * 1000;

/** Failed validations allowed against one emailed code, the valid one included. */
export const TWO_FACTOR_EMAIL_CODE_MAX_ATTEMPTS = 5;

/** Minimum gap between two sends, measured from the last send (S4). */
export const TWO_FACTOR_EMAIL_CODE_RESEND_INTERVAL_MS = 60 * 1000;

/** Six random digits from the CSPRNG. */
export function generateTwoFactorEmailCode(): string {
  return generateSixDigitCode();
}

/** sha256 of the code salted with the user id — the plaintext never persists. */
export function hashTwoFactorEmailCode(code: string, userId: string): string {
  return hashSixDigitCode(code, userId);
}

/** Compares a submitted code against the stored hash of the same user. */
export function isTwoFactorEmailCodeValid(code: string, userId: string, hash: string): boolean {
  return isSixDigitCodeValid(code, userId, hash);
}

/**
 * Whether a submission is this family's shape, which is how the pending
 * challenge tells an emailed code from a ten-character recovery code.
 */
export function isTwoFactorEmailCodeShape(code: string): boolean {
  return isSixDigitCodeShape(code);
}
