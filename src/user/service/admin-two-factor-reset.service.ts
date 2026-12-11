import { Injectable } from '@nestjs/common';
import { DomainError } from '../../common/errors/domain.error';
import { User } from '../entities/user.entity';
import { UserService } from './user.service';

@Injectable()
export class AdminTwoFactorResetService {
  constructor(private readonly userService: UserService) {}

  /**
   * Clears another user's two-factor enrollment after an actor step-up.
   *
   * Validation order is deliberate: the target must exist and differ from the
   * actor, and the actor's password is verified before the enrollment state is
   * read, so a caller without a valid step-up never learns whether the target
   * has two-factor active.
   *
   * @param {string} actorId - Authenticated administrator performing the reset.
   * @param {string} targetId - User whose two-factor enrollment is cleared.
   * @param {string} adminPassword - The acting administrator's own password, used as step-up.
   * @returns {Promise<User>} The target as persisted after the purge.
   * @throws {DomainError} USER_NOT_FOUND when the target id does not exist.
   * @throws {DomainError} TWO_FACTOR_SELF_TARGET_FORBIDDEN when the actor targets itself.
   * @throws {DomainError} INVALID_CREDENTIALS when the step-up password is absent or wrong.
   * @throws {DomainError} TWO_FACTOR_NOT_ENROLLED when the target has no active factor.
   */
  async reset(actorId: string, targetId: string, adminPassword?: string): Promise<User> {
    const target = await this.userService.findById(targetId);

    if (target.id === actorId) {
      throw DomainError.fromKind('TWO_FACTOR_SELF_TARGET_FORBIDDEN');
    }

    await this.assertActorPassword(actorId, adminPassword);

    if (!target.twoFactorEnabled) {
      throw DomainError.fromKind('TWO_FACTOR_NOT_ENROLLED');
    }

    return this.userService.purgeTwoFactorEnrollment(targetId);
  }

  private async assertActorPassword(actorId: string, adminPassword?: string): Promise<void> {
    if (!adminPassword) {
      throw DomainError.fromKind('INVALID_CREDENTIALS');
    }

    const actor = await this.userService.findById(actorId, { includePassword: true });
    const matches = await this.userService.validatePassword(adminPassword, actor.password);

    if (!matches) {
      throw DomainError.fromKind('INVALID_CREDENTIALS');
    }
  }
}
