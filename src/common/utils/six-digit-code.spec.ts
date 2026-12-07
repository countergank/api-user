import { createHash } from 'node:crypto';
import { SIX_DIGIT_CODE_LENGTH, generateSixDigitCode, hashSixDigitCode, isSixDigitCodeValid } from './six-digit-code';

/**
 * Pins the shared identity-proof primitives that both code families (email
 * change and second factor) rely on (#569 S2, COU-263 S2).
 */
describe('six-digit-code', () => {
  it('always draws exactly six digits, leading zeros included', () => {
    for (let draw = 0; draw < 500; draw++) {
      const code = generateSixDigitCode();
      expect(code).toHaveLength(SIX_DIGIT_CODE_LENGTH);
      expect(code).toMatch(/^\d{6}$/);
    }
  });

  it('hashes the code salted with the user id', () => {
    const expected = createHash('sha256').update('user-1:482913').digest('hex');

    expect(hashSixDigitCode('482913', 'user-1')).toBe(expected);
  });

  it('keeps two users drawing the same code from sharing a hash', () => {
    expect(hashSixDigitCode('482913', 'user-1')).not.toBe(hashSixDigitCode('482913', 'user-2'));
  });

  it('accepts only the code the hash was built from', () => {
    const hash = hashSixDigitCode('482913', 'user-1');

    expect(isSixDigitCodeValid('482913', 'user-1', hash)).toBe(true);
    expect(isSixDigitCodeValid('482914', 'user-1', hash)).toBe(false);
    expect(isSixDigitCodeValid('482913', 'user-2', hash)).toBe(false);
  });
});
