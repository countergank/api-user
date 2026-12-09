import { DomainError } from '../../common/errors/domain.error';
import { User } from '../entities/user.entity';
import { AdminTwoFactorResetService } from './admin-two-factor-reset.service';
import { UserService } from './user.service';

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

describe(AdminTwoFactorResetService.name, () => {
  let service: AdminTwoFactorResetService;
  let userService: {
    findById: jest.Mock;
    validatePassword: jest.Mock;
    purgeTwoFactorEnrollment: jest.Mock;
  };

  const actorId = 'actor-1';
  const targetId = 'target-1';

  const enrolledTarget = { id: targetId, twoFactorEnabled: true } as User;
  const plainTarget = { id: targetId, twoFactorEnabled: false } as User;
  const actor = { id: actorId, password: 'hashed-actor-password' } as User;

  beforeEach(() => {
    userService = {
      findById: jest.fn(),
      validatePassword: jest.fn(),
      purgeTwoFactorEnrollment: jest.fn(),
    };
    service = new AdminTwoFactorResetService(userService as unknown as UserService);
  });

  it('purges the enrollment of the target and returns it (S1)', async () => {
    const purged = { id: targetId, twoFactorEnabled: false } as User;
    userService.findById.mockResolvedValueOnce(enrolledTarget).mockResolvedValueOnce(actor);
    userService.validatePassword.mockResolvedValue(true);
    userService.purgeTwoFactorEnrollment.mockResolvedValue(purged);

    const result = await service.reset(actorId, targetId, 'TestW0rd!x97');

    expect(userService.validatePassword).toHaveBeenCalledWith('TestW0rd!x97', actor.password);
    expect(userService.purgeTwoFactorEnrollment).toHaveBeenCalledWith(targetId);
    expect(result).toBe(purged);
  });

  it('propagates USER_NOT_FOUND without verifying the step-up or purging (S6)', async () => {
    userService.findById.mockRejectedValue(DomainError.fromKind('USER_NOT_FOUND'));

    await expectDomainError(service.reset(actorId, 'missing', 'TestW0rd!x97'), 'USER_NOT_FOUND');

    expect(userService.validatePassword).not.toHaveBeenCalled();
    expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
  });

  it('rejects the actor targeting its own account with UA-AUTH-016 (S5)', async () => {
    userService.findById.mockResolvedValue({ id: actorId, twoFactorEnabled: true } as User);

    await expectDomainError(service.reset(actorId, actorId, 'TestW0rd!x97'), 'TWO_FACTOR_SELF_TARGET_FORBIDDEN');

    expect(userService.validatePassword).not.toHaveBeenCalled();
    expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
  });

  it('rejects a wrong actor password with INVALID_CREDENTIALS and keeps the enrollment (S3)', async () => {
    userService.findById.mockResolvedValueOnce(enrolledTarget).mockResolvedValueOnce(actor);
    userService.validatePassword.mockResolvedValue(false);

    await expectDomainError(service.reset(actorId, targetId, 'WrongW0rd!x97'), 'INVALID_CREDENTIALS');

    expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
  });

  it('rejects an absent step-up password with INVALID_CREDENTIALS without reading the actor (S3)', async () => {
    userService.findById.mockResolvedValue(enrolledTarget);

    await expectDomainError(service.reset(actorId, targetId), 'INVALID_CREDENTIALS');

    expect(userService.findById).toHaveBeenCalledTimes(1);
    expect(userService.validatePassword).not.toHaveBeenCalled();
    expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
  });

  it('rejects an empty-string step-up password with INVALID_CREDENTIALS (S3)', async () => {
    userService.findById.mockResolvedValue(enrolledTarget);

    await expectDomainError(service.reset(actorId, targetId, ''), 'INVALID_CREDENTIALS');

    expect(userService.findById).toHaveBeenCalledTimes(1);
    expect(userService.validatePassword).not.toHaveBeenCalled();
    expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
  });

  it('rejects a target without an active factor with UA-AUTH-012 and purges nothing (S4)', async () => {
    userService.findById.mockResolvedValueOnce(plainTarget).mockResolvedValueOnce(actor);
    userService.validatePassword.mockResolvedValue(true);

    await expectDomainError(service.reset(actorId, targetId, 'TestW0rd!x97'), 'TWO_FACTOR_NOT_ENROLLED');

    expect(userService.purgeTwoFactorEnrollment).not.toHaveBeenCalled();
  });

  it('verifies the step-up before reading the enrollment state', async () => {
    userService.findById.mockResolvedValueOnce(plainTarget).mockResolvedValueOnce(actor);
    userService.validatePassword.mockResolvedValue(false);

    await expectDomainError(service.reset(actorId, targetId, 'WrongW0rd!x97'), 'INVALID_CREDENTIALS');
  });
});
