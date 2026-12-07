import { createHash } from 'node:crypto';
import { authenticator } from 'otplib';
import { DomainError } from '../../common/errors/domain.error';
import { User } from '../../user/entities/user.entity';
import { UserService } from '../../user/service/user.service';
import { RedisService } from '../../config/redis';
import { deriveRecoveryCodeHmacKey, hashRecoveryCode, RECOVERY_CODE_LENGTH } from './recovery-code';
import { encryptTotpSecret } from './totp-cipher';
import {
  TWO_FACTOR_CHALLENGE_ATTEMPTS,
  TWO_FACTOR_CHALLENGE_TTL_SECONDS,
  TwoFactorChallengeService,
} from './totp-challenge';

const ENCRYPTION_PASSWORD = 'unit-test-encryption-password';
const HMAC_KEY = deriveRecoveryCodeHmacKey(ENCRYPTION_PASSWORD);

async function expectDomainError(promise: Promise<unknown>, kind: string): Promise<void> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DomainError);
  expect((thrown as DomainError).kind.kind).toBe(kind);
}

const challengeKeyOf = (token: string): string =>
  `2fa:challenge:${createHash('sha256').update(token).digest('hex')}`;

/** In-memory ioredis double; eval replays the real scripts' atomic semantics over the shared hashes. */
class FakeRedis {
  readonly hashes = new Map<string, Map<string, string>>();
  readonly expireCalls: Array<{ key: string; seconds: number }> = [];

  hset(key: string, ...pairs: Array<string | number>): number {
    const hash = this.hashes.get(key) ?? new Map<string, string>();
    this.hashes.set(key, hash);
    for (let i = 0; i < pairs.length; i += 2) hash.set(String(pairs[i]), String(pairs[i + 1]));
    return 1;
  }

  expire(key: string, seconds: number): number {
    if (!this.hashes.has(key)) return 0;
    this.expireCalls.push({ key, seconds });
    return 1;
  }

  del(...keys: string[]): number {
    return keys.filter((key) => this.hashes.delete(key)).length;
  }

  eval(script: string, _numKeys: number, key: string): unknown {
    if (script.includes('challenge:claim')) {
      const userId = this.hashes.get(key)?.get('userId') ?? null;
      return this.del(key) === 1 ? userId : null;
    }
    const hash = this.hashes.get(key);
    if (!hash) return null;
    const remaining = Number(hash.get('attempts')) - 1;
    hash.set('attempts', String(remaining));
    if (remaining < 0) {
      this.del(key);
      return -1;
    }
    return [hash.get('userId'), remaining];
  }
}

