import { createHash, randomBytes } from 'node:crypto';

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
 * Draws the configured amount of codes from the CSPRNG. `randomBytes` is
 * mapped onto the alphabet by rejection sampling, which keeps every character
 * uniform — a modulo mapping would skew the distribution.
 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  while (codes.length < count) {
    const bytes = randomBytes(RECOVERY_CODE_LENGTH * 2);
    let code = '';
    for (const byte of bytes) {
      if (byte >= 256 - (256 % RECOVERY_CODE_ALPHABET.length)) {
        continue;
      }
      code += RECOVERY_CODE_ALPHABET[byte % RECOVERY_CODE_ALPHABET.length];
      if (code.length === RECOVERY_CODE_LENGTH) {
        break;
      }
    }
    if (code.length === RECOVERY_CODE_LENGTH && !codes.includes(code)) {
      codes.push(code);
    }
  }
  return codes;
}

/**
 * sha256 of the uppercased code salted with the user id, same scheme as the
 * email-change-code family. The plaintext code never reaches the document,
 * and two users that draw the same code never share a stored hash.
 */
export function hashRecoveryCode(code: string, userId: string): string {
  return createHash('sha256').update(`${userId}:${code.toUpperCase()}`).digest('hex');
}
