# Proposal: Distributed Throttler Storage on Redis

> **GitHub**: #457 — [PERF-16] Rate Limiting con Redis — Throttler distribuido
> **Type**: spike (decision document). No code in this change.

## Intent

The global rate limiter counts in process memory, so every API instance keeps its own
counter and every restart resets it. This spike decides the store, the wiring, the failure
policy and the key contract, and produces the estimated implementation tickets.

## Evidence (current state)

| Fact | Evidence |
|------|----------|
| `ThrottlerModule.forRoot` registers no `storage` | `src/app/app.module.ts:65-71` |
| Default storage is in-memory `ThrottlerStorageService` | `node_modules/@nestjs/throttler/dist/throttler.service.js:30-33` |
| Guard is global via `APP_GUARD`; no per-route `@UseGuards` | `src/app/app.module.ts:40-43` |
| Guard overrides only `onModuleInit`, `loadConfig`, `handleRequest`; key generation and `getTracker` are untouched | `src/config/throttle/dynamic-throttler.guard.ts:24-38,40-69,71-122` |
| Storage already arrives through `@InjectThrottlerStorage()` | `src/config/throttle/dynamic-throttler.guard.ts:26` |
| `@nestjs/throttler` resolved version | `5.2.0` (`package.json:52`, `package-lock.json:2849-2851`) |
| In v5 `storage` is an **instance**, not a class or factory | `node_modules/@nestjs/throttler/dist/throttler-module-options.interface.d.ts:20` |
| `ThrottlerStorage` contract | `increment(key, ttl) => { totalHits, timeToExpire }` (`.../throttler-storage.interface.d.ts:2-4`) |
| Redis client available (`ioredis`), eager connect + `ping` on init, module is `@Global()` | `src/config/redis/redis.service.ts:11-48,58-60`, `src/config/redis/redis.module.ts:5-10` |
| `RedisModule` is imported **after** `ThrottlerModule` | `src/app/app.module.ts:65` vs `:74` |
| No Redis throttler-storage package installed | grep for `throttler-storage|nest-lab|redis-throttler` → 0 hits |
| Per-consumer Redis key prefixes, no central prefix | `cache:` (`src/config/cache/cache.service.ts:6`), `param:` (`src/config/parameters/parameter.store.ts:11`), `revoked:refresh:` (`src/session/session-revocation.service.ts:4`) |
| `@Throttle` sites today | `src/config/parameters/parameter-admin.controller.ts:30,38,49`, `src/config/cache/cache-admin.controller.ts:29` |
| `@SkipThrottle` sites | none |
| `AppConfigService.throttle` getter is consumed by nobody | `src/config/app-config.service.ts:16-21`; no hit in `src/config/throttle/` |

## Decision

### D1 — Storage: own adapter over `ioredis`, no new dependency

Implement `RedisThrottlerStorage` in `src/config/throttle/` against the existing
`RedisService.getClient()`, and register it through `storage`.

- **Rejected: `@nest-lab/throttler-storage-redis`.** It is not installed, it would add a
  dependency to a repo that already owns an `ioredis` connection (`src/config/redis/`), and
  it would create a second Redis client with its own prefix and retry policy. The interface
  to satisfy is one method returning a two-field record (`totalHits`, `timeToExpire`), so the
  adapter costs less than the dependency does.
- **Rejected: in-memory `ThrottlerStorageService` with a shared counter via `CacheService`.**
  `CacheService` is a cache-aside key/value layer, not an atomic counter; using it would put
  a non-atomic read-modify-write on the hot path of every request.

**Atomicity.** `increment(key, ttl)` MUST be one atomic step: `INCR key` and, when the
counter is 1, `PEXPIRE key ttl`. Both go in a single Lua `EVAL` (or one `MULTI`), never two
round trips from the guard. Units: `ttl` arrives in milliseconds and `PEXPIRE`/`PTTL` also
work in milliseconds, but `timeToExpire` MUST be an integer number of **seconds**, computed as
`Math.max(0, Math.floor(PTTL / 1000))`. The guard writes the value straight into `Retry-After`
(`node_modules/@nestjs/throttler/dist/throttler.guard.js:107`) and into `X-RateLimit-Reset` on
every allowed request (`node_modules/@nestjs/throttler/dist/throttler.guard.js:122`), so a
fractional or negative value would leak into both headers; the clamp also covers `PTTL`
returning `-1` (key without expiry) or `-2` (missing key). The in-memory store rounds the same
way (`Math.floor((expiresAt - Date.now()) / 1000)`,
`node_modules/@nestjs/throttler/dist/throttler.service.js:21-23`).

