import { createHmac } from 'node:crypto';
import {
  deriveRecoveryCodeHmacKey,
  generateRecoveryCodes,
  hashRecoveryCode,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LENGTH,
} from './recovery-code';

const SECRET = 'unit-test-server-secret';

describe('recovery-code family (#568)', () => {
  describe('generateRecoveryCodes', () => {
    it('generates exactly the configured count of codes', () => {
      const codes = generateRecoveryCodes();
      expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    });

    it('generates codes of exactly the configured length from the alphabet', () => {
      for (const code of generateRecoveryCodes()) {
        expect(code).toHaveLength(RECOVERY_CODE_LENGTH);
        for (const char of code) {
          expect(RECOVERY_CODE_ALPHABET).toContain(char);
        }
      }
    });

    it('generates unique codes within a set', () => {
      const codes = generateRecoveryCodes();
      expect(new Set(codes).size).toBe(codes.length);
    });
  });

  describe('deriveRecoveryCodeHmacKey', () => {
    it('derives the same key for the same password, so hashes stay comparable across processes', () => {
      expect(deriveRecoveryCodeHmacKey(SECRET)).toEqual(deriveRecoveryCodeHmacKey(SECRET));
    });

    it('derives a different key per password', () => {
      expect(deriveRecoveryCodeHmacKey('secret-a')).not.toEqual(deriveRecoveryCodeHmacKey('secret-b'));
    });

    it('derives a 32-byte key', () => {
      expect(deriveRecoveryCodeHmacKey(SECRET)).toHaveLength(32);
    });
  });

  describe('hashRecoveryCode', () => {
    it('hashes the userId-salted code with HMAC-SHA256 keyed by the derived server secret', () => {
      const key = deriveRecoveryCodeHmacKey(SECRET);
      const expected = createHmac('sha256', key).update('user-1:ABCD234567').digest('hex');
      expect(hashRecoveryCode('ABCD234567', 'user-1', key)).toBe(expected);
    });

    it('changes with the derivation key, so a leaked database cannot be ground offline without the server secret', () => {
      const code = 'ABCD234567';
      expect(hashRecoveryCode(code, 'user-1', deriveRecoveryCodeHmacKey('secret-a'))).not.toBe(
        hashRecoveryCode(code, 'user-1', deriveRecoveryCodeHmacKey('secret-b')),
      );
    });

    it('salts with the userId so equal codes hash differently per user', () => {
      const key = deriveRecoveryCodeHmacKey(SECRET);
      expect(hashRecoveryCode('ABCD234567', 'user-1', key)).not.toBe(
        hashRecoveryCode('ABCD234567', 'user-2', key),
      );
    });

    it('normalizes case so a retyped lowercase code matches', () => {
      const key = deriveRecoveryCodeHmacKey(SECRET);
      expect(hashRecoveryCode('abcd234567', 'user-1', key)).toBe(
        hashRecoveryCode('ABCD234567', 'user-1', key),
      );
    });
  });
});
