import { createHmac, randomBytes, scryptSync } from 'node:crypto';

/**
 * Recovery-code policy for the second factor (#568).
 *
 * Unlike the six-digit codes of the email family — retyped from a mailbox and
 * bounded by a 10-minute TTL — a recovery code is a durable break-glass
 * credential that lives until consumed or regenerated, so it draws ten
 * characters from Crockford base32 (32^10 ≈ 10^15) instead of six digits.
 */
export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_LENGTH = 10;

/** Crockford base32: no I, L, O or U, so retyped codes stay unambiguous. */
export const RECOVERY_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The HMAC key is derived from the server secret with a fixed per-purpose
 * salt, so it stays stable across processes and restarts (same scheme as the
 * TOTP cipher): uniqueness comes from the userId in the message, and the
 * ENCRYPTION_PASSWORD stays the only secret.
 */
const HMAC_SALT = 'recovery-code-hmac-v1';
const HMAC_KEY_LENGTH = 32;

/** Derives the HMAC key shared by all recovery-code hashes of the deployment. */
export function deriveRecoveryCodeHmacKey(password: string): Buffer {
  return scryptSync(password, HMAC_SALT, HMAC_KEY_LENGTH);
}

/**
 * Draws the configured amount of codes from the CSPRNG.
 *
 * 256 % RECOVERY_CODE_ALPHABET.length === 0, so a modulo mapping keeps every
 * character uniform; an alphabet whose length does not divide 256 must
 * revisit this mapping.
 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  while (codes.length < count) {
    const code = Array.from(randomBytes(RECOVERY_CODE_LENGTH), (byte) =>
      RECOVERY_CODE_ALPHABET[byte % RECOVERY_CODE_ALPHABET.length],
    ).join('');
    if (!codes.includes(code)) {
      codes.push(code);
    }
  }
  return codes;
}

/**
 * HMAC-SHA256 of the message `userId:uppercased code`, keyed by the derived
 * server secret. The plaintext code never reaches the document, a database
 * dump cannot grind the ~50-bit code space offline, and two users that draw
 * the same code never share a stored hash.
 */
export function hashRecoveryCode(code: string, userId: string, key: Buffer): string {
  return createHmac('sha256', key).update(`${userId}:${code.toUpperCase()}`).digest('hex');
}
