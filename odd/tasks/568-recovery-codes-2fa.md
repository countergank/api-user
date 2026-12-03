# Feature: Añadir códigos de recuperación del segundo factor en api-user (#568)

Issue: https://github.com/countergank/api-user/issues/568
Branch: `feature/568-codigos-recuperacion-2fa` (base `origin/develop`)

## Specs

S1. Al activar TOTP se generan 10 códigos de un solo uso, guardados hasheados (nunca en claro) y mostrados una única vez en la respuesta de activación.
S2. Un código de recuperación válido presentado en el challenge equivale a un TOTP válido y el código queda marcado consumido.
S3. Un código ya consumido o regenerado es rechazado.
S4. Endpoint autenticado para regenerar el set, que invalida todos los códigos anteriores.
S5. La cantidad de códigos restantes es consultable desde el perfil del usuario autenticado.
S6. Swagger documentado y e2e: activación → consumo de un código → reuso rechazado → regeneración invalida los viejos.

No-objetivos (del issue):
* OTP por email como respaldo (ticket siguiente, #569).
* Cambiar el challenge TOTP principal.

## Tasks

| ID | Spec | Route | Commit |
|----|------|-------|--------|
| T1 | S1 | inline: recovery-code family (`src/auth/two-factor/recovery-code.ts`, CSPRNG Crockford base32, sha256 con salt de userId) + `recoveryCodeHashes` en user entity (`select: false`) + consumo atómico `$pull`, replace y count en repository/service | b31c3a6 |
| T2 | S1 | inline: `activate` genera 10 códigos, persiste solo hashes en el mismo write y los devuelve una única vez | b31c3a6 |
| T3 | S2, S3 | inline: `verifyChallenge` con fallback a recovery code (DTO ampliado a 6 dígitos o 10 chars, case-insensitive, budget compartido, `$pull` atómico) | b31c3a6 |
| T4 | S4 | inline: `POST /auth/2fa/recovery-codes/regenerate` con JwtAuthGuard, audit sin códigos, Swagger decorator + examples | b31c3a6 |
| T5 | S5 | inline: `recoveryCodesRemaining` en `MeResponseDTO` + conteo fresh desde el store solo para 2FA activo | b31c3a6 |
| T6 | S6 | inline: e2e completo (21 tests) + examples Swagger + CHANGELOG; sin kinds de error nuevos (reutiliza UA-AUTH-012/013) | b31c3a6 |
| T7 | Endurecimiento post-review | worker: correcciones de los 10 hallazgos advisory del review nativo (ver sección Review nativo) | 05b2191 |

Suite-final T7: unit 1242/1242 (95 suites), e2e 391/391 (37 suites), tsc limpio. RED no observado en T7 (implementación precedió a los tests, diseños pre-aprobados — reportado honestamente). Desviaciones menores aprobadas por el padre: una sola carga de usuario en el step-up, claim inline en verifyChallenge, nota de CHANGELOG sobre invalidación de códigos ya emitidos por el cambio de esquema de hash.

## Review nativo (aprobado — lineage `review-519b26c65bbe0adf`)

Review ordinary con lenses risk/readability/reliability sobre `origin/develop..HEAD`. Cerró **aprobado**; los 10 hallazgos son advisory (no bloqueantes, no abren corrección nativa) y el owner decidió corregirlos todos antes del push. Diseños de corrección:

| ID | Severidad | Hallazgo | Corrección |
|----|-----------|----------|------------|
| R1-code-burned-before-claim / R3-1 | WARNING | El código recovery se consume (`$pull`) antes del claim del challenge: una submisión concurrente perdedora quema un código de un solo uso sin sesión | Compensación: si el claim falla tras consumir, restaurar el hash con `$addToSet` (`restoreRecoveryCode` en repository/service); rama recovery explícita, sin `\|\|` |
| R1-count-loads-hashes | SUGGESTION | `countRecoveryCodes` carga el array completo de hashes para contar en memoria | Agregación `$project { count: { $size: { $ifNull: ['$recoveryCodeHashes', []] } } }` con guard `Types.ObjectId.isValid` |
| R1-fast-unsalted-hash | SUGGESTION | sha256 rápido sin secreto de servidor: un dump de DB permite grind offline del espacio de ~50 bits | HMAC-SHA256 con clave derivada por scrypt de `ENCRYPTION_PASSWORD` (`deriveRecoveryCodeHmacKey`, espejo del patrón de `totp-cipher.ts`); clave cacheada lazy en cada servicio |
| R1-regenerate-no-stepup | WARNING | regenerate solo exige bearer token: un token robado acuña códigos que persisten tras la expiración del token | Step-up: `currentPassword` obligatorio en el body de `POST /auth/2fa/recovery-codes/regenerate`, validado antes de regenerar (consistente con #570 y `change-password`); error `INVALID_CREDENTIALS` en 401 |
| R2-length-constraint-looser | SUGGESTION | `@Length(6, 10)` admite 7-9 chars que el regex rechaza | Eliminar `@Length`, dejar solo `@Matches` |
| R2-rejection-sampling-noop | WARNING | El guard de rejection sampling es no-op (256 % 32 == 0) y el comentario engaña | Módulo directo con comentario honesto sobre el invariante 256/32 |
| R2-short-circuit-side-effects | SUGGESTION | El `\|\|` esconde la mutación `$pull` del segundo operando | Ramas explícitas: `settleWithRecoveryCode` y `claimChallenge` como métodos privados con nombre que anuncia el efecto |
| R3-2 | WARNING | El guard de regenerate sin 2FA activo no tiene tests | Tests unit de `regenerateRecoveryCodes` (happy, not-enrolled, wrong password) + e2e (400 UA-AUTH-012 autenticado sin 2FA; 401 contraseña incorrecta) |
| R3-3 | SUGGESTION | Intentos TOTP fallidos llegan al settlement recovery con query guaranteed-miss | Shape guard: `code.length !== RECOVERY_CODE_LENGTH` → `INVALID_TWO_FACTOR_CODE` sin roundtrip al store |

Nota de diseño (compensación): la restauración con `$addToSet` puede, en una ventana patológica, re-insertar un hash de un set viejo si el usuario regeneró concurrentemente con la submisión perdedora; se acepta porque el caso alternativo (perder un código permanente en un doble-submit, comportamiento común) es peor y más frecuente.

## Estado final

Suite unit: 94 suites / 1224 tests verdes. Suite e2e: 37 suites / 388 tests verdes. `tsc --noEmit` limpio. Los dos pines de contrato actualizados (`MeResponseDTO` spec y e2e `/auth/me`) reflejan exactamente el campo nuevo que pide S5; ningún otro comportamiento pedido cambió (diferencial cubierto por las suites existentes en verde). Sin commit: pendiente de autorización explícita.

## Log

L1 (2026-11-28, leandrojaviercepeda): "Usa la skill kickoff" — bootstrap del issue #568 con la skill kickoff; luego "vamos" — autoriza la implementación con tracking ODD.
L2 (2026-11-28, agente): issue elegido por continuidad con #566/#567 (línea 2FA); board movido a In Progress; rama `feature/568-codigos-recuperacion-2fa` desde `origin/develop` (sin upstream). Exploration delegada a gentle-ai-explore: mapa de integración con `path:line` (two-factor.service, totp-challenge, email-change-code family, user entity Mongoose, DTOs, e2e harness, formato ODD).
L3 (2026-11-28, agente): decisiones de diseño — códigos de 10 chars Crockford base32 (32^10 ≈ 10^15: más entropía que 6 dígitos porque son duraderos, no TTL-bound); hash sha256 con salt de userId (misma familia que email-change-code); consumo atómico `findOneAndUpdate` + `$pull` (reuso y regeneración rechazados por construcción, sin race); sin kinds de error nuevos: se reutilizan UA-AUTH-012/013/014. `purgeTwoFactorEnrollment` ahora también purga `recoveryCodeHashes` (baja futura de 2FA, #570).
L4 (2026-11-28, agente): T1–T6 implementados test-first (RED→GREEN por tarea). Evidencia: unit 1224/1224 (94 suites), e2e 388/388 (37 suites, incluye los 21 de two-factor), tsc limpio. Pines de contrato actualizados solo donde S5 lo pide. CHANGELOG actualizado. Sin commit: el ODD registra el sha cuando se autoriza.
L5 (2026-11-28, leandrojaviercepeda): "vamos" — autoriza el commit exacto propuesto. Commit `b31c3a6` (21 archivos, +740/-46) en `feature/568-codigos-recuperacion-2fa`; el hook pre-commit re-validó la suite completa (1224/1224) antes de crearlo. Nota de slice: 786 líneas authored en un solo commit supera la guía de ~400; se acepta como slice único porque el feature cierra completo (T1–T6 interdependientes sobre el mismo contrato de challenge) y no hay commits siguientes en la rama.
L6 (2026-11-28, leandrojaviercepeda): "vamos Si salen hallazgos corregimos todos y despues commit + push" — autoriza review nativo del rango commiteado; corrección de todos los hallazgos; commit + push posteriores.
L7 (2026-11-28, agente): review ordinary (risk/readability/reliability) sobre `origin/develop..b31c3a6` — tier high, cerró **aprobado** con 10 hallazgos advisory (sección Review nativo); autoridad quemada con acknowledge-approved exacto. El slot review-reliability falló 3 veces por generación vacía del reviewer (stopReason length) antes de completarse en el 4º intento. T7 delegado a gentle-ai-worker con los diseños de la tabla.
