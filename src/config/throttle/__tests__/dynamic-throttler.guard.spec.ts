import { Reflector } from '@nestjs/core';
import {
  Throttle,
  ThrottlerGuard,
  ThrottlerModuleOptions,
  ThrottlerStorage,
} from '@nestjs/throttler';
import { DynamicThrottlerGuard } from '../dynamic-throttler.guard';
import { ParameterService } from '../../parameters/parameter.service';

describe('DynamicThrottlerGuard', () => {
  let guard: DynamicThrottlerGuard;
  let mockParameterService: jest.Mocked<Pick<ParameterService, 'get'>>;

  const mockStorage: ThrottlerStorage = {
    increment: jest.fn().mockResolvedValue({ totalHits: 1, timeToExpire: 60 }),
  };

  const mockOptions: ThrottlerModuleOptions = {
    throttlers: [{ limit: 10, ttl: 60 }],
  };

  beforeEach(() => {
    mockParameterService = {
      get: jest.fn(),
    };
  });

  const createGuard = async () => {
    guard = new DynamicThrottlerGuard(
      mockOptions as ThrottlerModuleOptions,
      mockStorage,
      new Reflector(),
      mockParameterService as unknown as ParameterService,
    );
    await guard.onModuleInit();
  };

  it('should be defined', async () => {
    await createGuard();
    expect(guard).toBeDefined();
  });

  it('should load config from parameterService on init', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
        LOGIN_THROTTLE_LIMIT: 5,
        LOGIN_THROTTLE_TTL: 60,
        REGISTER_THROTTLE_LIMIT: 3,
        REGISTER_THROTTLE_TTL: 60,
        FORGOT_PASSWORD_THROTTLE_LIMIT: 3,
        FORGOT_PASSWORD_THROTTLE_TTL: 300,
        TWO_FACTOR_CHALLENGE_THROTTLE_LIMIT: 10,
        TWO_FACTOR_CHALLENGE_THROTTLE_TTL: 60,
        TWO_FACTOR_DISABLE_THROTTLE_LIMIT: 5,
        TWO_FACTOR_DISABLE_THROTTLE_TTL: 60,
      };
      return values[key];
    });

    await createGuard();

    // Should have called parameterService for each throttle param
    expect(mockParameterService.get).toHaveBeenCalledWith('THROTTLE_LIMIT');
    expect(mockParameterService.get).toHaveBeenCalledWith('THROTTLE_TTL');
    expect(mockParameterService.get).toHaveBeenCalledWith('LOGIN_THROTTLE_LIMIT');
    expect(mockParameterService.get).toHaveBeenCalledWith('LOGIN_THROTTLE_TTL');
    expect(mockParameterService.get).toHaveBeenCalledWith('REGISTER_THROTTLE_LIMIT');
    expect(mockParameterService.get).toHaveBeenCalledWith('REGISTER_THROTTLE_TTL');
    expect(mockParameterService.get).toHaveBeenCalledWith('FORGOT_PASSWORD_THROTTLE_LIMIT');
    expect(mockParameterService.get).toHaveBeenCalledWith('FORGOT_PASSWORD_THROTTLE_TTL');
    expect(mockParameterService.get).toHaveBeenCalledWith('TWO_FACTOR_CHALLENGE_THROTTLE_LIMIT');
    expect(mockParameterService.get).toHaveBeenCalledWith('TWO_FACTOR_CHALLENGE_THROTTLE_TTL');
    expect(mockParameterService.get).toHaveBeenCalledWith('TWO_FACTOR_DISABLE_THROTTLE_LIMIT');
    expect(mockParameterService.get).toHaveBeenCalledWith('TWO_FACTOR_DISABLE_THROTTLE_TTL');
  });

  it('matches the route budget case-insensitively, so /auth/2fa/DISABLE cannot dodge it (#570 review R1)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
        TWO_FACTOR_DISABLE_THROTTLE_LIMIT: 5,
        TWO_FACTOR_DISABLE_THROTTLE_TTL: 60,
      };
      return values[key];
    });

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/auth/2fa/DISABLE', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    };

    await handler(context, 20, 30, { name: 'default', limit: 10, ttl: 60 });

    const [, calledLimit, calledTtl] = superSpy.mock.calls[0];
    expect(calledLimit).toBe(5);
    expect(calledTtl).toBe(60);
    superSpy.mockRestore();
  });

  it('keeps the disable budget when the query string echoes another route (#570 review R1)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
        TWO_FACTOR_DISABLE_THROTTLE_LIMIT: 5,
        TWO_FACTOR_DISABLE_THROTTLE_TTL: 60,
      };
      return values[key];
    });

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/auth/2fa/disable?next=/auth/2fa/challenge', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    };

    await handler(context, 20, 30, { name: 'default', limit: 10, ttl: 60 });

    const [, calledLimit, calledTtl] = superSpy.mock.calls[0];
    expect(calledLimit).toBe(5);
    expect(calledTtl).toBe(60);
    superSpy.mockRestore();
  });

  it('keeps the disable budget for the trailing-slash spelling of the route (#570 review R3)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
        TWO_FACTOR_DISABLE_THROTTLE_LIMIT: 5,
        TWO_FACTOR_DISABLE_THROTTLE_TTL: 60,
      };
      return values[key];
    });

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/auth/2fa/disable/', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    };

    await handler(context, 20, 30, { name: 'default', limit: 10, ttl: 60 });

    const [, calledLimit, calledTtl] = superSpy.mock.calls[0];
    expect(calledLimit).toBe(5);
    expect(calledTtl).toBe(60);
    superSpy.mockRestore();
  });

  it('should give /auth/2fa/disable its own budget instead of the generic one (#570 review R3)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
        TWO_FACTOR_DISABLE_THROTTLE_LIMIT: 5,
        TWO_FACTOR_DISABLE_THROTTLE_TTL: 60,
      };
      return values[key];
    });

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/auth/2fa/disable', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    };

    await handler(context, 20, 30, { name: 'default', limit: 10, ttl: 60 });

    expect(superSpy).toHaveBeenCalledTimes(1);
    const [calledContext, calledLimit, calledTtl] = superSpy.mock.calls[0];
    expect(calledContext).toBe(context);
    expect(calledLimit).toBe(5);
    expect(calledTtl).toBe(60);
    superSpy.mockRestore();
  });

  it('should give /auth/2fa/email-code the second-factor budget instead of the generic one (#569 S4)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
        TWO_FACTOR_CHALLENGE_THROTTLE_LIMIT: 10,
        TWO_FACTOR_CHALLENGE_THROTTLE_TTL: 60,
      };
      return values[key];
    });

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/auth/2fa/email-code', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    };

    await handler(context, 20, 30, { name: 'default', limit: 10, ttl: 60 });

    expect(superSpy).toHaveBeenCalledTimes(1);
    const [, calledLimit, calledTtl] = superSpy.mock.calls[0];
    expect(calledLimit).toBe(10);
    expect(calledTtl).toBe(60);
    superSpy.mockRestore();
  });

  it('keeps the explicit @Throttle metadata of a decorated handler instead of the generic budget (#586)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) => {
      const values: Record<string, number> = {
        THROTTLE_LIMIT: 20,
        THROTTLE_TTL: 30,
      };
      return values[key];
    });

    class DecoratedController {
      @Throttle({ default: { limit: 30, ttl: 60_000 } })
      list(): void {}
    }

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/admin/parameters', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => DecoratedController.prototype.list,
      getClass: () => DecoratedController,
    };

    await handler(context, 30, 60_000, { name: 'default', limit: 30, ttl: 60_000 });

    const [, calledLimit, calledTtl] = superSpy.mock.calls[0];
    expect(calledLimit).toBe(30);
    expect(calledTtl).toBe(60_000);
    superSpy.mockRestore();
  });

  it('keeps an explicit @Throttle even on a classified /auth route (#586)', async () => {
    mockParameterService.get.mockImplementation(async (key: string) =>
      key === 'LOGIN_THROTTLE_LIMIT' ? 5 : key === 'LOGIN_THROTTLE_TTL' ? 60 : undefined,
    );

    class DecoratedController {
      @Throttle({ default: { limit: 9, ttl: 90_000 } })
      login(): void {}
    }

    type Handler = (context: unknown, limit: number, ttl: number, throttler: unknown) => Promise<boolean>;
    const baseProto = Object.getPrototypeOf(DynamicThrottlerGuard.prototype) as unknown as { handleRequest: Handler };
    const superSpy = jest.spyOn(baseProto, 'handleRequest').mockResolvedValue(true);

    await createGuard();
    const handler = (guard as unknown as { handleRequest: Handler }).handleRequest.bind(guard);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/auth/login', ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
      getHandler: () => DecoratedController.prototype.login,
      getClass: () => DecoratedController,
    };

    await handler(context, 9, 90_000, { name: 'default', limit: 9, ttl: 90_000 });

    expect(superSpy.mock.calls[0][1]).toBe(9);
    expect(superSpy.mock.calls[0][2]).toBe(90_000);
    superSpy.mockRestore();
  });
});
