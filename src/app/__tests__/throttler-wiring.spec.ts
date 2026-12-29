import { DynamicModule, FactoryProvider, Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerModule, ThrottlerModuleOptions, getOptionsToken, getStorageToken } from '@nestjs/throttler';
import { RedisModule } from '../../config/redis/redis.module';
import { RedisService } from '../../config/redis/redis.service';
import { RedisThrottlerStorage } from '../../config/throttle/redis-throttler.storage';
import { AppModule } from '../app.module';

type ModuleEntry = DynamicModule | (new (...args: never[]) => unknown);

@Global()
@Module({
  providers: [{ provide: ConfigService, useValue: { get: () => undefined } }],
  exports: [ConfigService],
})
class ConfigServiceStubModule {}

const importsOfAppModule = (): ModuleEntry[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as ModuleEntry[]) ?? [];

const isThrottlerEntry = (entry: ModuleEntry): entry is DynamicModule =>
  typeof entry === 'object' && entry !== null && entry.module === ThrottlerModule;

const throttlerEntry = (): DynamicModule => {
  const entry = importsOfAppModule().find(isThrottlerEntry);

  if (!entry) {
    throw new Error('AppModule does not import ThrottlerModule');
  }

  return entry;
};

const optionsProvider = (): FactoryProvider => {
  const provider = (throttlerEntry().providers ?? []).find(
    (candidate) => 'provide' in candidate && candidate.provide === getOptionsToken(),
  ) as FactoryProvider | undefined;

  if (!provider) {
    throw new Error('ThrottlerModule has no options provider');
  }

  return provider;
};

describe('AppModule throttler wiring', () => {
  const fakeClient = { eval: jest.fn().mockResolvedValue([1, 60_000]) };
  const redisService = {
    getClient: jest.fn().mockReturnValue(fakeClient),
  } as unknown as RedisService;

  beforeEach(() => {
    fakeClient.eval.mockClear();
  });

  it('resolves the throttler options through a factory that injects RedisService', () => {
    const provider = optionsProvider();

    expect(provider.useFactory).toBeInstanceOf(Function);
    expect(provider.inject).toContain(RedisService);
  });

  it('keeps the module-level defaults in milliseconds (ttl 60_000, limit 10)', async () => {
    const options = (await optionsProvider().useFactory?.(redisService)) as ThrottlerModuleOptions;

    expect(Array.isArray(options)).toBe(false);
    expect((options as Exclude<ThrottlerModuleOptions, unknown[]>).throttlers).toEqual([
      { ttl: 60_000, limit: 10 },
    ]);
  });

  it('registers the Redis storage, counting against the injected RedisService', async () => {
    const options = (await optionsProvider().useFactory?.(redisService)) as Exclude<ThrottlerModuleOptions, unknown[]>;

    expect(options.storage).toBeInstanceOf(RedisThrottlerStorage);

    const record = await options.storage?.increment('abc123', 60_000);

    expect(redisService.getClient).toHaveBeenCalled();
    expect(fakeClient.eval).toHaveBeenCalledTimes(1);
    expect(record).toEqual({ totalHits: 1, timeToExpire: 60 });
  });

  it('resolves the throttler storage through the real module graph', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigServiceStubModule, RedisModule, throttlerEntry()],
    }).compile();

    expect(moduleRef.get(RedisService)).toBeInstanceOf(RedisService);
    expect(moduleRef.get(getStorageToken())).toBeInstanceOf(RedisThrottlerStorage);

    await moduleRef.close();
  });

  it('imports RedisModule before the throttler module', () => {
    const entries = importsOfAppModule();

    const redisIndex = entries.indexOf(RedisModule);
    const throttlerIndex = entries.findIndex(isThrottlerEntry);

    expect(redisIndex).toBeGreaterThanOrEqual(0);
    expect(throttlerIndex).toBeGreaterThanOrEqual(0);
    expect(redisIndex).toBeLessThan(throttlerIndex);
  });
});
