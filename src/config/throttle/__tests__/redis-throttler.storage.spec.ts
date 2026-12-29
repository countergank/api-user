import { ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerGuard, ThrottlerModuleOptions, ThrottlerStorageService } from '@nestjs/throttler';
import { RedisService } from '../../redis/redis.service';
import { RedisThrottlerStorage } from '../redis-throttler.storage';

class ThrottledController {
  handler(): void {}
}

interface EvalCall {
  script: string;
  numKeys: number;
  key: string;
  ttl: number;
}

/** In-memory ioredis double for INCR + first-hit PEXPIRE + PTTL: the counters and windows Redis keeps. */
class FakeRedis {
  readonly counters = new Map<string, { totalHits: number; expiresAt: number | null }>();
  readonly evals: EvalCall[] = [];

  eval(script: string, numKeys: number, key: string, ttl: number): [number, number] {
    this.evals.push({ script, numKeys, key, ttl });
    const current = this.counters.get(key);
    const totalHits = (current?.totalHits ?? 0) + 1;
    const expiresAt = totalHits === 1 ? Date.now() + ttl : current?.expiresAt ?? null;
    this.counters.set(key, { totalHits, expiresAt });
    const pttl = expiresAt === null ? -1 : Math.max(0, expiresAt - Date.now());
    return [totalHits, pttl];
  }
}

