# 570 — Añadir baja y estado del segundo factor en api-user

- **Feature**: `570-baja-estado-segundo-factor`
- **Issue**: https://github.com/countergank/api-user/issues/570
- **Base**: `origin/develop` — **Rama**: `feature/570-baja-estado-segundo-factor`
- **Estado**: EN IMPLEMENTACIÓN
- **Board**: api-user #4 · Status `In Progress` · Estimate 2 · Assignee `leandrojaviercepeda`

## Specs

Criterios de aceptación del ticket, citados verbatim.

- **S1** — “`POST /auth/2fa/disable` exige la contraseña actual **y** un segundo factor válido (TOTP o código de recuperación).”
- **S2** — “Al desactivar se purgan secreto TOTP, códigos de recuperación y flags de estado; no queda material reutilizable.”
- **S3** — “Se envía una notificación por email al usuario informando la desactivación.”
- **S4** — “`twoFactorEnabled` queda visible en `/auth/me` y en el detalle de usuario admin.”
- **S5** — “Swagger documentado y e2e: desactivación exitosa, con contraseña incorrecta rechazada, y estado visible en perfil y admin.”
- **S6** (scope fuera) — “Forzar enrolamiento desde el panel admin (futuro si se pide).” · “Cambios en el flujo de challenge.”

## Contexto

