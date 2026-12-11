/**
 * Minimal structural shape of an incoming request as the audit interceptors
 * see it: Fastify's resolved `ip` and the raw header map.
 */
export interface RequestWithIp {
  ip?: unknown;
  headers?: unknown;
}

/**
 * Resolves the source IP recorded in audit events (T10 / R2-003).
 *
 * Priority: the request's resolved `ip` when it is a non-empty string, then
 * the raw `x-forwarded-for` header when present, then `'unknown'`. An absent
 * or null request also resolves to `'unknown'`: an audit path must never turn
 * a broken caller contract into a thrown error. Shared by both audit
 * interceptors so the HTTP and business-action payloads cannot drift apart.
 */
export function resolveRequestIp(request?: RequestWithIp | null): string {
  if (typeof request?.ip === 'string' && request.ip !== '') {
    return request.ip;
  }

  const headers =
    typeof request?.headers === 'object' && request.headers !== null
      ? (request.headers as Record<string, unknown>)
      : {};
  const forwardedFor = headers['x-forwarded-for'];

  return typeof forwardedFor === 'string' ? forwardedFor : 'unknown';
}
