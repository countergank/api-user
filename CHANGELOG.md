# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- **Throttle windows expressed in milliseconds (issue #586)** — every throttler TTL was off by three orders of magnitude: `@nestjs/throttler` v5 hands `ttl` to the storage in milliseconds, while the parameter defaults and the decorators declared `60`/`300` (and `60` on the admin parameter routes), so all windows ran for ~60 ms instead of 60 s. Defaults, the module fallback and the admin parameter decorators now declare `60_000`/`300_000`, and `DynamicThrottlerGuard` honors a route's explicit `@Throttle` metadata instead of overwriting it with the parameter map (`/admin/parameters` and `/admin/cache` get their declared budgets again). Hit counts are unchanged; only the window unit is corrected.
- **Second-factor enrollment guard (issue #574)** — `POST /auth/2fa/enroll` no longer silently replaces the state of an already-active second factor (which disabled 2FA and orphaned the authenticator app's secret, e.g. when the ui-user profile card called enroll on mount). It now answers **409 Conflict** with the new error code `UA-AUTH-015` (`TWO_FACTOR_ALREADY_ACTIVE`) and leaves the secret, the enabled flag and the attempt budget untouched; the login challenge keeps accepting the original TOTP code. The rejection is enforced by a single conditional write (`twoFactorEnabled: { $ne: true }`) in `UserRepository.startTwoFactorEnrollment`, so even a concurrent `activate` that flips the flag between the guard's read and the write cannot be clobbered. Enrollment for users without an active factor (new, purged after exhausting the activation budget, or expired) behaves exactly as before. Replacing an active factor requires disabling it first once #570 lands.

### Changed

- **Rate-limit specs aligned with the Redis storage (issue #585)** — `openspec/specs/rate-limiting/spec.md` no longer claims in-memory storage: counters live in Redis under the `throttle:` prefix (`RedisThrottlerStorage`, one Lua round trip per hit, TTL in milliseconds), `ThrottlerModule.forRootAsync()` replaces `forRoot()`, and RL-08 now matches the code — auth endpoints are limited by `DynamicThrottlerGuard` registered as a global `APP_GUARD`, with no `@Throttle()` decorator left in `auth.controller.ts` (only the admin parameter and cache routes still declare one, and that declaration wins over the parameter map). New requirements RL-11/RL-12 and scenarios RL-S09/RL-S10 cover the shared store and the degraded path: while Redis is unreachable requests are still limited by per-process in-memory counting, the failure warning is capped at one per 60 seconds with a suppressed count that clears on recovery, so the limiter never fails open. `openspec/specs/throttle-guard/spec.md` documents the guard's storage-agnostic contract and the whole-seconds boundary of `timeToExpire`. Documentation only; no behaviour changed.
- **Secrets management migrated from Doppler to Infisical Cloud (issue #531)** — `scripts/resolve-env.sh`, `make dev`, `make up`, `make docker:rebuild`, `make migrate*` and `make ghcr:up` now resolve environment secrets from Infisical (`infisical secrets-manager`) instead of Doppler. Resolution order: explicit `ENV_FILE` → Infisical (`--env=dev|staging|prod`) → local `.env.<env>`. The repo links to the Infisical project via the committed `.infisical.yaml`. Headless machines (servers) authenticate with a machine identity via `INFISICAL_TOKEN` + `INFISICAL_PROJECT_ID`; developer machines use `infisical login`. The three previously duplicated Doppler paths (resolver, `docker:rebuild`, `migrate*`) are consolidated into one, and rendered secret files now always use a `mktemp` directory with `chmod 600`.

### Added

- **Second-factor email fallback code (issue #569)** — `POST /auth/2fa/email-code` mails a six-digit code to the account's verified address, the way in for a user who has neither the authenticator app nor a recovery code. The unauthenticated endpoint takes the `challengeToken` returned by `POST /auth/login` as proof; the code is stored as a sha256 hash salted with the user id in `twoFactorEmailCodeHash` (excluded from every default query), lives 10 minutes, allows 5 attempts and holds a 60 s resend throttle. `POST /auth/2fa/challenge` now settles with six digits (TOTP from the active secret, or the emailed code) or the ten-character recovery code, and re-arms an email code consumed by a submission that lost the challenge race. A request on an account whose factor is no longer active answers **400** `UA-AUTH-012`; an unverified account address or a resend inside the throttle answers **400** `UA-COM-005` — nothing is mailed in any of those cases. The code never appears in the response, the audit trail or the logs. The route shares the `TWO_FACTOR_CHALLENGE_THROTTLE_LIMIT` / `TWO_FACTOR_CHALLENGE_THROTTLE_TTL` budget, and the new `two-factor-email-code` email template ships in es, en and pt.
- **Second-factor recovery codes (issue #568)** — `POST /auth/2fa/activate` now mints 10 single-use recovery codes shown exactly once in the response; the stored set keeps only HMAC-SHA256 hashes keyed by a server secret derived from `ENCRYPTION_PASSWORD`. A recovery code settles the login challenge (`POST /auth/2fa/challenge`) exactly like a TOTP code and is consumed atomically; a consumed or regenerated code is rejected. New authenticated endpoint `POST /auth/2fa/recovery-codes/regenerate` replaces the whole set in one write, invalidating every previous code; the request body now requires `currentPassword` as a step-up and a wrong password answers 401 (`UA-AUTH-002`). `/auth/me` gains `recoveryCodesRemaining` (0 when the factor is inactive). **Breaking change:** recovery codes issued before this change stop being valid (stored-hash scheme changed) — re-activate the second factor or regenerate the set, and account for the new `recoveryCodesRemaining` field in `/auth/me` consumers.
- **Admin avatar exposure (issue #548)** — `GET /admin/users`, `GET /admin/users/:id`, `PATCH /admin/users/:id` and `PATCH /admin/users/:id/active` now return `avatarUrl` resolved by the same driver as `/auth/me` (relative with the local driver, absolute with `STORAGE_PUBLIC_URL`). The raw stored object key is never exposed; users without a photo omit the field.
- **Admin users CSV export** — the `GET /admin/users/export.csv` document gains a trailing `avatarUrl` column with the resolved public URL (empty cell for users without a photo). **Consumers parsing the CSV by column position must account for the new trailing column.**
- **`make up` compose profiles bridge** — `COMPOSE_PROFILES` from the resolved environment source (Infisical, `.env.<env>` or explicit `ENV_FILE`) now reaches the compose process, so profile services like MinIO (`storage-s3`) start with `make up` as documented. The active profiles are logged on startup; a shell-exported `COMPOSE_PROFILES` is respected when the resolved source does not define one.

- **Rate Limiting** — All public auth endpoints are now protected by configurable rate limiting using `@nestjs/throttler`:
  - `POST /auth/login` — 5 requests per 60s (configurable via `LOGIN_THROTTLE_LIMIT` / `LOGIN_THROTTLE_TTL`)
  - `POST /auth/forgot-password` — 3 requests per 60s (configurable via `FORGOT_PASSWORD_THROTTLE_LIMIT` / `FORGOT_PASSWORD_THROTTLE_TTL`)
  - `POST /auth/register` — 10 requests per 60s (configurable via `THROTTLE_LIMIT` / `THROTTLE_TTL`)
  - `POST /auth/reset-password`, `/auth/verify-email`, `/auth/confirm-email-change`, `/auth/resend-verification`, `/auth/refresh` — 10 requests per 60s
  - Rate-limited responses return **429 Too Many Requests** with a `Retry-After` header
- **Account Lockout** — Accounts are temporarily locked after consecutive failed login attempts:
  - Default threshold: 5 failed attempts (configurable via `MAX_LOGIN_ATTEMPTS`)
  - Default lockout duration: 15 minutes (configurable via `LOCKOUT_DURATION_MINUTES`)
  - Locked accounts receive **423 Locked** with `errors.ACCOUNT_LOCKED` message
  - Accounts auto-unlock after the lockout duration expires
  - Successful login resets the failed attempt counter
  - Admin unlock endpoint: `PATCH /admin/users/:id/unlock` (requires admin role)
- **New Environment Variables**:
  - `THROTTLE_TTL`, `THROTTLE_LIMIT` — default rate limiting
  - `LOGIN_THROTTLE_TTL`, `LOGIN_THROTTLE_LIMIT` — login-specific rate limiting
  - `FORGOT_PASSWORD_THROTTLE_TTL`, `FORGOT_PASSWORD_THROTTLE_LIMIT` — forgot-password-specific rate limiting
  - `MAX_LOGIN_ATTEMPTS` — failed attempts before lockout
  - `LOCKOUT_DURATION_MINUTES` — lockout duration in minutes
- **i18n Translations** for rate limiting (`errors.RATE_LIMITED`) and account lockout (`errors.ACCOUNT_LOCKED`) in English, Spanish, and Portuguese

### Changed

- `AuthService.login()` now checks account lockout state before password validation (security optimization)
- User entity includes new fields: `failedLoginAttempts` (number, default 0) and `lockedUntil` (Date, optional)
- **Auth action endpoints now answer `200 OK` instead of `201 Created`** (COU-262). These four
  endpoints declare `@HttpCode(200)` because they perform an action and create no resource:
  - `POST /auth/reset-password`
  - `POST /auth/verify-email`
  - `POST /auth/confirm-email-change`
  - `POST /auth/resend-verification`

  `POST /auth/register` keeps answering `201 Created` — it does create a user. Swagger already
  documented `200` for the four endpoints, so the implementation now matches the published contract.
- **Every collection endpoint now returns the same envelope** `{ data, total, page, limit, totalPages }`
  (COU-260): `GET /admin/users`, `GET /roles`, `GET /permissions`, `GET /admin/parameters`,
  `GET /admin/parameters/:group` and `GET /email/templates`.
  - `GET /roles` and `GET /permissions` used to answer `{ "roles": [...] }` and
    `{ "permissions": [...] }`; the collection key is now `data`.
  - `GET /admin/parameters`, `GET /admin/parameters/:group` and `GET /email/templates` used to answer
    a bare JSON array.
  - `GET /email/templates?active=` is now validated as a boolean: `true` returns the active templates,
    while omitting it — or sending `false` — returns every template, exactly as before COU-260. A
    non-boolean value answers `400` (it used to be silently ignored).
  - `page` and `limit` must be integers: a fractional value such as `page=1.5` now answers `400`
    instead of slicing at a fractional offset.
  - All six accept `page` (1-indexed, default 1) and `limit` (1-100, default 20).
    `total` and `totalPages` describe the whole (or filtered) set, so a client that used to receive
    every item must now read `total`/`totalPages` (or send `limit=100`) to page through it — for
    example `GET /permissions` answers the first 20 of the catalog by default.
  - Because those four endpoints now validate a query DTO and the global pipe runs
    `forbidNonWhitelisted`, an unknown query parameter answers `400` instead of being ignored.
  - The unreachable "plain array" branch of `GET /admin/users` was deleted: the `ValidationPipe`
    already defaulted `page` to 1, so that endpoint always answered the envelope.

### Security

- Brute-force protection on all public auth endpoints via configurable rate limiting
- Account lockout mechanism prevents credential stuffing attacks
- Admin unlock endpoint requires both authentication and admin role (403 for non-admin)

### API Response Changes

| Status Code | Condition |
|-------------|-----------|
| 429 | Rate limit exceeded — includes `Retry-After` header |
| 423 | Account locked — message: `errors.ACCOUNT_LOCKED` (i18n translatable) |

### Backward Compatibility

- **Migration (COU-260)**: read every collection from the `data` field of the response. Clients that
  used `response.roles` or `response.permissions` must switch to `response.data`; clients that read
  `GET /admin/parameters` or `GET /email/templates` as a root array must read `response.data` and can
  use `total` / `page` / `limit` / `totalPages`. `GET /admin/users` already answered an envelope, so
  only the removal of the impossible array branch affects its consumers (none over HTTP).
  Single-resource endpoints (`GET /admin/users/:id`, `GET /roles/:id` style responses,
  `GET /email/templates/:slug`) are unchanged.

- No database migration required — new User fields are optional with safe defaults
- Existing users automatically get `failedLoginAttempts: 0` and no `lockedUntil`
- **Migration (COU-262)**: clients that branch on the success status code must accept `200` for
  `POST /auth/reset-password`, `/auth/verify-email`, `/auth/confirm-email-change` and
  `/auth/resend-verification`; a check written as `status === 201` for those four will now see
  `200`. `POST /auth/register` is unaffected and still returns `201`. No route, payload or body
  shape changes in any of the five endpoints.