### D2 — Wiring: `forRootAsync` + factory over `RedisService`, module order fixed

`storage` needs a live instance, so the module moves from `forRoot({ throttlers })`
(`src/app/app.module.ts:65-71`) to `forRootAsync` whose `useFactory` injects `RedisService`.
Because `RedisModule` is currently imported after `ThrottlerModule` (`:65` vs `:74`),
`RedisModule` MUST be imported before it; relying on `@Global()` alone is not enough when the
factory runs during module initialization.

Keep `ttl: 60` / `limit: 10` as the module-level defaults: the guard already replaces them per
route from `ParameterService` (`dynamic-throttler.guard.ts:40-69`). This change MUST NOT alter
which limits apply to which route — only where the counter lives.

**Guard changes: none.** The guard is a limit injector in front of the base guard and already
receives the storage opaquely (`dynamic-throttler.guard.ts:26`). If the implementation finds it
needs to inject the client into the guard, that is a design error against this decision.

### D3 — Failure policy: fail open, loudly

Redis is a hard dependency at boot (`redis.service.ts:11-48` pings and throws), so a runtime
outage is the only case to decide. **Decision: fail open, owned by the storage adapter.**
`RedisThrottlerStorage.increment` catches the Redis rejection, logs a `warn` with the throttled
key and the error, and returns the permissive record `{ totalHits: 0, timeToExpire: 0 }`. The
zero is deliberate: the base guard throttles only when `totalHits > limit`
(`node_modules/@nestjs/throttler/dist/throttler.guard.js:105`), so 0 clears every positive
per-route limit, and it keeps `X-RateLimit-Remaining` honest (`limit - totalHits`, `:121`),
which a fabricated count of 1 would understate. The base guard then admits the request, so
D2's "guard changes: none" keeps holding and no second component has to know about Redis
failures.

- Fail closed (429 on every request during an outage) turns a Redis incident into a total API
  outage: the limiter would deny traffic it cannot even count.
- Fail open keeps the API serving during the outage and loses throttling coverage only for
  that window. The window MUST be observable (a warn log per failure, plus the existing
  Redis health indicator) so the gap is not silent.

This is a deliberate trade-off, not a default: the threat is a DoS window bounded by the
outage, against an outage caused by our own protection.

### D4 — Key contract: `throttle:` prefix, no other namespace change

Keys are `throttle:<throttlerName>:<tracker>:<routeKey>` as produced by the base guard
(`node_modules/@nestjs/throttler/dist/throttler.guard.js:102-104`), prefixed with `throttle:` to match the repo convention
(`cache:`, `param:`, `revoked:refresh:`). List all values with the `throttle:` prefix.
Windows MUST expire on their own; nothing in this service deletes them.

### D5 — TTL units: documented, NOT fixed here

In v5 the `ttl` passed to `increment` is milliseconds, and the guard forwards the parameter
value raw (`dynamic-throttler.guard.ts:113-120`). That makes
`ttl: 60` at `src/config/parameters/parameter-admin.controller.ts:38` a 60 **ms** window,
while `cache-admin.controller.ts:19` correctly passes `60_000`. The effective limit today is
therefore far weaker than the ticket intends on that endpoint, and no test pins it.

**Out of scope for #457 by explicit decision**, recorded here as a finding for its own ticket
(see T6). The implementation MUST NOT silently change that unit: fixing it changes observable
behavior of an admin endpoint and needs its own test.

Also out of scope: the dead `AppConfigService.throttle` getter
(`src/config/app-config.service.ts:16-21`), which no code path consumes — ticket #588 (T7).

## Scope