describe('RedisThrottlerStorage', () => {
  let redis: FakeRedis;
  let redisService: jest.Mocked<Pick<RedisService, 'getClient'>>;
  let storage: RedisThrottlerStorage;

  beforeEach(() => {
    redis = new FakeRedis();
    redisService = {
      getClient: jest.fn().mockReturnValue(redis),
    };
    storage = new RedisThrottlerStorage(redisService as unknown as RedisService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('starts a brand new key at 1 under the throttle: prefix', async () => {
    const record = await storage.increment('abc123', 60_000);

    expect(record.totalHits).toBe(1);
    expect(redis.evals[0].key).toBe('throttle:abc123');
    expect(redis.counters.has('throttle:abc123')).toBe(true);
    expect(redis.counters.has('abc123')).toBe(false);
  });

  it('counts later hits of the same window and keeps the window it already had', async () => {
    await storage.increment('abc123', 60_000);
    const armedAt = redis.counters.get('throttle:abc123')?.expiresAt;
    const second = await storage.increment('abc123', 60_000);
    const third = await storage.increment('abc123', 60_000);

    expect(second.totalHits).toBe(2);
    expect(third.totalHits).toBe(3);
    expect(armedAt).not.toBeNull();
    expect(redis.counters.get('throttle:abc123')?.expiresAt).toBe(armedAt);
  });

  it('reaches the client through RedisService and issues a single eval per increment', async () => {
    await storage.increment('abc123', 60_000);
    await storage.increment('abc123', 60_000);

    expect(redisService.getClient).toHaveBeenCalled();
    expect(redis.evals).toHaveLength(2);
    expect(redis.evals.every((call) => call.numKeys === 1)).toBe(true);
  });

  it('sends INCR and a conditional PEXPIRE in the same script, with the ttl in milliseconds', async () => {
    await storage.increment('abc123', 60_000);

    const { script, ttl } = redis.evals[0];
    expect(ttl).toBe(60_000);
    expect(script).toMatch(/redis\.call\(\s*'INCR',\s*KEYS\[1\]\s*\)/);
    expect(script).toMatch(/if\s+totalHits\s*==\s*1\s+then\s+redis\.call\(\s*'PEXPIRE',\s*KEYS\[1\],\s*ARGV\[1\]\s*\)/);
    expect(script).toMatch(/redis\.call\(\s*'PTTL',\s*KEYS\[1\]\s*\)/);
  });

  it('reports timeToExpire as whole seconds derived from the remaining PTTL', async () => {
    const record = await storage.increment('abc123', 59_400);

    expect(record.timeToExpire).toBeGreaterThanOrEqual(59);
    expect(record.timeToExpire).toBeLessThanOrEqual(60);
    expect(Number.isInteger(record.timeToExpire)).toBe(true);
  });

  it('clamps a missing or perpetual expiry to zero seconds', async () => {
    const record = await storage.increment('abc123', 60_000);
    redis.counters.set('throttle:abc123', { totalHits: 1, expiresAt: null });
    const withoutExpiry = await storage.increment('abc123', 60_000);

    expect(record.totalHits).toBe(1);
    expect(withoutExpiry.timeToExpire).toBe(0);
  });

  it('falls back to the in-memory counter and warns when Redis rejects the increment', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(redis, 'eval').mockImplementation(() => {
      throw new Error('ECONNREFUSED 127.0.0.1:6379');
    });

    const first = await storage.increment('abc123', 60_000);
    const second = await storage.increment('abc123', 60_000);

    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain('throttle:abc123');
  });

  it('warns once per window and reports the suppressed failures on the next warning', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    jest.spyOn(redis, 'eval').mockImplementation(() => {
      throw new Error('ECONNREFUSED 127.0.0.1:6379');
    });

    await storage.increment('abc123', 60_000);
    await storage.increment('abc123', 60_000);
    await storage.increment('abc123', 60_000);

    expect(warnSpy).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(1_000_000 + 60_000);
    await storage.increment('abc123', 60_000);

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(String(warnSpy.mock.calls[1][0])).toContain('2 similar failures suppressed');
    expect(String(warnSpy.mock.calls[1][0])).toContain('throttle:abc123');
  });

  it('drops the suppressed count once Redis recovers', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const failing = () =>
      jest.spyOn(redis, 'eval').mockImplementation(() => {
        throw new Error('ECONNREFUSED 127.0.0.1:6379');
      });

    const firstOutage = failing();
    await storage.increment('abc123', 60_000);
    await storage.increment('abc123', 60_000);

    firstOutage.mockRestore();
    await storage.increment('abc123', 60_000);

    nowSpy.mockReturnValue(1_000_000 + 60_000);
    const secondOutage = failing();
    await storage.increment('abc123', 60_000);
    secondOutage.mockRestore();

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(String(warnSpy.mock.calls[1][0])).not.toContain('similar failures suppressed');
  });

  it('falls back to the in-memory counter when no Redis client is available yet', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    redisService.getClient.mockReturnValue(undefined as never);

    const record = await storage.increment('abc123', 60_000);

    expect(record.totalHits).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('clears the in-memory fallback timers on shutdown', () => {
    const fallback = (storage as unknown as { fallback: ThrottlerStorageService }).fallback;
    const shutdownSpy = jest.spyOn(fallback, 'onApplicationShutdown');

    storage.onApplicationShutdown();

    expect(shutdownSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps enforcing the limit through the real ThrottlerGuard while Redis is down', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(redis, 'eval').mockImplementation(() => {
      throw new Error('ECONNREFUSED 127.0.0.1:6379');
    });
    const options = {
      throttlers: [{ name: 'default', limit: 1, ttl: 60_000 }],
    } as ThrottlerModuleOptions;
    const guard = new ThrottlerGuard(options, storage, new Reflector());
    await guard.onModuleInit();

    const res = { header: jest.fn() };
    const context = {
      getClass: () => ThrottledController,
      getHandler: () => ThrottledController.prototype.handler,
      switchToHttp: () => ({
        getRequest: () => ({ ip: '127.0.0.1', headers: {} }),
        getResponse: () => res,
      }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(res.header).toHaveBeenCalledWith('X-RateLimit-Limit', 1);
    expect(res.header).toHaveBeenCalledWith('X-RateLimit-Remaining', 0);
    await expect(guard.canActivate(context)).rejects.toThrow(ThrottlerException);
  });

  it('reports timeToExpire in the same unit as the package reference storage', async () => {
    const reference = new ThrottlerStorageService();
    const referenceRecord = await reference.increment('reference-key', 60_000);
    const record = await storage.increment('abc123', 60_000);

    expect(referenceRecord.timeToExpire).toBeLessThanOrEqual(60);
    expect(Math.abs(record.timeToExpire - referenceRecord.timeToExpire)).toBeLessThanOrEqual(1);
    reference.onApplicationShutdown();
  });
});