describe('TwoFactorChallengeService', () => {
  let service: TwoFactorChallengeService;
  let userService: {
    findById: jest.Mock;
    consumeRecoveryCode: jest.Mock;
    restoreRecoveryCode: jest.Mock;
    clearTwoFactorEmailCode: jest.Mock;
    incrementTwoFactorEmailCodeAttempts: jest.Mock;
    consumeTwoFactorEmailCode: jest.Mock;
  };
  let redis: FakeRedis;

  const baseUser = {
    id: 'user-1',
    email: 'user@example.com',
    twoFactorEnabled: true,
  } as unknown as User;

  const totp = authenticator.clone({ window: 1 });

  /** A code that cannot verify against the secret in any tolerated step. */
  function wrongCodeFor(secret: string): string {
    const valid = authenticator.generate(secret);
    for (let delta = 1; delta <= 10; delta++) {
      const candidate = `${(Number(valid[0]) + delta) % 10}${valid.slice(1)}`;
      if (!totp.verify({ token: candidate, secret })) {
        return candidate;
      }
    }
    throw new Error('no wrong code could be derived');
  }

  beforeEach(() => {
    userService = {
      findById: jest.fn(),
      consumeRecoveryCode: jest.fn(),
      restoreRecoveryCode: jest.fn(),
      clearTwoFactorEmailCode: jest.fn(),
      incrementTwoFactorEmailCodeAttempts: jest.fn(),
      consumeTwoFactorEmailCode: jest.fn(),
    };
    redis = new FakeRedis();
    service = new TwoFactorChallengeService(
      userService as unknown as UserService,
      { getOrThrow: jest.fn().mockReturnValue(ENCRYPTION_PASSWORD) } as never,
      { getClient: () => redis } as unknown as RedisService,
    );
  });

  /** Starts a challenge whose owner reads back with a decryptable secret. */
  async function startedChallenge(attempts = TWO_FACTOR_CHALLENGE_ATTEMPTS): Promise<{ token: string; secret: string }> {
    const secret = authenticator.generateSecret();
    const token = await service.startChallenge('user-1');
    redis.hset(challengeKeyOf(token), 'attempts', attempts);
    userService.findById.mockResolvedValue({
      ...baseUser,
      twoFactorSecret: encryptTotpSecret(secret, ENCRYPTION_PASSWORD),
    });
    return { token, secret };
  }

  /** Wires the owner with one live recovery code, mirroring the real $pull. */
  function withRecoveryCode(...codes: string[]): void {
    const hashes = codes.map((code) => hashRecoveryCode(code, 'user-1', HMAC_KEY));
    userService.findById.mockImplementation(async () => ({
      ...baseUser,
      twoFactorSecret: encryptTotpSecret(authenticator.generateSecret(), ENCRYPTION_PASSWORD),
      recoveryCodeHashes: [...hashes],
    }));
    userService.consumeRecoveryCode.mockImplementation(async (_id: string, hash: string) => {
      const index = hashes.indexOf(hash);
      if (index === -1) {
        return false;
      }
      hashes.splice(index, 1);
      return true;
    });
  }

  describe('startChallenge', () => {
    it('stores only the sha256 of a CSPRNG token, with the attempt budget and the 5-minute TTL', async () => {
      const token = await service.startChallenge('user-1');

      expect(token).toHaveLength(43); // 32 random bytes, base64url
      const key = challengeKeyOf(token);
      expect(key).not.toContain(token);
      expect(redis.hashes.get(key)?.get('userId')).toBe('user-1');
      expect(redis.hashes.get(key)?.get('attempts')).toBe(String(TWO_FACTOR_CHALLENGE_ATTEMPTS));
      expect(redis.expireCalls).toEqual([{ key, seconds: TWO_FACTOR_CHALLENGE_TTL_SECONDS }]);
    });

    it('returns a different token on every challenge', async () => {
      const first = await service.startChallenge('user-1');
      const second = await service.startChallenge('user-1');

      expect(first).not.toBe(second);
    });
  });

  describe('verifyChallenge', () => {
    it('resolves the userId and deletes the entry on a valid code', async () => {
      const { token, secret } = await startedChallenge();

      const userId = await service.verifyChallenge(token, authenticator.generate(secret));

      expect(userId).toBe('user-1');
      expect(redis.hashes.has(challengeKeyOf(token))).toBe(false);
    });

    it('rejects an unknown or expired token without loading the user', async () => {
      await expectDomainError(service.verifyChallenge('unknown-token', '123456'), 'INVALID_TWO_FACTOR_CHALLENGE');

      expect(userService.findById).not.toHaveBeenCalled();
    });

    it('burns one budget unit per attempt — concurrent or not — and never refreshes the TTL', async () => {
      const { token, secret } = await startedChallenge();

      await expectDomainError(service.verifyChallenge(token, wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE');
      const key = challengeKeyOf(token);
      expect(redis.hashes.get(key)?.get('attempts')).toBe(String(TWO_FACTOR_CHALLENGE_ATTEMPTS - 1));
      await Promise.all([
        expectDomainError(service.verifyChallenge(token, wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE'),
        expectDomainError(service.verifyChallenge(token, wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE'),
      ]);
      expect(redis.hashes.get(key)?.get('attempts')).toBe(String(TWO_FACTOR_CHALLENGE_ATTEMPTS - 3));
      expect(redis.expireCalls).toHaveLength(1); // HINCRBY mutates in place; the TTL is never refreshed
    });

    it('deletes the entry when the budget is exhausted, so the challenge dies', async () => {
      const { token, secret } = await startedChallenge(1);

      await expectDomainError(service.verifyChallenge(token, wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE');
      await expectDomainError(service.verifyChallenge(token, wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CHALLENGE');

      expect(redis.hashes.has(challengeKeyOf(token))).toBe(false);
    });

    it('clears only the code it evaluated, so a code minted meanwhile survives (review R4-email-code-clear-race)', async () => {
      const secret = authenticator.generateSecret();
      const expiredHash = 'hash-of-the-expired-code';
      const token = await service.startChallenge('user-1');
      redis.hset(challengeKeyOf(token), 'attempts', TWO_FACTOR_CHALLENGE_ATTEMPTS);
      userService.findById.mockResolvedValue({
        ...baseUser,
        twoFactorSecret: encryptTotpSecret(secret, ENCRYPTION_PASSWORD),
        twoFactorEmailCodeHash: expiredHash,
        twoFactorEmailCodeExpires: new Date(Date.now() - 1_000),
        twoFactorEmailCodeAttempts: 0,
      });

      await expectDomainError(service.verifyChallenge(token, wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE');

      // The clear is matched on the hash this submission evaluated: an
      // unconditional unset would delete a code a concurrent send just minted.
      expect(userService.clearTwoFactorEmailCode).toHaveBeenCalledTimes(1);
      expect(userService.clearTwoFactorEmailCode).toHaveBeenCalledWith('user-1', expiredHash);
    });

    it('lets only one of two concurrent valid submissions claim the challenge', async () => {
      const { token, secret } = await startedChallenge();
      const code = authenticator.generate(secret);
      const settled = await Promise.allSettled([
        service.verifyChallenge(token, code),
        service.verifyChallenge(token, code),
      ]);
      const winner = settled.find((result) => result.status === 'fulfilled') as PromiseFulfilledResult<string>;
      const loser = settled.find((result) => result.status === 'rejected') as PromiseRejectedResult;
      expect(winner.value).toBe('user-1');
      expect(loser.reason.kind.kind).toBe('INVALID_TWO_FACTOR_CHALLENGE');
    });

    it('kills the challenge when the factor was disabled while it was pending', async () => {
      const token = await service.startChallenge('user-1');
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorEnabled: false });

      await expectDomainError(service.verifyChallenge(token, '123456'), 'INVALID_TWO_FACTOR_CHALLENGE');

      expect(redis.hashes.has(challengeKeyOf(token))).toBe(false);
    });

    it('kills the challenge when the user no longer exists', async () => {
      const token = await service.startChallenge('user-1');
      userService.findById.mockResolvedValue(null);

      await expectDomainError(service.verifyChallenge(token, '123456'), 'INVALID_TWO_FACTOR_CHALLENGE');

      expect(redis.hashes.has(challengeKeyOf(token))).toBe(false);
    });

    it('maps an undecryptable stored secret to TWO_FACTOR_NOT_ENROLLED instead of a 500', async () => {
      const token = await service.startChallenge('user-1');
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorSecret: 'v1:garbage' });

      await expectDomainError(service.verifyChallenge(token, '123456'), 'TWO_FACTOR_NOT_ENROLLED');
    });

    it('settles the challenge with a valid recovery code, consuming it exactly once', async () => {
      const { token } = await startedChallenge();
      withRecoveryCode('ABCD234567');

      const userId = await service.verifyChallenge(token, 'ABCD234567');

      expect(userId).toBe('user-1');
      expect(redis.hashes.has(challengeKeyOf(token))).toBe(false);
      expect(userService.consumeRecoveryCode).toHaveBeenCalledWith(
        'user-1',
        hashRecoveryCode('ABCD234567', 'user-1', HMAC_KEY),
      );
    });

    it('rejects a recovery code that was already consumed', async () => {
      const { token } = await startedChallenge();
      withRecoveryCode('ABCD234567');

      await service.verifyChallenge(token, 'ABCD234567');
      const token2 = await service.startChallenge('user-1');
      redis.hset(challengeKeyOf(token2), 'attempts', TWO_FACTOR_CHALLENGE_ATTEMPTS);

      await expectDomainError(service.verifyChallenge(token2, 'ABCD234567'), 'INVALID_TWO_FACTOR_CODE');
    });

    it('rejects a recovery code invalidated by a regeneration', async () => {
      const { token } = await startedChallenge();
      withRecoveryCode('ABCD234567'); // old set drawn, regeneration replaced it
      userService.consumeRecoveryCode.mockResolvedValue(false);

      await expectDomainError(service.verifyChallenge(token, 'ABCD234567'), 'INVALID_TWO_FACTOR_CODE');
    });

    it('accepts a lowercase retyped recovery code', async () => {
      const { token } = await startedChallenge();
      withRecoveryCode('ABCD234567');

      const userId = await service.verifyChallenge(token, 'abcd234567');

      expect(userId).toBe('user-1');
    });

    it('burns budget units on wrong recovery codes like on wrong TOTP codes', async () => {
      const { token } = await startedChallenge();
      withRecoveryCode('ABCD234567');

      await expectDomainError(service.verifyChallenge(token, 'WRONGCODE99'), 'INVALID_TWO_FACTOR_CODE');

      expect(redis.hashes.get(challengeKeyOf(token))?.get('attempts')).toBe(
        String(TWO_FACTOR_CHALLENGE_ATTEMPTS - 1),
      );
    });

    it('still settles with a recovery code when the stored secret is undecryptable', async () => {
      const token = await service.startChallenge('user-1');
      redis.hset(challengeKeyOf(token), 'attempts', TWO_FACTOR_CHALLENGE_ATTEMPTS);
      userService.findById.mockResolvedValue({
        ...baseUser,
        twoFactorSecret: 'v1:garbage',
        recoveryCodeHashes: [hashRecoveryCode('ABCD234567', 'user-1', HMAC_KEY)],
      });
      userService.consumeRecoveryCode.mockResolvedValue(true);

      const userId = await service.verifyChallenge(token, 'ABCD234567');

      expect(userId).toBe('user-1');
    });

    it('gives a consumed recovery code back when the claim of the challenge fails, then rejects the submission', async () => {
      const { token } = await startedChallenge();
      withRecoveryCode('ABCD234567');
      // A concurrent submission already won the claim: the code was pulled
      // from the set, but the losing submission did not get the challenge.
      userService.consumeRecoveryCode.mockImplementation(async () => {
        redis.hashes.delete(challengeKeyOf(token));
        return true;
      });

      await expectDomainError(service.verifyChallenge(token, 'ABCD234567'), 'INVALID_TWO_FACTOR_CHALLENGE');

      expect(userService.restoreRecoveryCode).toHaveBeenCalledTimes(1);
      expect(userService.restoreRecoveryCode).toHaveBeenCalledWith(
        'user-1',
        hashRecoveryCode('ABCD234567', 'user-1', HMAC_KEY),
      );
    });

    it('reaches no settlement query for a code without the recovery shape after TOTP fails', async () => {
      const { token, secret } = await startedChallenge();
      withRecoveryCode('ABCD234567');
      const wrongCode = wrongCodeFor(secret); // six-digit wrong TOTP
      expect(wrongCode.length).not.toBe(RECOVERY_CODE_LENGTH);

      await expectDomainError(service.verifyChallenge(token, wrongCode), 'INVALID_TWO_FACTOR_CODE');

      expect(userService.consumeRecoveryCode).not.toHaveBeenCalled();
      expect(userService.restoreRecoveryCode).not.toHaveBeenCalled();
    });
  });
});
