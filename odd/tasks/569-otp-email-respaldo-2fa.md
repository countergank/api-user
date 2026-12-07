# Feature: Añadir OTP por email como respaldo del segundo factor en api-user (#569)

Issue: https://github.com/countergank/api-user/issues/569
Branch: `feature/569-otp-email-respaldo-2fa` (base `origin/develop`)

## Specs

**Contexto (del issue, verbatim):** "Falta un respaldo cuando el usuario no tiene ni el dispositivo autenticador ni códigos de recuperación. El servicio ya tiene la familia de códigos de 6 dígitos por email (`email-change-code.ts`: CSPRNG, hash con salt de userId, TTL 10 min, budget de 5 intentos, throttle de reenvío 60 s) y el pipeline de email con templates, que este ticket reutiliza."

**Objetivo (verbatim):** "Permitir solicitar un código de 6 dígitos por email desde un challenge pendiente y validarlo como segundo factor alternativo."

**No-objetivos (verbatim):**
* Reemplazar el TOTP como canal principal.
* Enviar códigos a emails no verificados.

**Criterios de aceptación (verbatim):**

S1. `POST /auth/2fa/email-code` desde un challenge pendiente envía un código de 6 dígitos al email verificado del usuario, con un template de email nuevo.
S2. El código se guarda hasheado con el mismo esquema de la familia existente (salt por usuario), TTL 10 minutos y budget de 5 intentos.
S3. Un código de email válido en el challenge completa el login igual que un TOTP válido.
S4. Reenvío con throttle de 60 s y rate limit por intento de login, reutilizando los parámetros existentes.
S5. Si el usuario no tiene 2FA habilitado, el endpoint rechaza sin enviar nada.
S6. Swagger documentado y e2e del flujo completo, incluidos código expirado y budget agotado.

## Tasks

| ID | Spec | Route | Commit |
|----|------|-------|--------|
| T1 | S2 | inline: familia de código de email para 2FA (`src/auth/two-factor/email-code.ts`) reutilizando CSPRNG + hash sha256 con salt de userId de `email-change-code.ts`, constantes TTL 10 min / 5 intentos / reenvío 60 s, y campos dedicados en `user.entity.ts` + primitivas del repository | — |
| T2 | S1, S5 | inline: `POST /auth/2fa/email-code` (challenge pendiente → código al email, template nuevo, rechazo sin envío si no hay 2FA activo), evento + listener de email | — |
| T3 | S3 | inline: `verifyChallenge` acepta el código de email como factor alternativo (dispatch por forma de código, budget de challenge compartido intacto) | — |
| T4 | S4 | inline: throttle de reenvío 60 s + rate limit de ruta en `DynamicThrottlerGuard`/`parameter-definitions.ts` reutilizando los parámetros existentes | — |
| T5 | S6 | inline: Swagger (decorator + examples) del endpoint nuevo | — |
| T6 | S6 | inline: e2e del flujo completo (envío → login con código, expirado, budget agotado, sin 2FA, throttle, reenvío) + unit specs de la familia de código | — |

Estado del entorno de tests: unit (`npm run test`) y e2e (`npm run test:e2e`) requieren las dependencias del repo (Mongo/Redis del harness de test). Se reporta el conteo real, sin estimaciones.

Nota de tracking: el mirror Engram (`odd/569-otp-email-respaldo-2fa/tasks`) no está disponible en esta sesión (no hay paquete de memoria activo); el seguimiento vive en este archivo y en el `todo` visible.

## Log

