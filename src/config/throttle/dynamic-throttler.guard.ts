import { Injectable, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ThrottlerGuard,
  ThrottlerModuleOptions,
  ThrottlerStorage,
  ThrottlerOptions,
  ThrottlerGetTrackerFunction,
  ThrottlerGenerateKeyFunction,
  InjectThrottlerOptions,
  InjectThrottlerStorage,
} from '@nestjs/throttler';
import { THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants';
import { ParameterService } from '../parameters/parameter.service';

interface RouteThrottleConfig {
  limit: number;
  ttl: number;
}

@Injectable()
export class DynamicThrottlerGuard extends ThrottlerGuard {
  private readonly configMap = new Map<string, RouteThrottleConfig>();

  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly parameterService: ParameterService,
  ) {
    super(options, storageService, reflector);
  }

  async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    await this.loadConfig();
  }

  private async loadConfig(): Promise<void> {
    const globalLimit = Number(await this.parameterService.get('THROTTLE_LIMIT'));
    const globalTtl = Number(await this.parameterService.get('THROTTLE_TTL'));

    this.configMap.set('global', { limit: globalLimit, ttl: globalTtl });
    this.configMap.set('login', {
      limit: Number(await this.parameterService.get('LOGIN_THROTTLE_LIMIT')),
      ttl: Number(await this.parameterService.get('LOGIN_THROTTLE_TTL')),
    });
    this.configMap.set('register', {
      limit: Number(await this.parameterService.get('REGISTER_THROTTLE_LIMIT')),
      ttl: Number(await this.parameterService.get('REGISTER_THROTTLE_TTL')),
    });
    this.configMap.set('forgot-password', {
      limit: Number(await this.parameterService.get('FORGOT_PASSWORD_THROTTLE_LIMIT')),
      ttl: Number(await this.parameterService.get('FORGOT_PASSWORD_THROTTLE_TTL')),
    });
    this.configMap.set('two-factor-challenge', {
      limit: Number(await this.parameterService.get('TWO_FACTOR_CHALLENGE_THROTTLE_LIMIT')),
      ttl: Number(await this.parameterService.get('TWO_FACTOR_CHALLENGE_THROTTLE_TTL')),
    });
    this.configMap.set('two-factor-disable', {
      limit: Number(await this.parameterService.get('TWO_FACTOR_DISABLE_THROTTLE_LIMIT')),
      ttl: Number(await this.parameterService.get('TWO_FACTOR_DISABLE_THROTTLE_TTL')),
    });
  }

  async handleRequest(
    context: ExecutionContext,
    limit: number,
    ttl: number,
    throttler: ThrottlerOptions,
    getTracker: ThrottlerGetTrackerFunction,
    generateKey: ThrottlerGenerateKeyFunction,
  ): Promise<boolean> {
    // An explicit @Throttle on the handler or controller is the route's own
    // budget: the parameter map only fills the routes that declare none (#586).
    const handler = context.getHandler();
    const explicitTtl =
      handler !== undefined
        ? this.reflector.getAllAndOverride<number>(THROTTLER_TTL + throttler.name, [handler, context.getClass()])
        : undefined;
    if (explicitTtl !== undefined) {
      return super.handleRequest(context, limit, ttl, throttler, getTracker, generateKey);
    }

    const { req } = this.getRequestResponse(context);
    // Only the pathname is classified, and only after dropping the query string
    // and any trailing slash: Nest treats `/auth/2fa/disable/` as the same
    // route, so an un-normalized spelling must not pick the generic budget
    // (#570 review R1/R3). Lowercase keeps it aligned with Nest's
    // case-insensitive routing.
    const pathname: string =
      ((req?.url as string) || '').split('?')[0].toLowerCase().replace(/\/+$/, '') || '/';

    let routeKey = 'global';
    if (pathname === '/auth/2fa/disable') {
      // The disable route verifies a 6-digit code too, so it needs its own
      // budget instead of the generic one (#570 review R3).
      routeKey = 'two-factor-disable';
    } else if (pathname === '/auth/2fa/challenge') {
      routeKey = 'two-factor-challenge';
    } else if (pathname === '/auth/2fa/email-code') {
      // #569 S4: the emailed fallback code is the same second-factor step-up as
      // the challenge, so it shares that budget instead of the generic one. The
      // 60 s resend throttle is enforced by the code family itself.
      routeKey = 'two-factor-challenge';
    } else if (pathname.startsWith('/auth/login')) {
      routeKey = 'login';
    } else if (pathname.startsWith('/auth/register')) {
      routeKey = 'register';
    } else if (pathname.startsWith('/auth/forgot-password')) {
      routeKey = 'forgot-password';
    }

    const config = this.configMap.get(routeKey);
    return super.handleRequest(
      context,
      config?.limit ?? limit,
      config?.ttl ?? ttl,
      throttler,
      getTracker,
      generateKey,
    );
  }
}
