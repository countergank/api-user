import { generateSixDigitCode, hashSixDigitCode, isSixDigitCodeValid } from '../../common/utils/six-digit-code';

/**
 * Identity-proof code policy for `POST /users/change-email` (S10, S11).
 *
 * The code is short on purpose — it has to be retyped from a mailbox — so the
 * real protection is the attempt budget and the expiry, not the entropy. The
 * drawing and hashing scheme is shared with the second-factor fallback (#569,
 * S2): both families want the same primitives under their own policy.
 */
export const EMAIL_CHANGE_CODE_LENGTH = 6;
export const EMAIL_CHANGE_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_CHANGE_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_CHANGE_CODE_RESEND_INTERVAL_MS = 60 * 1000;

/** Revert window for the "it wasn't me" link sent to the previous address (S13). */
export const EMAIL_REVERT_WINDOW_MS = 72 * 60 * 60 * 1000;

/** Confirmation window of the existing token sent to the new address (S3). */
export const EMAIL_CHANGE_CONFIRMATION_TTL_MS = 24 * 60 * 60 * 1000;

/** Six random digits from the CSPRNG, seeded leading zeros included (S2). */
export function generateEmailChangeCode(): string {
  return generateSixDigitCode();
}

/** sha256 of the code salted with the user id (S2). */
export function hashEmailChangeCode(code: string, userId: string): string {
  return hashSixDigitCode(code, userId);
}

/** Compares a submitted code against the stored hash of the same user (S2). */
export function isEmailChangeCodeValid(code: string, userId: string, hash: string): boolean {
  return isSixDigitCodeValid(code, userId, hash);
}
