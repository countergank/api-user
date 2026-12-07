import { createHash, randomInt } from 'node:crypto';

/**
 * Shared identity-proof code primitives (#569 S2).
 *
 * A short code that has to be retyped from a mailbox is protected by its
 * attempt budget and expiry, never by entropy, so the drawing and the hashing
 * live in one place and both families — the email-change proof (COU-263) and
 * the second-factor fallback (#569) — use exactly the same scheme.
 */
export const SIX_DIGIT_CODE_LENGTH = 6;

/**
 * Six random digits from the CSPRNG. `randomInt` is uniform and
 * cryptographically secure, unlike `Math.random`, and leading zeros are
 * preserved by `padStart`.
 */
export function generateSixDigitCode(): string {
  return randomInt(0, 10 ** SIX_DIGIT_CODE_LENGTH)
    .toString()
    .padStart(SIX_DIGIT_CODE_LENGTH, '0');
}

/**
 * sha256 of the code salted with the user id.
 *
 * The user id is the salt: it keeps two users that happen to draw the same code
 * from sharing a hash, and it stops an attacker holding a database dump from
 * matching a rainbow table against the six digits. The plaintext code never
 * reaches the document.
 */
export function hashSixDigitCode(code: string, userId: string): string {
  return createHash('sha256').update(`${userId}:${code}`).digest('hex');
}

/** Constant-time-ish comparison is unnecessary: the hash is not a secret oracle. */
export function isSixDigitCodeValid(code: string, userId: string, hash: string): boolean {
  return hashSixDigitCode(code, userId) === hash;
}

/** Shape of a submitted six-digit code, used to route a submission to its family. */
export const SIX_DIGIT_CODE_PATTERN = /^\d{6}$/;

export function isSixDigitCodeShape(code: string): boolean {
  return SIX_DIGIT_CODE_PATTERN.test(code);
}
