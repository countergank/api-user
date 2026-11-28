import { createHash } from 'node:crypto';
import {
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LENGTH,
  generateRecoveryCodes,
  hashRecoveryCode,
} from './recovery-code';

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

  describe('hashRecoveryCode', () => {
    it('hashes userId-salted code with sha256', () => {
      const expected = createHash('sha256').update('user-1:ABCD234567').digest('hex');
      expect(hashRecoveryCode('ABCD234567', 'user-1')).toBe(expected);
    });

    it('salts with the userId so equal codes hash differently per user', () => {
      expect(hashRecoveryCode('ABCD234567', 'user-1')).not.toBe(
        hashRecoveryCode('ABCD234567', 'user-2'),
      );
    });

    it('normalizes case so a retyped lowercase code matches', () => {
      expect(hashRecoveryCode('abcd234567', 'user-1')).toBe(
        hashRecoveryCode('ABCD234567', 'user-1'),
      );
    });
  });
});
