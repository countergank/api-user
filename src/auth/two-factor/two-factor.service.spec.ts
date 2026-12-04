import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { authenticator } from 'otplib';
import { DomainError } from '../../common/errors/domain.error';
import { User } from '../../user/entities/user.entity';
import { UserService } from '../../user/service/user.service';
import { deriveRecoveryCodeHmacKey, hashRecoveryCode } from './recovery-code';
import * as recoveryCode from './recovery-code';
import { TWO_FACTOR_MAX_ATTEMPTS, TwoFactorService } from './two-factor.service';
import { decryptTotpSecret, encryptTotpSecret } from './totp-cipher';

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

describe('TwoFactorService', () => {
  let service: TwoFactorService;
  let userService: {
    findById: jest.Mock;
    update: jest.Mock;
    startTwoFactorEnrollment: jest.Mock;
    unsetFields: jest.Mock;
    incrementTwoFactorAttempts: jest.Mock;
    purgeTwoFactorEnrollment: jest.Mock;
    replaceRecoveryCodes: jest.Mock;
    consumeRecoveryCode: jest.Mock;
    validatePassword: jest.Mock;
  };

  const baseUser = {
    id: 'user-1',
    email: 'user@example.com',
    twoFactorEnabled: false,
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

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        TwoFactorService,
        {
          provide: UserService,
          useValue: {
            findById: jest.fn(),
            update: jest.fn(),
            startTwoFactorEnrollment: jest.fn(),
            unsetFields: jest.fn(),
            incrementTwoFactorAttempts: jest.fn(),
            purgeTwoFactorEnrollment: jest.fn(),
            replaceRecoveryCodes: jest.fn(),
            consumeRecoveryCode: jest.fn(),
            validatePassword: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: jest.fn().mockReturnValue(ENCRYPTION_PASSWORD),
            get: jest.fn().mockReturnValue('api-user'),
          },
        },
      ],
    }).compile();

    service = module.get(TwoFactorService);
    userService = module.get(UserService);
  });

  /** Runs enroll and returns what was persisted, replaying it into findById. */
  async function enrollAndPersist(): Promise<{ secret: string; persistedSecret: string }> {
    userService.findById.mockResolvedValue(baseUser);
    userService.startTwoFactorEnrollment.mockImplementation(async (_id: string, secret: string) => ({
      ...baseUser,
      twoFactorSecret: secret,
    }));

    const result = await service.enroll('user-1', 'user@example.com');
    const persistedSecret = userService.startTwoFactorEnrollment.mock.calls[0][1] as string;
    return { secret: result.secret, persistedSecret };
  }

  describe('enroll', () => {
    it('returns the base32 secret and otpauth URL, persisting only ciphertext', async () => {
      const { secret, persistedSecret } = await enrollAndPersist();

      expect(secret).toMatch(/^[A-Z2-7]+$/);
      const { otpauthUrl } = await service.enroll('user-1', 'user@example.com');
      expect(otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect(persistedSecret).not.toBe(secret);
      expect(persistedSecret).toMatch(/^v1:/);
      expect(decryptTotpSecret(persistedSecret, ENCRYPTION_PASSWORD)).toBe(secret);
      expect(userService.startTwoFactorEnrollment).toHaveBeenCalledWith('user-1', persistedSecret);
    });

    it('invalidates the previous secret when re-enrolling', async () => {
      const first = await enrollAndPersist();
      userService.startTwoFactorEnrollment.mockClear();

      const second = await enrollAndPersist();

      expect(second.secret).not.toBe(first.secret);
      const persisted = userService.startTwoFactorEnrollment.mock.calls[0][1] as string;
      expect(decryptTotpSecret(persisted, ENCRYPTION_PASSWORD)).toBe(second.secret);
    });

    it('only checks the user exists, without loading the secret', async () => {
      userService.findById.mockResolvedValue(baseUser);
      userService.startTwoFactorEnrollment.mockResolvedValue(baseUser);

      await service.enroll('user-1', 'user@example.com');

      expect(userService.findById).toHaveBeenCalledWith('user-1');
      expect(userService.findById).toHaveBeenCalledTimes(1);
    });

    it('rejects enrolling when the second factor is already active, keeping the secret and the flag intact', async () => {
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorEnabled: true });

      await expectDomainError(service.enroll('user-1', 'user@example.com'), 'TWO_FACTOR_ALREADY_ACTIVE');

      expect(userService.startTwoFactorEnrollment).not.toHaveBeenCalled();
    });

    it('rejects when the factor activates concurrently: the atomic write matches nothing', async () => {
      userService.findById.mockResolvedValue(baseUser);
      userService.startTwoFactorEnrollment.mockResolvedValue(null);

      await expectDomainError(service.enroll('user-1', 'user@example.com'), 'TWO_FACTOR_ALREADY_ACTIVE');
    });
  });

  describe('activate', () => {
    it('enables two-factor when the code matches the pending secret', async () => {
      const { secret, persistedSecret } = await enrollAndPersist();
      const code = authenticator.generate(secret);
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorSecret: persistedSecret });
      userService.update.mockClear();

      await service.activate('user-1', code);

      expect(userService.update).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ twoFactorEnabled: true, twoFactorAttempts: 0 }),
      );
    });

    it('generates 10 recovery codes on activation, persisting only their hashes in the same write', async () => {
      const { secret, persistedSecret } = await enrollAndPersist();
      const code = authenticator.generate(secret);
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorSecret: persistedSecret });
      userService.update.mockClear();

      const result = await service.activate('user-1', code);

      expect(result.recoveryCodes).toHaveLength(10);
      expect(new Set(result.recoveryCodes).size).toBe(10);
      for (const recoveryCode of result.recoveryCodes) {
        expect(recoveryCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
      }
      const persisted = userService.update.mock.calls[0][1].recoveryCodeHashes as string[];
      expect(persisted).toHaveLength(10);
      for (const recoveryCode of result.recoveryCodes) {
        expect(persisted).toContain(hashRecoveryCode(recoveryCode, 'user-1', HMAC_KEY));
      }
      for (const plaintext of result.recoveryCodes) {
        expect(persisted).not.toContain(plaintext);
      }
    });

    it('returns a fresh recovery set on every activation, never a stale one', async () => {
      const { secret, persistedSecret } = await enrollAndPersist();
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorSecret: persistedSecret });

      const first = await service.activate('user-1', authenticator.generate(secret));
      const second = await service.activate('user-1', authenticator.generate(secret));

      expect(second.recoveryCodes).not.toEqual(first.recoveryCodes);
    });

    it('rejects an invalid code with a single atomic attempt increment', async () => {
      const { secret, persistedSecret } = await enrollAndPersist();
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorSecret: persistedSecret });
      userService.update.mockClear();

      await expectDomainError(service.activate('user-1', wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE');

      expect(userService.incrementTwoFactorAttempts).toHaveBeenCalledTimes(1);
      expect(userService.incrementTwoFactorAttempts).toHaveBeenCalledWith('user-1');
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.unsetFields).not.toHaveBeenCalled();
    });

    it('purges the pending secret in a single write after the attempt budget is exhausted', async () => {
      const { secret, persistedSecret } = await enrollAndPersist();
      userService.findById.mockResolvedValue({
        ...baseUser,
        twoFactorSecret: persistedSecret,
        twoFactorAttempts: TWO_FACTOR_MAX_ATTEMPTS - 1,
      });
      userService.update.mockClear();

      await expectDomainError(service.activate('user-1', wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE');

      expect(userService.purgeTwoFactorEnrollment).toHaveBeenCalledTimes(1);
      expect(userService.purgeTwoFactorEnrollment).toHaveBeenCalledWith('user-1');
      expect(userService.unsetFields).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
    });

    it('maps an undecryptable stored secret to TWO_FACTOR_NOT_ENROLLED instead of a 500', async () => {
      userService.findById.mockResolvedValue({ ...baseUser, twoFactorSecret: 'v1:garbage' });

      await expectDomainError(service.activate('user-1', '123456'), 'TWO_FACTOR_NOT_ENROLLED');

      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.incrementTwoFactorAttempts).not.toHaveBeenCalled();
    });

    it('rejects activation without a pending enrollment', async () => {
      userService.findById.mockResolvedValue(baseUser);

      await expectDomainError(service.activate('user-1', '123456'), 'TWO_FACTOR_NOT_ENROLLED');
    });

    it('rejects activation when the budget is already exhausted', async () => {
      userService.findById.mockResolvedValue({
        ...baseUser,
        twoFactorSecret: 'v1:x:y:z',
        twoFactorAttempts: TWO_FACTOR_MAX_ATTEMPTS,
      });

      await expectDomainError(service.activate('user-1', '123456'), 'TWO_FACTOR_NOT_ENROLLED');
    });
  });

  describe('regenerateRecoveryCodes', () => {
    const enrolledUser = {
      ...baseUser,
      twoFactorEnabled: true,
      password: 'stored-bcrypt-hash',
    } as unknown as User;

    beforeEach(() => {
      userService.findById.mockResolvedValue(enrolledUser);
      userService.validatePassword.mockResolvedValue(true);
      userService.replaceRecoveryCodes.mockResolvedValue(enrolledUser);
    });

    it('returns 10 fresh codes and persists only their hashes in one write', async () => {
      const codes = await service.regenerateRecoveryCodes('user-1', 'plaintext-password');

      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      for (const code of codes) {
        expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
      }
      expect(userService.findById).toHaveBeenCalledWith('user-1', { includePassword: true });
      expect(userService.replaceRecoveryCodes).toHaveBeenCalledTimes(1);
      expect(userService.replaceRecoveryCodes).toHaveBeenCalledWith(
        'user-1',
        codes.map((code) => hashRecoveryCode(code, 'user-1', HMAC_KEY)),
      );
      expect(codes.every((code) => /^[0-9A-HJKMNP-TV-Z]{10}$/.test(code))).toBe(true);
    });

    it('answers TWO_FACTOR_NOT_ENROLLED without a secret comparison when the factor is inactive', async () => {
      userService.findById.mockResolvedValue(baseUser);

      await expectDomainError(service.regenerateRecoveryCodes('user-1', 'pw'), 'TWO_FACTOR_NOT_ENROLLED');

      expect(userService.validatePassword).not.toHaveBeenCalled();
      expect(userService.replaceRecoveryCodes).not.toHaveBeenCalled();
    });

    it('answers INVALID_CREDENTIALS when the current password does not match', async () => {
      userService.validatePassword.mockResolvedValue(false);

      await expectDomainError(service.regenerateRecoveryCodes('user-1', 'wrong-pass'), 'INVALID_CREDENTIALS');

      expect(userService.replaceRecoveryCodes).not.toHaveBeenCalled();
    });

    it('validates the password before any code is generated or persisted', async () => {
      const generateSpy = jest.spyOn(recoveryCode, 'generateRecoveryCodes');
      userService.validatePassword.mockResolvedValue(false);

      await expectDomainError(service.regenerateRecoveryCodes('user-1', 'wrong-pass'), 'INVALID_CREDENTIALS');

      expect(generateSpy).not.toHaveBeenCalled();
      expect(userService.replaceRecoveryCodes).not.toHaveBeenCalled();
    });
  });

  describe('disable', () => {
    const secret = authenticator.generateSecret();
    const recoveryCode = 'A4KB2M7RXY';
    const enrolledUser = {
      ...baseUser,
      twoFactorEnabled: true,
      twoFactorSecret: encryptTotpSecret(secret, ENCRYPTION_PASSWORD),
      password: 'stored-bcrypt-hash',
      recoveryCodeHashes: [hashRecoveryCode(recoveryCode, 'user-1', HMAC_KEY)],
    } as unknown as User;

    beforeEach(() => {
      userService.findById.mockResolvedValue(enrolledUser);
      userService.validatePassword.mockResolvedValue(true);
      userService.purgeTwoFactorEnrollment.mockResolvedValue({
        ...enrolledUser,
        twoFactorEnabled: false,
      });
      userService.consumeRecoveryCode.mockResolvedValue(true);
    });

    it('purges the whole factor when the password and a TOTP code both match', async () => {
      const result = await service.disable('user-1', 'plaintext-password', authenticator.generate(secret));

      expect(result).toEqual({ twoFactorEnabled: false });
      expect(userService.findById).toHaveBeenCalledWith('user-1', {
        includePassword: true,
        includeTwoFactorSecret: true,
        includeRecoveryCodeHashes: true,
      });
      expect(userService.purgeTwoFactorEnrollment).toHaveBeenCalledTimes(1);
      expect(userService.purgeTwoFactorEnrollment).toHaveBeenCalledWith('user-1');
      expect(userService.consumeRecoveryCode).not.toHaveBeenCalled();
      expect(userService.incrementTwoFactorAttempts).not.toHaveBeenCalled();
    });

    it('purges when the second factor is a recovery code, without a separate consume write', async () => {
      await service.disable('user-1', 'plaintext-password', recoveryCode.toLowerCase());

      expect(userService.purgeTwoFactorEnrollment).toHaveBeenCalledWith('user-1');
      expect(userService.consumeRecoveryCode).not.toHaveBeenCalled();
    });

    it('rejects a wrong password without touching the factor', async () => {
      userService.validatePassword.mockResolvedValue(false);

      await expectDomainError(
        service.disable('user-1', 'wrong-pass', authenticator.generate(secret)),
        'INVALID_CREDENTIALS',
      );

      expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
      expect(userService.consumeRecoveryCode).not.toHaveBeenCalled();
      expect(userService.incrementTwoFactorAttempts).not.toHaveBeenCalled();
    });

    it('rejects a wrong TOTP code without purging, so guesses can never disable the factor', async () => {
      await expectDomainError(
        service.disable('user-1', 'plaintext-password', wrongCodeFor(secret)),
        'INVALID_TWO_FACTOR_CODE',
      );

      expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
      expect(userService.consumeRecoveryCode).not.toHaveBeenCalled();
      expect(userService.incrementTwoFactorAttempts).not.toHaveBeenCalled();
    });

    it('rejects an unknown recovery code without purging', async () => {
      await expectDomainError(
        service.disable('user-1', 'plaintext-password', 'ZZZZZZZZZZ'),
        'INVALID_TWO_FACTOR_CODE',
      );

      expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
      expect(userService.consumeRecoveryCode).not.toHaveBeenCalled();
    });

    it('rejects a recovery code that belongs to another account', async () => {
      userService.findById.mockResolvedValue({
        ...enrolledUser,
        recoveryCodeHashes: [hashRecoveryCode(recoveryCode, 'user-2', HMAC_KEY)],
      } as unknown as User);

      await expectDomainError(service.disable('user-1', 'plaintext-password', recoveryCode), 'INVALID_TWO_FACTOR_CODE');

      expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
    });

    it('warns when an active factor has an undecryptable secret and no recovery codes left (#570 review R3)', async () => {
      const loggerSpy = jest
        .spyOn((service as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')
        .mockImplementation(() => undefined);
      userService.findById.mockResolvedValue({
        ...enrolledUser,
        twoFactorSecret: 'v1:garbage',
        recoveryCodeHashes: [],
      } as unknown as User);

      await expectDomainError(service.disable('user-1', 'plaintext-password', '123456'), 'INVALID_TWO_FACTOR_CODE');

      expect(loggerSpy).toHaveBeenCalledWith(expect.stringContaining('user-1'));
      expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
      loggerSpy.mockRestore();
    });

    it('stays silent when the factor still has a usable path to a proof', async () => {
      const loggerSpy = jest
        .spyOn((service as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')
        .mockImplementation(() => undefined);

      await expectDomainError(service.disable('user-1', 'plaintext-password', wrongCodeFor(secret)), 'INVALID_TWO_FACTOR_CODE');

      expect(loggerSpy).not.toHaveBeenCalled();
      loggerSpy.mockRestore();
    });

    it('answers TWO_FACTOR_NOT_ENROLLED without a password comparison when the factor is inactive', async () => {
      userService.findById.mockResolvedValue({ ...baseUser, password: 'stored-bcrypt-hash' } as unknown as User);

      await expectDomainError(service.disable('user-1', 'plaintext-password', '123456'), 'TWO_FACTOR_NOT_ENROLLED');

      expect(userService.validatePassword).not.toHaveBeenCalled();
      expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
    });
  });
});
