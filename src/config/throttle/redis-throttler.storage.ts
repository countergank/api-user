import { Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from '../redis/redis.service';

const KEY_PREFIX = 'throttle:';

/** One round trip keeps the counter and its window together: the expiry is armed only by the hit that creates the key. */
const INCREMENT_SCRIPT = `
local totalHits = redis.call('INCR', KEYS[1])
if totalHits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local pttl = redis.call('PTTL', KEYS[1])
return { totalHits, pttl }`;

/** `ttl` arrives in milliseconds and is written with PEXPIRE; the record needs whole seconds. */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redisService: RedisService) {}

  async increment(
    key: string,
    ttl: number,
  ): Promise<Awaited<ReturnType<ThrottlerStorage['increment']>>> {
    const client = this.redisService.getClient();
    const [totalHits, pttl] = (await client.eval(
      INCREMENT_SCRIPT,
      1,
      `${KEY_PREFIX}${key}`,
      ttl,
    )) as [number, number];

    // ThrottlerGuard writes timeToExpire into Retry-After and X-RateLimit-Reset,
    // which count seconds; the package's in-memory storage floors its expiry the
    // same way (ThrottlerStorageService.getExpirationTime), and D1 of the proposal
    // pins the unit here.
    return { totalHits, timeToExpire: Math.max(0, Math.floor(pttl / 1000)) };
  }
}
