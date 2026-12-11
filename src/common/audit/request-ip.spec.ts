import { resolveRequestIp } from './request-ip';

describe('resolveRequestIp (T10 / R2-003)', () => {
  it('prefers the request ip over the x-forwarded-for header', () => {
    expect(resolveRequestIp({ ip: '203.0.113.9', headers: { 'x-forwarded-for': '198.51.100.7' } })).toBe('203.0.113.9');
  });

  it('uses the x-forwarded-for header when the request carries no ip', () => {
    expect(resolveRequestIp({ headers: { 'x-forwarded-for': '198.51.100.7' } })).toBe('198.51.100.7');
  });

  it("resolves 'unknown' when neither ip nor header is present", () => {
    expect(resolveRequestIp({ headers: {} })).toBe('unknown');
    expect(resolveRequestIp({})).toBe('unknown');
  });

  it('lets an empty-string ip fall through to the x-forwarded-for header', () => {
    expect(resolveRequestIp({ ip: '', headers: { 'x-forwarded-for': '198.51.100.7' } })).toBe('198.51.100.7');
  });

  it("resolves 'unknown' instead of throwing when the request itself is absent", () => {
    expect(resolveRequestIp(undefined)).toBe('unknown');
    expect(resolveRequestIp(null)).toBe('unknown');
  });
});
