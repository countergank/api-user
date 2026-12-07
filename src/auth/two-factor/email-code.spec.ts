import {
  TWO_FACTOR_EMAIL_CODE_MAX_ATTEMPTS,
  TWO_FACTOR_EMAIL_CODE_RESEND_INTERVAL_MS,
  TWO_FACTOR_EMAIL_CODE_TTL_MS,
  generateTwoFactorEmailCode,
  hashTwoFactorEmailCode,
  isTwoFactorEmailCodeValid,
  isTwoFactorEmailCodeShape,
} from './email-code';

/**
 * Pins the second-factor email code policy (#569 S2, S4): six CSPRNG digits,
 * the family's salted-hash scheme, a 10 minute life, a 5 attempt budget and a
 * 60 s resend throttle.
 */
describe('two-factor email code', () => {
  it('keeps the family policy: 10 minutes, 5 attempts, 60 s resend', () => {
    expect(TWO_FACTOR_EMAIL_CODE_TTL_MS).toBe(10 * 60 * 1000);
    expect(TWO_FACTOR_EMAIL_CODE_MAX_ATTEMPTS).toBe(5);
    expect(TWO_FACTOR_EMAIL_CODE_RESEND_INTERVAL_MS).toBe(60 * 1000);
  });

  it('draws six digits', () => {
    for (let draw = 0; draw < 200; draw++) {
      expect(generateTwoFactorEmailCode()).toMatch(/^\d{6}$/);
    }
  });

  it('hashes with the same scheme and user-id salt as the family', () => {
    expect(hashTwoFactorEmailCode('482913', 'user-1')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashTwoFactorEmailCode('482913', 'user-1')).not.toBe(hashTwoFactorEmailCode('482913', 'user-2'));
  });

  it('validates only the submitted code of that user', () => {
    const hash = hashTwoFactorEmailCode('482913', 'user-1');

    expect(isTwoFactorEmailCodeValid('482913', 'user-1', hash)).toBe(true);
    expect(isTwoFactorEmailCodeValid('000000', 'user-1', hash)).toBe(false);
    expect(isTwoFactorEmailCodeValid('482913', 'user-2', hash)).toBe(false);
  });

  it('recognises only six-digit submissions as its shape', () => {
    expect(isTwoFactorEmailCodeShape('482913')).toBe(true);
    expect(isTwoFactorEmailCodeShape('48291')).toBe(false);
    expect(isTwoFactorEmailCodeShape('A4KB2M7RXY')).toBe(false);
  });
});
