import { Reflector } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { PERMISSIONS_KEY } from '../../auth/decorators/permissions.decorator';
import { AUDIT_ACTION_KEY } from '../../common/audit/audit.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { EmailEvents } from '../../email/constants/email.events';
import { User } from '../entities/user.entity';
import { AdminTwoFactorResetService } from '../service/admin-two-factor-reset.service';
import { AdminTwoFactorController } from './admin-two-factor.controller';

describe(AdminTwoFactorController.name, () => {
  let controller: AdminTwoFactorController;
  let resetService: { reset: jest.Mock };
  let eventEmitter: { emit: jest.Mock };
  let reflector: Reflector;

  const admin = { id: 'admin-1' } as User;
  const target = {
    id: 'target-1',
    email: 'target@example.com',
    name: 'Target Name',
    twoFactorEnabled: false, // el purge escribe el flag en false antes de devolver el documento
  } as User;

  beforeEach(async () => {
    resetService = { reset: jest.fn() };
    eventEmitter = { emit: jest.fn() };

    const module = await Test.createTestingModule({
      controllers: [AdminTwoFactorController],
      providers: [
        { provide: AdminTwoFactorResetService, useValue: resetService },
        { provide: EventEmitter2, useValue: eventEmitter },
      ],
    }).compile();

    controller = module.get(AdminTwoFactorController);
    reflector = new Reflector();
  });

  describe('permission metadata', () => {
    it('declares user:two-factor-reset for the reset route (S2)', () => {
      const permissions = reflector.get(PERMISSIONS_KEY, AdminTwoFactorController.prototype.reset);
      expect(permissions).toEqual(['user:two-factor-reset']);
    });
  });

  describe('audit metadata', () => {
    it('records USER_TWO_FACTOR_RESET against the target id from the route (S7)', () => {
      const config = reflector.get(AUDIT_ACTION_KEY, AdminTwoFactorController.prototype.reset) as {
        action: string;
        resource: string;
        getResourceId: (result: unknown, args: unknown[]) => unknown;
      };

      expect(config.action).toBe('USER_TWO_FACTOR_RESET');
      expect(config.resource).toBe('user');
      expect(config.getResourceId(null, ['target-1', {}, admin, undefined])).toBe('target-1');
    });
  });

  describe('reset', () => {
    it('returns the disabled flag and notifies the affected user (S1, S8)', async () => {
      resetService.reset.mockResolvedValue(target);

      const result = await controller.reset('target-1', { currentPassword: 'TestW0rd!x97' }, admin, 'en');

      expect(resetService.reset).toHaveBeenCalledWith(admin.id, 'target-1', 'TestW0rd!x97');
      expect(result).toEqual({ twoFactorEnabled: false });
      expect(eventEmitter.emit).toHaveBeenCalledWith(EmailEvents.TWO_FACTOR_DISABLED, {
        userId: target.id,
        email: target.email,
        name: target.name,
        lang: 'en',
      });
    });

    it('emits no email when the reset is rejected (S9)', async () => {
      resetService.reset.mockRejectedValue(DomainError.fromKind('INVALID_CREDENTIALS'));

      await expect(controller.reset('target-1', { currentPassword: 'nope' }, admin, 'es')).rejects.toBeInstanceOf(
        DomainError,
      );
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });
  });
});
