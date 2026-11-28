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
| T1 | S1 | inline: recovery-code family (`src/auth/two-factor/recovery-code.ts`, CSPRNG Crockford base32, sha256 con salt de userId) + `recoveryCodeHashes` en user entity (`select: false`) + consumo atómico `$pull`, replace y count en repository/service | pending |
| T2 | S1 | inline: `activate` genera 10 códigos, persiste solo hashes en el mismo write y los devuelve una única vez | pending |
| T3 | S2, S3 | inline: `verifyChallenge` con fallback a recovery code (DTO ampliado a 6 dígitos o 10 chars, case-insensitive, budget compartido, `$pull` atómico) | pending |
| T4 | S4 | inline: `POST /auth/2fa/recovery-codes/regenerate` con JwtAuthGuard, audit sin códigos, Swagger decorator + examples | pending |
| T5 | S5 | inline: `recoveryCodesRemaining` en `MeResponseDTO` + conteo fresh desde el store solo para 2FA activo | pending |
| T6 | S6 | inline: e2e completo (21 tests) + examples Swagger + CHANGELOG; sin kinds de error nuevos (reutiliza UA-AUTH-012/013) | pending |

## Estado final

Suite unit: 94 suites / 1224 tests verdes. Suite e2e: 37 suites / 388 tests verdes. `tsc --noEmit` limpio. Los dos pines de contrato actualizados (`MeResponseDTO` spec y e2e `/auth/me`) reflejan exactamente el campo nuevo que pide S5; ningún otro comportamiento pedido cambió (diferencial cubierto por las suites existentes en verde). Sin commit: pendiente de autorización explícita.

## Log

L1 (2026-11-28, leandrojaviercepeda): "Usa la skill kickoff" — bootstrap del issue #568 con la skill kickoff; luego "vamos" — autoriza la implementación con tracking ODD.
L2 (2026-11-28, agente): issue elegido por continuidad con #566/#567 (línea 2FA); board movido a In Progress; rama `feature/568-codigos-recuperacion-2fa` desde `origin/develop` (sin upstream). Exploration delegada a gentle-ai-explore: mapa de integración con `path:line` (two-factor.service, totp-challenge, email-change-code family, user entity Mongoose, DTOs, e2e harness, formato ODD).
L3 (2026-11-28, agente): decisiones de diseño — códigos de 10 chars Crockford base32 (32^10 ≈ 10^15: más entropía que 6 dígitos porque son duraderos, no TTL-bound); hash sha256 con salt de userId (misma familia que email-change-code); consumo atómico `findOneAndUpdate` + `$pull` (reuso y regeneración rechazados por construcción, sin race); sin kinds de error nuevos: se reutilizan UA-AUTH-012/013/014. `purgeTwoFactorEnrollment` ahora también purga `recoveryCodeHashes` (baja futura de 2FA, #570).
L4 (2026-11-28, agente): T1–T6 implementados test-first (RED→GREEN por tarea). Evidencia: unit 1224/1224 (94 suites), e2e 388/388 (37 suites, incluye los 21 de two-factor), tsc limpio. Pines de contrato actualizados solo donde S5 lo pide. CHANGELOG actualizado. Sin commit: el ODD registra el sha cuando se autoriza.
