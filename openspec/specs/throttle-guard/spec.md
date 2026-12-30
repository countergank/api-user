# Spec: Dynamic Throttler Guard — Rate limits from ParameterService

## Problem
`auth.controller.ts` usa decoradores `@Throttle()` con valores hardcodeados de `process.env`. Estos decoradores se evalúan en tiempo de definición de clase y no pueden usar `ParameterService.get()` async.

## Solution: DynamicThrottlerGuard

### Architecture
1. **`DynamicThrottlerGuard`** extiende `ThrottlerGuard` de `@nestjs/throttler`
2. Mantiene un **Map sync en memoria** `Map<string, number>` con los límites por endpoint
3. El Map se **pre-puebla** al iniciar el módulo con valores de `ParameterService`
4. El guard sobreescribe `getTracker()` o `getLimitAndTtl()` para devolver los valores del Map
5. Se registra como global guard en el módulo de throttler
6. Delega el conteo en el `ThrottlerStorage` que le inyecta `@InjectThrottlerStorage()`: el guard no conoce Redis ni ningún otro backend

### Sync Cache

El Map guarda límites y TTLs (`Map<string, ThrottleConfig>`), nunca contadores: el conteo de hits pertenece al storage.
```typescript
interface ThrottleConfig {
  limit: number;
  ttl: number;
}

class DynamicThrottlerGuard extends ThrottlerGuard {
  private configMap = new Map<string, ThrottleConfig>();

  async onModuleInit() {
    // Load from ParameterService
    this.configMap.set('global', {
      limit: await this.parameterService.get('THROTTLE_LIMIT'),
      ttl: await this.parameterService.get('THROTTLE_TTL'),
    });
    // ... per-endpoint configs
  }

  protected async getLimitAndTtl(context, ...): Promise<[number, number]> {
    // Read from configMap, fallback to defaults
  }
}
```

### Endpoint Mapping
| Route | Config Key | Limit Env | TTL Env |
|-------|-----------|-----------|---------|
| Default (global) | `global` | `THROTTLE_LIMIT` | `THROTTLE_TTL` |
| POST /auth/login | `login` | `LOGIN_THROTTLE_LIMIT` | `LOGIN_THROTTLE_TTL` |
| POST /auth/register | `register` | `REGISTER_THROTTLE_LIMIT` | `REGISTER_THROTTLE_TTL` |
| POST /auth/forgot-password | `forgot-password` | `FORGOT_PASSWORD_THROTTLE_LIMIT` | `FORGOT_PASSWORD_THROTTLE_TTL` |

### Module Changes
- `ThrottlerModule.forRootAsync()` reemplaza a `forRoot()` y deja de leer `process.env` directamente: importa `RedisModule` e inyecta `RedisService`
- `DynamicThrottlerGuard` obtiene los límites de `ParameterService` y el storage por `@InjectThrottlerStorage()`
- Se mantiene `@nestjs/throttler` como dependencia

### Storage contract (distributed)
- El guard no elige el storage: usa el que registre `ThrottlerModule`. En producción es `RedisThrottlerStorage` (`src/config/throttle/redis-throttler.storage.ts`)
- Las claves viven en Redis con el prefijo `throttle:`. Cada hit resuelve incremento y ventana en un único round trip: un script Lua hace `INCR`, arma el `PEXPIRE` sólo cuando el contador arranca en 1, y devuelve el `PTTL`
- El `ttl` llega en milisegundos y se escribe con `PEXPIRE`; el `timeToExpire` que devuelve el storage son segundos enteros (`floor(pttl / 1000)`), y es el valor que termina en `Retry-After` y `X-RateLimit-Reset`
- Falla de Redis: no es fail-open. El storage loguea un `warn` con la clave y la cantidad de fallas suprimidas —como máximo uno cada 60 segundos— y sigue contando en la memoria del proceso con un `ThrottlerStorageService` interno, así los límites se aplican por instancia en lugar de admitir todo. Cuando Redis se recupera, el contador de fallas suprimidas se limpia
- `onApplicationShutdown()` cierra el storage de respaldo

### Precedencia de límites
- Un `@Throttle()` explícito en handler o controller — las rutas admin de parámetros y caché — gana sobre el Map de parámetros: el guard sólo aplica el presupuesto del Map cuando la ruta no declara el propio

### Removing Static Decorators
- Sacar `@Throttle()` de los métodos del controller (el guard decide los límites)
- El guard detecta la ruta y aplica el límite correspondiente

### Files to modify
- `src/config/throttle/dynamic-throttler.guard.ts` — NEW
- `src/config/throttle/redis-throttler.storage.ts` — NEW (storage distribuido con fallback en memoria)
- `src/config/throttle/` — NEW directory
- `src/config/throttle/__tests__/dynamic-throttler.guard.spec.ts` — NEW
- `src/auth/auth.controller.ts` — remove @Throttle decorators
- `src/auth/auth.controller.spec.ts` — update mocks
- `src/app/app.module.ts` — registrar `ThrottlerModule.forRootAsync()` con `RedisThrottlerStorage`
