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
