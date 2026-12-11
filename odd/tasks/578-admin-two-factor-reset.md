# 578 — Baja del segundo factor ajeno en api-user

- **Feature**: `578-admin-two-factor-reset`
- **PR**: https://github.com/countergank/api-user/pull/580 → base `develop` · CI en verde
- **Issue**: https://github.com/countergank/api-user/issues/578
- **Base**: `origin/develop` @ `019740b` — **Rama**: `feature/578-baja-segundo-factor-ajeno`
- **Board**: api-user #4 · **Status**: In Progress · **Estimate**: 3 · **Assignee**: leandrojaviercepeda
- **Estado**: EN IMPLEMENTACIÓN

## Specs

Criterios de aceptación del ticket, citados verbatim.

- **S1** — “`DELETE /admin/users/:id/2fa` responde 200 con `{ twoFactorEnabled: false }`, y deja `twoFactorEnabled` en false borrando el secreto TOTP, los códigos de recuperación y los reintentos pendientes.”
- **S2** — “La ruta exige un permiso dedicado (propuesta: `user:two-factor-reset`) sembrado en `DEFAULT_PERMISSIONS`; sin ese permiso responde 403 y no altera al usuario.”
- **S3** — “La ruta exige `currentPassword` del administrador actor como step-up; ausente o incorrecta responde 401 `UA-AUTH-002` y no altera al usuario.”
- **S4** — “Sobre un usuario sin segundo factor activo responde 400 `UA-AUTH-012` y no altera nada.”
- **S5** — “Sobre la propia cuenta del actor responde 400 con un código propio del dominio y no altera nada.”
- **S6** — “Sobre un `id` inexistente responde 404 y no altera nada.”
- **S7** — “Deja una entrada de auditoría con la acción nueva, el actor, el usuario afectado y la IP de origen.”
- **S8** — “Envía al afectado un email de aviso de la desactivación usando la plantilla i18n (es/en/pt).”
- **S9** — “Los tests cubren el éxito, cada rechazo (permiso, contraseña, factor inactivo, auto-target, 404) y que ningún rechazo muta al usuario ni emite el email.”
- **S10** — “La ruta queda documentada en `api-docs` y el permiso nuevo aparece en la matriz de roles.”
- **S11** *(scope fuera)* — “La baja del propio usuario: `POST /auth/2fa/disable` (#570) ya la cubre.” · “Forzar el re-enrolamiento del afectado.” · “Cerrar las sesiones del afectado: `POST /admin/users/:id/logout-all` ya existe y queda como acción separada.” · “Un flujo de doble aprobación entre dos administradores.” · “Comparar jerarquía de roles: el modelo de roles no expone nivel ni prioridad, así que la autorización se resuelve solo por permiso.”

## Contexto (evidencia)

- Baja propia: `src/auth/two-factor.controller.ts:88-113` → `src/auth/two-factor/two-factor.service.ts:186-206`, purge real en `src/user/repository/user.repository.ts:248-262` (`$unset` de secreto, códigos de recuperación y código por email; `$set` de `twoFactorEnabled: false` y contadores a 0), envuelto por `UserService.purgeTwoFactorEnrollment` (`src/user/service/user.service.ts:292-299`).
- Patrón de ruta admin: `src/user/controller/admin-session.controller.ts:17-19` (`@Controller('admin/users')` + `JwtAuthGuard → PermissionGuard → RolesGuard` + `@Roles(UserRole.ADMIN)`) y `logout-all` (`:66-85`) como molde de permiso + auditoría + `@RequestLang`.
- `AuthModule` importa `UserModule` (`src/auth/auth.module.ts:19`) y sólo exporta `AuthService`/`JwtModule` (`:35`): el controlador admin no puede depender de `TwoFactorService` sin crear un ciclo. La lógica vive en `UserModule`.
- Auditoría: `@AuditAction({action, resource, getResourceId})` (`src/common/audit/audit.decorator.ts:21-23`); el interceptor toma actor desde CLS, `ipAddress` del request y `resourceId` del decorador (`src/common/audit/audit.interceptor.ts:51-55`). `action` es string libre, no hay registro de constantes.
- Email: `EmailEvents.TWO_FACTOR_DISABLED` + plantilla `two-factor-disabled` ya existentes en `defaults`/`en`/`pt` (`src/email/service/email-template.service.ts:109-115`, `src/email/listeners/email.listener.ts:226-236`, payload `src/email/interfaces/email-events.interface.ts:119-124`). Se reutiliza: el aviso es el mismo hecho de negocio.
- Códigos libres: la familia `UA-AUTH-*` llega hasta `015` (`src/common/errors/error-kind.ts:180-204`).
- Catálogo de permisos duplicado: `src/rbac/services/permission.service.ts:14-37` y `test/global-setup.js:5-30`.

## Diseño

- **`src/common/errors/error-kind.ts`** (S5): nueva kind `TWO_FACTOR_SELF_TARGET_FORBIDDEN`, group `AUTH`, code `UA-AUTH-016`, `statusCode: 400`.
- **`src/rbac/services/permission.service.ts`** + **`test/global-setup.js`** (S2, S10): `user:two-factor-reset`, categoría `USER` / `'user'`. El rol `admin` la obtiene por el comodín `'*'` de `DEFAULT_ROLES` (`src/rbac/services/role.service.ts:44`), que es la matriz de roles del repo.
- **`src/user/dto/admin-reset-two-factor.dto.ts`** (S3): `currentPassword: string` obligatorio, `@ApiProperty`, `@IsString` + `@MinLength(1)`.
- **`src/user/service/admin-two-factor-reset.service.ts`** (S1, S3-S6): `reset(actorId, targetId, currentPassword)`, en `UserModule`, sobre `UserService` (`findById` con `includePassword`, `validatePassword`, `purgeTwoFactorEnrollment`). Orden de validación explícito: target inexistente → `USER_NOT_FOUND` (404) · auto-target → `UA-AUTH-016` · step-up inválido → `INVALID_CREDENTIALS` (401 `UA-AUTH-002`) · sin factor activo → `TWO_FACTOR_NOT_ENROLLED` (400 `UA-AUTH-012`). El estado de enrolamiento se consulta recién después del step-up para no filtrarlo a quien no probó la contraseña.
- **`src/user/controller/admin-two-factor.controller.ts`** (S1, S2, S7, S8): `@Controller('admin/users')` + los tres guards + `@Roles(UserRole.ADMIN)`, `@Delete(':id/2fa')`, `@RequirePermissions('user:two-factor-reset')`, `@AuditAction({action:'USER_TWO_FACTOR_RESET', resource:'user', getResourceId: args[0]})` (el `@Param('id')` va primero para que el audit apunte al afectado), y emisión de `EmailEvents.TWO_FACTOR_DISABLED` con los datos del afectado, igual que `user.controller.ts:233-246` emite el cambio de email.
- **`src/user/api-docs/admin-two-factor.decorator.ts`** + barrel `src/user/api-docs/index.ts` (S10): `ResetUserTwoFactorDoc`, `ApiTags('Admin Users')`, siguiendo `ResetPasswordDoc` (`src/user/api-docs/user.decorator.ts:272-295`) y el molde completo de `ApplyDisableTwoFactorDoc` (`src/auth/api-docs/two-factor.decorator.ts:149-186`), con sus ejemplos.
- **`src/user/user.module.ts`**: alta del controlador y del provider.
- **`src/common/audit/audit-aspect.interceptor.ts`** (S7): el aspecto de acciones de negocio emitía `correlationId`, `userId`, `action`, `resource` y `resourceId`, **sin `ipAddress`** (`audit-aspect.interceptor.ts:45-56`), aunque el payload y el repositorio ya lo soportan (`interfaces/audit-event-payload.interface.ts:7`, `audit-log.repository.ts:18`). Se agrega `ipAddress` con la misma resolución que el interceptor HTTP (`audit.interceptor.ts:53`). Es la única forma de cumplir S7: la entrada con la acción nueva tiene que traer la IP de origen.
- **Sin cambios** en `POST /auth/2fa/disable`, en sesiones del afectado, ni re-enrolamiento (S11).

## Tasks

| ID | Specs | Ruta | Commit |
|---|---|---|---|
| T1 | S5 | `src/common/errors/error-kind.ts` | `d899d7f` |
| T2 | S2, S10 | `src/rbac/services/permission.service.ts`, `test/global-setup.js` | `d899d7f` |
| T3 | S1, S3-S6 | `src/user/dto/admin-reset-two-factor.dto.ts`, `src/user/service/admin-two-factor-reset.service.ts` | `3b97779` |
| T4 | S1, S2, S7, S8 | `src/user/controller/admin-two-factor.controller.ts`, `src/user/user.module.ts` | `3b97779` |
| T5 | S10 | `src/user/api-docs/admin-two-factor.decorator.ts`, `src/user/api-docs/index.ts` | `3b97779` |
| T6 | S1-S9 | `src/user/service/admin-two-factor-reset.service.spec.ts`, `src/user/controller/admin-two-factor.controller.spec.ts` | `3b97779` |
| T6b | S1-S9 | `test/e2e/user/admin-two-factor-reset.e2e-spec.ts`, `test/e2e/rbac/permission-guard.e2e-spec.ts` | `653a3bd` |
| T8 | S7 | `src/common/audit/audit-aspect.interceptor.ts` + spec (ipAddress en la acción de negocio) | `41371ab` |
| T7 | S1-S10 | `tsc`, `npm test`, e2e focalizado (`admin-two-factor-reset`, `permission-guard`, admin user suites) | — |
| T9 (R2-002) | higiene del catálogo | unificar la deriva `session:read`/`session:revoke`/`cache:read` y agregar un test de paridad entre `DEFAULT_PERMISSIONS` y `test/global-setup.js` | `96e5c4c` |
| T10 (R2-003) | higiene de auditoría | extraer la resolución de IP a un helper compartido por los dos interceptores de auditoría | `17868fc` |
| T11 (R2-004) | higiene de tests | reemplazar el conteo mágico del registro de errores por invariantes reales (códigos únicos, claves consistentes, prefijos por grupo) | `33bfaa0` |
| T12 (R2-005) | contrato del DTO | fijar en unit el paso de step-up: cuerpo vacío valida y el servicio responde 401 `UA-AUTH-002` | `e541e47` |

## Verificación

- **S1/S3/S4/S5/S6 (comportamiento)**: unit del servicio (cada camino y que ningún rechazo invoque `purgeTwoFactorEnrollment`) + e2e que consulta al usuario en Mongo después de cada rechazo y afirma que el secreto y los códigos siguen intactos y que `twoFactorEnabled` no cambió.
- **S2 (permiso)**: unit del controlador con `Reflector.get(PERMISSIONS_KEY, ...)` como en `admin-session.controller.spec.ts:56-70` + e2e con un rol que no tiene el permiso (403 y usuario intacto).
- **S3 (step-up)**: e2e con `currentPassword` ausente (400 de validación, no muta) y con contraseña incorrecta (401 `UA-AUTH-002`, no muta).
- **S7 (auditoría)**: e2e que lee el audit log y afirma acción, actor, `resourceId` del afectado.
- **S8 (email)**: e2e que escucha `EmailEvents.TWO_FACTOR_DISABLED` una vez en el éxito (patrón de `test/e2e/auth/two-factor.e2e-spec.ts:671`) y que afirma que no se emite en cada rechazo.
- **S10 (docs)**: el e2e de Swagger afirma que la ruta aparece con el tag `Admin Users`; el permiso nuevo queda en el catálogo sembrado y en `test/global-setup.js`.
- **Todos**: `npx tsc --noEmit`, `npm test`, y el e2e focalizado.

## TODO

Pendientes aceptados, no bloqueantes. Se resuelven de a uno, con commit y push por hallazgo.

| ID | Origen | Qué falta |
|---|---|---|
| TODO-1 | `review-80844aca70d075dc` · `R2-request-guard-dropped` | ~~El helper `resolveRequestIp` perdió el `request?.` del baseline~~ **Resuelto** en `419b995`: el helper acepta `undefined`/`null` y el spec fija que devuelve `'unknown'` en vez de lanzar. |
| TODO-2 | `R3-001` | El test de paridad compara pertenencia (Set), no cardinalidad: un nombre duplicado en cualquiera de las dos copias del catálogo se le escapa. Comparar longitudes y arreglos ordenados. |
| TODO-3 | `R2-text-extraction-parity-fragility` · `R3-002` | El guardián de paridad parsea el seed como texto y depende de su formato exacto. La salida de fondo es derivar las dos copias de un único módulo de catálogo. |
| TODO-4 | `R2-prefix-derivation-tri-state` | La agregación de prefijos del test de invariantes usa un `Map` con estado tri-valor implícito (`ausente` / `string` / `null`). Reemplazar por un fold con estados nombrados. |
| TODO-5 | prueba manual del humano | **Nombre del step-up** — ~~Decisión pendiente~~ **Resuelto** en `6b1d737`: el campo pasa de `currentPassword` a `adminPassword` en DTO, Swagger, servicio, specs y e2e, con el texto de Swagger diciendo explícitamente que es la contraseña del administrador actor y nunca la del afectado. Se mantiene el step-up: sin él, un token de admin robado alcanza para desarmar el 2FA de cualquier cuenta, que es el paso previo al takeover. |

## Log

- **L1** — “Usa la skill kickoff”
- **L2** (decisión) — Issue elegido por continuidad con #569/#570 (2FA) tras confirmación del humano: **#578**. Board a `In Progress`, rama `feature/578-baja-segundo-factor-ajeno` desde `origin/develop` @ `019740b`.
- **L3** (evidencia) — `session:read`/`session:revoke` existen en `test/global-setup.js` pero **no** en `DEFAULT_PERMISSIONS` de `src/rbac/services/permission.service.ts`: desvío preexistente, fuera de scope (S11). Se documenta, no se corrige acá.
- **L4** (decisión) — S3 pide 401 `UA-AUTH-002` también cuando `currentPassword` **falta**. Para cumplirlo, el DTO declara `currentPassword` opcional (`@IsOptional`) y la ausencia se rechaza en el servicio como credencial inválida; con `@MinLength(1)` el pipe global devolvería 400 `UA-COM-005` y rompería el criterio.
- **L5** (decisión) — S8 no pide copy propio: el aviso reutiliza la plantilla `two-factor-disabled` ya traducida (es/en/pt) y el evento `EmailEvents.TWO_FACTOR_DISABLED` que usa #570. Un texto distinto para ”lo hizo un administrador“ sería requisito nuevo.
- **L6** (decisión) — S10: la ”matriz de roles“ del repo no es un markdown, es `DEFAULT_ROLES` + el catálogo de permisos. Se prueba en dos lugares: la tabla `PROTECTED_ENDPOINTS` de `test/e2e/rbac/permission-guard.e2e-spec.ts` (ruta ↔ permiso) y el catálogo/rol admin en el e2e nuevo.
- **L7** (hallazgo) — El primer e2e completo falló en S7: **ninguna** acción de negocio auditada guarda `ipAddress`, porque `AuditAspectInterceptor` no lo incluía en el evento. Se corrigió ahí (T8) en vez de relajar el criterio; afecta a todas las acciones de negocio, así que se corre también el e2e de auditoría como verificación diferencial.
- **L8** (hallazgo) — Segundo fallo: `GET /permissions` pagina de a 20 por defecto, así que la aserción del catálogo necesitaba `?limit=100`. Tercero: el detalle admin devuelve `permissions: ['*']` para el rol admin, no la expansión; la cobertura de la matriz se prueba con `GET /roles`.
- **L9** (verificación independiente) — `gentle-ai-verify` sobre el working tree: S1-S11 **satisfied**, sin bloqueantes. Advisories atendidos: se agregaron el pin unitario de `ipAddress` en `audit-aspect.interceptor.spec.ts` (S7) y el del step-up con cadena vacía (S3), y se revirtió el reformateo cosmético del aspecto. Quedan documentados dos advisories no bloqueantes: `currentPassword` con tipo inválido (ej. número) lo rechaza el pipe global con 400 `UA-COM-005` (no 401) y el email de aviso usa el idioma del actor, igual que #570.
- **L10** (revisión nativa) — Lineage `review-00ea2230222fa0d4` (tier high, 17 archivos, 886 líneas, presupuesto de corrección 200). Los reviewers se materializan por relay del host; el lens `review-reliability` falló sin veredicto: `nan/deepseek-v4-pro` gastó 42.247 tokens de razonamiento con `stopReason: length` y no emitió artefacto. Nada quedó consumido: STATUS reofrece ambos slots en la misma revisión. No se infiere ningún problema del candidato. Falta decisión humana sobre el routing de reviewers para reintentar.
- **L11** (verificación ejecutada) — `npx tsc --noEmit --incremental false` → 0 · `npm test` → 100/100 suites, 1.293 tests · `npm run test:e2e -- admin-two-factor-reset` → 13/13 · `npm run test:e2e -- "test/e2e/(user|rbac|audit-logs)/"` → 20/20 suites, 229 tests. Sin RED observado para los archivos nuevos: los specs se escribieron después del código en la misma sesión (desvío declarado).
- **L12** (limpieza) — Se revirtieron los reflows cosméticos que `biome format --write` introdujo en `audit-aspect.interceptor.ts` y `permission-guard.e2e-spec.ts` para que el diff contenga solo el cambio de comportamiento; unit tests re-verdes (61 tests en las dos suites tocadas).
- **L13** (decisión humana) — **No se commitea todavía.** El humano tampoco pide reintentar el lens reliability con el routing actual: cambia él el routing de reviewers a `nan/glm5.3`/`thinking: high` (perfil `nan-quality`) y el lineage `review-00ea2230222fa0d4` se retoma en una sesión nueva recapturando los dos slots ofrecidos, sin autoridad quemada.
- **L14** (diagnóstico revisado) — El fallo del reviewer no es de cuentas ni de modelo: el evento reporta 19.189 tokens de entrada + 42.247 de razonamiento = 61.436 totales, `textChars: 0` y `stopReason: length`. El techo que actuó no fueron los 393.000 de `maxTokens` sino la ventana disponible: el razonamiento se la comió antes de emitir veredicto. La corrección de fondo es partir la candidata, no cambiar de modelo entre lenses.
- **L15** (autorización + commits) — El humano autoriza el plan de slices. Cuatro commits, cada uno con `npm test` en verde por el hook pre-commit:
  - `41371ab` fix(audit): record source ip on business actions — 2 archivos, 48 líneas
  - `d899d7f` feat(rbac): add user:two-factor-reset permission — 4 archivos, 25 líneas
  - `3b97779` feat(user): reset two-factor of another user — 8 archivos (el slice de riesgo alto, solo)
  - `653a3bd` test(user): cover admin two-factor reset — 2 archivos, 341 líneas
  - `docs: track admin two-factor reset feature` — este documento (pendiente de commit)
  Total: 4 commits sobre `origin/develop` @ `019740b`.
- **L16** (revisión nativa de la slice de riesgo) — Lineage `review-3a1766d999410aee` sobre el rango `d899d7f..3b97779` (`committedOnly`): **aprobada**, autoridad quemada (`gentle-ai.review-acknowledged/v1`). El mismo `deepseek-v4-pro`/high que había fallado emitió veredicto en este candidato chico: risk 23.300 entrada/20.241 razonamiento, reliability 23.311/21.622, refuter 21.962/3.374, todos `stopReason: stop`. Confirma que el fallo anterior era de tamaño de candidata, no de modelo. Dos findings **refutados** (no bloqueantes), ambos por quedar fuera del rango commiteado: `R3-missing-permission-seed` y `R3-missing-self-target-error-kind` (el catálogo y el kind viven en `d899d7f`).
- **L17** (limpieza de autoridad) — El lineage anterior `review-00ea2230222fa0d4`, creado sobre la candidata de workspace que ya no existe, se abandonó con autorización explícita del humano: `review abandon` con actor `pi` y motivo `operator_disposition`, registro `committed` (`gentle-ai.review-reclaim-record/v1`), sin resultados de lens ni findings descartados. Queda cuarentenado en `.git/gentle-ai/review-transactions/quarantine/review-00ea2230222fa0d4-2730850765`.
- **L18** (advisories de la revisión `review-7e91c440fe1bbb68`) — El humano pidió resolver los cinco findings `R2-*` de la revisión `review-7e91c440fe1bbb68`. Resolución: **R2-002/003/004/005 corregidos** en T9-T12 (paridad de catálogo con test guardián; helper `resolveRequestIp` compartido por los dos interceptores; invariantes de registro en lugar del conteo; contrato del step-up fijado en unit). **R2-001 no requirió cambio**: el `resourceId` posicional ya está clavado por el unit del interceptor (construye `args` con la mecánica real `[...params, body]`) y por el e2e, que lee la fila de auditoría persistida y compara con el id del afectado; un reordenamiento de parámetros rompe ambos. Verificación: `tsc` 0 · unit 103 suites / 1.306 tests · e2e de regresión 20 suites / 229 tests. El e2e tuvo que relanzarse porque el daemon de Docker estaba caído (se levantó con `docker desktop start`); el primer intento falló por infraestructura, no por el código.
- **L19** (advisories de la revisión `review-401b0a89c9ffff0b`) — Dos findings, ambos cerrados. `R2-field-rename-no-consumer-migration-note` partía de una premisa falsa: asumía que un cliente que manda el viejo `currentPassword` recibe un 401 que se lee como contraseña incorrecta. El `ValidationPipe` global corre con `forbidNonWhitelisted`, así que la respuesta real es **400 `UA-COM-005`** con la propiedad rechazada en `details`; quedó fijado con un caso e2e propio (14/14 en el archivo). `R2-requestip-nullish-contract-undocumented` sí era válido: el JSDoc del helper no declaraba que tolera `undefined`/`null`, y ahora lo dice.