L1 (sesión actual, leandrojaviercepeda): "usa la skill kickoff". Sin ticket nombrado: se listaron los 3 abiertos del board api-user y se eligió **#569** por continuidad con los últimos tres cerrados (todas la línea 2FA: #568 códigos de recuperación, #574 enrolamiento, #570 baja/estado).
L2 (sesión actual, agente): board api-user (#4) → `In Progress` (item `PVTI_lADOBxekRc4BptzMzhL9PLY`); rama `feature/569-otp-email-respaldo-2fa` creada desde `origin/develop` con `--no-track`; árbol limpio de partida.
L3 (sesión actual, agente): exploración delegada a gentle-ai-explore (límite de evidencia del padre agotado). Evidencia clave: challenge pendiente = Redis `2fa:challenge:` (`src/auth/two-factor/totp-challenge.ts:18,80-88,200-202`), dispatch por forma de código en `verifyChallenge` (`:128-147`), familia 6 dígitos en `src/user/service/email-change-code.ts:9-12,24-45` con persistencia en el documento de usuario (`user.entity.ts:106-115`), pipeline de email por evento + slug (`src/email/service/email.service.ts:39-64`, `email.listener.ts:150-166`, `email-template.service.ts:60-66`), throttle dinámico por ruta (`src/config/throttle/dynamic-throttler.guard.ts:60-91`, `parameter-definitions.ts:116-128`), e2e en `test/e2e/auth/two-factor.e2e-spec.ts`, Swagger por factories en `src/auth/api-docs/`.
L4 (sesión actual, agente): decisiones de diseño tomadas dentro de lo que el issue deja abierto —
(a) **primitivos compartidos**: `src/common/utils/six-digit-code.ts` (CSPRNG de 6 dígitos, sha256 con salt de userId, comparación y detección de forma); `email-change-code.ts` y `auth/two-factor/email-code.ts` sólo declaran su política (TTL, budget, throttle) y delegan, así S2 usa *el mismo* esquema en vez de una copia. El spec existente de `email-change-code` sigue verde: la familia previa no cambió de comportamiento.
(b) **persistencia en el documento de usuario** (`twoFactorEmailCodeHash` con `select: false`, `…Expires`, `…Attempts`, `…SentAt`), igual que la familia existente: el challenge vive en Redis, pero el código es un dato del usuario y así el budget y el throttle sobreviven a cualquier instancia. `purgeTwoFactorEnrollment` ahora también borra ese estado: una baja del factor no puede dejar un respaldo vivo.
(c) **dispatch por forma en el challenge**: 10 caracteres → recovery code; 6 dígitos → TOTP primero y, si no settlea, el código de email. Un código de 6 dígitos incorrecto ahora incrementa el budget de la familia (una escritura) en vez de abortar sin tocar el store; el error observable sigue siendo el mismo `UA-AUTH-013`.
(d) **compensación de claim**: como en #568, si el claim del challenge se pierde contra una submisión concurrente, el código de email consumido se re-arma con el hash y la expiración leídos antes de consumir.
(e) **S4 sin parámetros nuevos**: el reenvío de 60 s es de la familia y el rate limit de ruta reutiliza `TWO_FACTOR_CHALLENGE_THROTTLE_LIMIT/TTL` mapeando `/auth/2fa/email-code` en `DynamicThrottlerGuard`, porque el issue pide reutilizar los parámetros existentes.
(f) **S5 y no-objetivo de email**: sin factor activo → `TWO_FACTOR_NOT_ENROLLED` (`UA-AUTH-012`); dirección sin verificar (`emailVerificationToken` presente) → `VALIDATION_ERROR` (`UA-COM-005`). En ambos casos no se emite el evento de email.
L5 (sesión actual, agente): T1–T6 implementados. Evidencia observada: e2e nuevo `test/e2e/auth/two-factor-email-code.e2e-spec.ts` **13/13**; suite unit **98 suites / 1280 tests** verdes; suite e2e completa **38 suites / 412 tests** verdes; `tsc --noEmit` limpio. RED observado en T1 (`six-digit-code.spec.ts` y `email-code.spec.ts` fallaron por módulo inexistente antes de implementar). Cambios en código compartido y cómo queda pinneada la conducta previa: `email-change-code.ts` delega en los primitivos compartidos (comportamiento idéntico por construcción; su spec de 18 casos sigue verde y el e2e de `user-profile` también); `purgeTwoFactorEnrollment` suma el `$unset` del estado del código de email (baja del factor no deja respaldo vivo; e2e de disable verde); `verifyChallenge` cambia el dispatch por forma (un 6 dígitos incorrecto ahora incrementa el budget de la familia: misma respuesta `UA-AUTH-013`, cubierto por los e2e de challenge existentes y por el nuevo). Pin de contrato actualizado donde el cambio lo exige: `email-template.service.spec.ts` pasa de 11 a 12 templates sembrados y asserta el slug `two-factor-email-code`. Sin commit: pendiente de autorización explícita.
L6 (sesión actual, leandrojaviercepeda): "vamos" — autoriza el commit exacto propuesto (diff y mensaje mostrados antes). Commit `ed142df` en `feature/569-otp-email-respaldo-2fa` (30 archivos, +1181/−56); el hook pre-commit re-validó la suite completa antes de crearlo (98 suites / 1280 tests).
L7 (sesión actual, agente): review ordinary sobre el rango commiteado `origin/develop..ed142df` (lenses risk/resilience/readability/reliability), tier high por escalado del item 2.
L8 (sesión actual, agente): el review nativo del rango commiteado (4 lentes + refuter) devolvió `correction_required` con **2 CRITICAL candidate-caused**: `R3-email-attempt-budget-race` (el budget de 5 intentos se contaba con read-modify-write: dos submits concurrentes podían leer el mismo valor y colapsar en un solo incremento) y `R4-email-code-throttle-toctou` (el throttle de 60 s se chequeaba en aplicación y se aplicaba con un update incondicional: N requests concurrentes pasaban todas y mandaban N mails). Corrección (165 líneas de diff, dentro del budget de 200): `$inc` server-side para el budget con el conteo devuelto por el servidor decidiendo la limpieza, y emisión del código en **una** escritura condicional (`issueTwoFactorEmailCode`, filtro sobre `twoFactorEmailCodeSentAt`) que admite exactamente un ganador. Pins nuevos: 2 e2e de concurrencia (dos envíos en paralelo → un 200 + un 400 y un solo mail; cinco códigos incorrectos en paralelo → budget consumido y código destruido). Evidencia: tsc limpio, e2e de 2FA 47/47 (los dos archivos), unit 98 suites / 1280 tests.
L9 (sesión actual, agente): review cerrado **aprobado** (lineage `review-ce56d80c3445778a`, acknowledge exacto, autoridad quemada; target `sha256:447b8800…`). Commit `5b01802` (corrección R3/R4) y push de la rama a `origin` con tracking. Los 11 advisory del review se corrigieron después, salvo los que el spec manda: **R1-email-code-hash-bruteforce** se acepta tal cual porque S2 exige "el mismo esquema de la familia existente (salt por usuario)" (sha256 con salt), y **R1-email-code-throttle-race** ya lo cerró R4. **R3/R4-email-send-failure-swallowed** quedaron *refuted* por el refuter, sin acción (el listener sigue el patrón existente de la familia: loguea sin el código). Corregidos: `@IsNotEmpty`/`@MaxLength(200)` en el DTO con ejemplo base64url real (R1-token-length, R2-004); el caso `UA-AUTH-012` documentado como 400 en vez de 409 (R2-001, R3-swagger); comentarios de evento separados (R2-002); cita `S8`→`S1` (R2-003); y los tres campos de metadata `select: false` con select explícito en el flujo y en el helper e2e (R1-metadata-exposure). Ese último cambio destapó un bug propio que el test nuevo cazó: `$inc` con `{new: true}` no devolvía el contador al estar `select: false`, así que el budget leía 0 y nunca limpiaba el código; el `$inc` ahora selecciona el campo explícitamente.