La familia 2FA quedó completa en alta y verificación (#566 enrolamiento TOTP, #567 challenge, #568
códigos de recuperación, #574 fix de enrolamiento) pero sin salida: `TwoFactorController`
(`src/auth/two-factor.controller.ts:17-19`) expone `POST auth/2fa/enroll`, `activate` y
`recovery-codes/regenerate`, y nada permite dar de baja el segundo factor ni consultarlo fuera de
`MeResponseDTO.recoveryCodesRemaining` (`src/auth/dto/me-response.dto.ts:17`).

## Diseño

- **Verificación de identidad**: contraseña con `UserService.validatePassword`
  (`src/user/service/user.service.ts:378`, requiere `findById(id, { includePassword: true })`) y
  segundo factor con TOTP (`totp.verify` vía `TwoFactorService`) **o** código de recuperación
  (`UserService.consumeRecoveryCode`, `src/auth/two-factor/recovery-code.ts:11`).
- **Purga**: `twoFactorSecret`, `recoveryCodeHashes`, `twoFactorEnabled` y `twoFactorAttempts`
  (`src/user/entities/user.entity.ts:143-160`) quedan sin material reutilizable.
- **Email**: se reutiliza el pipeline existente (`EmailEvents` → `src/email/listeners/email.listener.ts`
  → `EmailService.sendBySlug`), con slug nuevo en `DEFAULT_TEMPLATES`
  (`src/email/service/email-template.service.ts:33`) + html `defaults/en/pt` + sujeto i18n.
- **Estado**: `MeResponseDTO` (`src/auth/dto/me-response.dto.ts:17`) y `AdminUserDetailDTO`
  (`src/user/dto/admin-user-detail.dto.ts:14`) exponen `twoFactorEnabled`.

## Tasks

- **T1** — S1, S2, S5(Swagger): endpoint `POST auth/2fa/disable` con confirmación de identidad y purga. — sin commit (política del repo)
- **T2** — S3: notificación por email de la desactivación. — sin commit
- **T3** — S4, S5(Swagger): `twoFactorEnabled` en `/auth/me` y en el detalle admin. — sin commit
- **T4** — S5: e2e de baja exitosa, contraseña incorrecta y estado visible en perfil y admin. — sin commit
- **T5** — R3-guess-budget + R3-listener-send-unproved: throttle propio de `/auth/2fa/disable` (`TWO_FACTOR_DISABLE_THROTTLE_LIMIT/TTL`, 5/60 s) y spec directo del listener de email. — segundo work unit
- **T6** — R3-consume-before-purge: el código de recuperación se compara contra los hashes cargados en vez de consumirse antes del purge, así no queda una escritura intermedia que pueda fallar sola. — segundo work unit
- **T7** — R2-002 + R3-audit-before-pinned: `getBefore` deja de fijar `twoFactorEnabled: true`; se alinea con el resto del controlador y registra el evento, porque el aspecto de auditoría entrega el body y no el usuario. — segundo work unit
- **T8** — R2-001: la precedencia del subject (i18n gana, la semilla es el fallback en español) queda documentada en `DEFAULT_TEMPLATES` y pinneada con un test. — segundo work unit
- **T9** — R1 + R3-disable-lockout-edge: el fallo de envío del email se registra con `userId` y el estado sin salida (secreto no descifrable y sin códigos) deja un WARN explícito; el camino de operador sigue fuera de scope (S6). — segundo work unit

## Log

- **L1** — “usa la skill kickoff”
- **L2** — Selección del issue: #570 “Baja y estado del segundo factor” (continuidad de la familia 2FA #566–#574, estimate 2).
- **L3** — Evidencia de exploración: `two-factor.controller.ts:17-19` (rutas y guard), `two-factor.service.ts:22,28` (interfaces de respuesta), `user.entity.ts:143-160` (campos), `me-response.dto.ts:17` (DTO de perfil), `admin-user-detail.dto.ts:14` (detalle admin), `user.service.ts:378` (validatePassword), `totp-challenge.ts:174,180` (settle TOTP / recovery), `email.service.ts:39` + `email-template.service.ts:33` (pipeline y slugs semilla), `test/e2e/auth/two-factor.e2e-spec.ts` (e2e previo).
- **L4** — Política del repo (`AGENTS.md`): no hay commit sin autorización explícita de esa entrega exacta; T1–T4 se entregan en el árbol y se pide autorización al final.
- **L5** — T1: `TwoFactorService.disable` verifica contraseña y luego TOTP **o** código de recuperación, y purga con el `purgeTwoFactorEnrollment` existente (una escritura: `$unset` de secreto y hashes + flags). Un intento rechazado no toca nada: no gasta el budget de activación, porque gastarlo convertiría la fuerza bruta en una baja sin prueba de identidad. Evidencia: `npx jest --testPathPattern='two-factor\.service\.spec'` → 23/23; `src/auth` + `src/user` → 482 tests verdes.
- **L6** — T2: slug `two-factor-disabled` en `DEFAULT_TEMPLATES` + html `defaults/en/pt` + sujeto i18n en es/en/pt + `EmailEvents.TWO_FACTOR_DISABLED` + listener; el controlador emite el evento con `@RequestLang`. El test de `seedDefaults` sube de 10 a 11 plantillas. Evidencia: `src/email` + `src/auth` → 246 tests verdes.
- **L7** — T3: `twoFactorEnabled` en `MeResponseDTO` (noveno campo de la whitelist, `boolean` estricto) y en `AdminUserDetailDTO`; se actualizaron los tres pines de la whitelist de `/auth/me` (`me-response.dto.spec`, `auth.controller.spec`, `auth-me.e2e-spec`). Evidencia: `src/auth` + `src/user` + `src/email` → 548 tests verdes.
- **L8** — T4: seis casos e2e nuevos en `test/e2e/auth/two-factor.e2e-spec.ts` (sin auth, contraseña incorrecta, código incorrecto, baja por TOTP con email, baja por código de recuperación, factor inactivo). Evidencia: 32/32 en ese spec; `npm run test:unit` → 95 suites / 1257 tests; e2e afectados (auth-me, admin-user-account-state, admin-crud-pagination, swagger) → 52/52.
- **L9** — Verificación independiente: `S1`–`S5` todas cumplidas, sin bloqueantes. Advisory del verificador: la baja por código de recuperación son dos escrituras (consume + purge).
- **L10** — Review nativa (lineage `review-5732277bbcbeb9a9`, tier high, lentes risk/readability/reliability): **aprobada y ack consumido**. Sin bloqueantes; quedan hallazgos informativos como trabajo posterior: notificación de email que se traga el fallo de envío, subject duplicado (literal semilla vs i18n), `getBefore` fijado a mano en la auditoría, consume antes del purge, falta de throttle específico para adivinar el código en `/auth/2fa/disable`, estado sin salida cuando el secreto no descifra y no quedan códigos, y falta de test directo del listener de email.
- **L11** — Sin commits: la política del repo exige autorización explícita por entrega; el árbol queda con 19 archivos modificados y 7 nuevos a la espera de esa autorización.
- **L12** — Decisión del humano: corregir **los 8 hallazgos advisory** en un segundo work unit (T5–T9) y despuês commit + push. El commit del primer work unit (`1451596`, `feat(auth): add 2fa disable and expose factor state (#570)`) se hizo con autorización explícita y la rama se pusheó.
- **L13** — Correcciones del segundo work unit: el código de recuperación se **compara** contra los hashes cargados en vez de consumirse antes del purge (R3-consume-before-purge); el throttle gana un budget propio para `/auth/2fa/disable` (5/60 s, R3-disable-guess-budget); el listener de email loguea el `userId` cuando falla el envío (R1) y tiene spec directo (R3-listener-send-unproved); la precedencia del subject queda documentada y pinneada (R2-001); `getBefore` deja de fijar estado y registra el evento, como el resto del controlador (R2-002 + R3-audit-before-pinned), porque el aspecto de auditoría entrega el body y no el usuario — el intento intermedio de derivarlo del argumento dio 500 en e2e; el estado sin salida deja un WARN (R3-disable-lockout-edge).
- **L15** — Review del segundo work unit (lineage `review-782d8363d3b221e8`, tier high, risk+reliability): **aprobada y ack consumido**. Advisory informativos: (a) `R1-2fa-disable-throttle-case-bypass` — el matcheo por substring sobre la URL cruda permite saltar el budget propio; (b) `R3-unrecoverable-factor-warn-gap` — el WARN se disparaba por presencia del secreto y no por su descifrabilidad. Ambos corregidos en un tercer candidate.
- **L16** — Review del tercer candidate (lineage `review-d551de4c0210072e`): el lens de riesgo levantó un **CRITICAL determinista** (`R1-raw-url-route-throttle-bypass`: el budget se elegía sobre la URL completa, así que un query string con `/auth/2fa/challenge` desviaba el budget). Corrección aplicada y declarada: 57 de 138 líneas permitidas — la clasificación pasa a usar solo el pathname y se agregaron dos tests de guard.
- **L17** — Evidencia tras la corrección: `npm run test:unit` → 96 suites / 1269 tests; `two-factor.e2e-spec` → 32/32; `dynamic-throttler.guard.spec` → 5/5.
- **L18** — Bloqueado: el paso nativo siguiente es la validación dirigida (`provider_targeted_validator`) y `gentle_review_capture` rechaza ese slot con "collectBinding is missing or stale for current STATUS" en las tres formas probadas (binding interno, objeto, wrapper con `validationRequest`). El work unit del segundo grupo queda sin commitear: la review sigue en `correction_required`.
- **L14** — Evidencia del segundo work unit: `two-factor.e2e-spec` 32/32, `npm run test:unit` 96 suites, e2e afectados 52/52. El throttle solo se prueba en la spec del guard: en el entorno e2e los parámetros no existen y `Number(undefined)` deja el límite inerte, que es el comportamiento previo del guard para una ruta sin configurar.
- **L19** — Commits de la entrega: **`1451596`** `feat(auth): add 2fa disable and expose factor state (#570)` (T1–T4) y **`0f8c8f7`** `fix(auth): harden the 2fa disable path against its own review (#570)` (T5–T9). Review nativa final: `review-bdb991a65aad871a` (risk + reliability + refuter + validator) aprobada y ack consumido. Slice: 1116 líneas autoradas en 2 commits; el PR se abre entero sobre `develop`.