### In Scope
- `ThrottlerStorage` implementation over the existing `ioredis` client, atomic increment + expiry
- `forRootAsync` wiring and the module import order fix
- Unit tests for the adapter (first hit, subsequent hits, window expiry, `timeToExpire`, Redis error)
- Spec and doc updates that state "in-memory storage" today

### Out of Scope
- Any change to which limits apply per route, or to the tracker/key algorithm
- The 60 ms / 60 s `ttl` unit defect (T6) and the dead `AppConfigService.throttle` getter (#588)
- A Redis connection, prefix or retry policy of our own; `RedisService` stays the single owner
- Multi-region, cross-cluster or per-tenant throttling

## Affected Areas

| Area | Impact | Description |
|------|--------|-------------|
| `src/config/throttle/redis-throttler.storage.ts` | New | `ThrottlerStorage` over `RedisService`, Lua increment |
| `src/config/throttle/__tests__/redis-throttler.storage.spec.ts` | New | Adapter unit tests |
| `src/app/app.module.ts` | Modified | `forRootAsync` with storage factory; `RedisModule` imported before `ThrottlerModule` |
| `src/config/throttle/dynamic-throttler.guard.ts` | Unchanged | Storage already injected opaquely |
| `src/auth/auth.controller.spec.ts` | Modified | 7 module setups (`:57,164,212,284,338,520,631`) |
| `openspec/specs/rate-limiting/spec.md` | Modified | RL: storage is Redis-backed; RL-08 is already stale (`:18`) |
| `openspec/specs/throttle-guard/spec.md` | Modified | Guard contract under a distributed store (`:49-54`) |
| `CHANGELOG.md`, `.env.example` | Modified | Behavior note; no new env vars are introduced by this change |

## Risks

| Risk | Likelihood | Mitigation |
|------|------------|------------|
| Throttling silently disabled during a Redis outage | Medium | D3 fail-open is owned by the adapter, logged per occurrence, and visible through the existing Redis health indicator |
| Non-atomic counter lets concurrent requests slip through | Medium | D1 mandates one Lua `EVAL`; the adapter test MUST assert a single eval per increment |
| Module order breaks boot with an unresolved provider | Medium | D2 fixes the import order and a module-level test boots the real `AppModule` |
| Restarting with the in-memory store silently loses counters | Low | Expected: counters are ephemeral by design; nothing to migrate |
| `ttl` unit defect gets "fixed" as a side effect of the rewrite | Medium | D5 forbids it; T6 owns the behavior change with its own test |

## Rollback plan

Removing the `storage` option from `app.module.ts` returns the service to the in-memory store
with no data migration, because throttling counters are ephemeral and nothing reads them
after their window. Rollback is a single-file revert plus the test setups.

## Implementation tickets

Created on the board, all assigned to the maintainer with the estimates below.

| # | Ticket | Labels | Estimate |
|---|--------|--------|----------|
| T1 | #581 — Implement `RedisThrottlerStorage` with atomic Lua increment and expiry | `chore` `api` | 2 |
| T2 | #584 — Wire `ThrottlerModule.forRootAsync` over `RedisService` and fix module order | `chore` `api` | 1 |
| T3 | #582 — Pin the distributed store with adapter unit tests and a real-`AppModule` boot test | `chore` `api` | 2 |
| T4 | #585 — Update the rate-limiting and throttle-guard specs to the Redis-backed store | `docs` `api` | 1 |
| T5 | #583 — Add the fail-open warning log in the storage adapter and assert it on Redis failure | `chore` `api` | 1 |
| T6 | #586 — Fix the 60 ms `ttl` at the parameter admin endpoint (separate behavior change, with test) | `bug` `api` | 1 |
| T7 | #588 — Remove the dead `AppConfigService.throttle` getter and its pinned tests | `chore` `api` | 1 |

Suggested order: T1 → T2 → T3 → T5 → T4, with T6 and T7 independent and safe to schedule
anywhere after the store lands.

## Open question for the maintainer

The issue body conditions this work on scaling to multiple instances. The decision above is
correct at one instance too (counters survive restarts and a second replica added later does
not split the budget), so it is safe to implement now — but if the deployment is expected to
stay single-instance, T1–T5 are still worth it only for restart-safe counting, and the
maintainer may prefer to keep the ticket parked.
