import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditAction } from '../common/audit/audit.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequestLang } from '../common/decorators/request-lang.decorator';
import { EmailEvents } from '../email/constants/email.events';
import { User } from '../user/entities/user.entity';
import {
  ApplyActivateTwoFactorDoc,
  ApplyDisableTwoFactorDoc,
  ApplyEnrollTwoFactorDoc,
  ApplyRegenerateRecoveryCodesDoc,
} from './api-docs';
import { ActivateTwoFactorDTO } from './dto/activate-two-factor.dto';
import { DisableTwoFactorDTO } from './dto/disable-two-factor.dto';
import { RegenerateRecoveryCodesDTO } from './dto/regenerate-recovery-codes.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { TwoFactorService } from './two-factor/two-factor.service';

/**
 * Second-factor (TOTP) enrollment endpoints (#566). The login challenge that
 * consumes the enabled factor belongs to #567 and is deliberately absent.
 */
@ApiTags('auth')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('auth/2fa')
export class TwoFactorController {
  constructor(
    private readonly twoFactorService: TwoFactorService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @Post('enroll')
  @ApplyEnrollTwoFactorDoc()
  @AuditAction({
    action: 'auth.2fa.enroll',
    resource: 'auth',
    getResourceId: (_result, args) => (args[0] as User)?.id,
    // The secret is the credential being enrolled: it must never reach the
    // audit trail, so only the enrollment event is recorded.
    getBefore: () => ({ twoFactorEnrollmentStarted: true }),
  })
  async enroll(@CurrentUser() user: User) {
    return this.twoFactorService.enroll(user.id, user.email);
  }

  @Post('activate')
  @HttpCode(200)
  @ApplyActivateTwoFactorDoc()
  @AuditAction({
    action: 'auth.2fa.activate',
    resource: 'auth',
    getResourceId: (_result, args) => (args[0] as User)?.id,
    getBefore: () => ({ twoFactorActivationAttempt: true }),
  })
  async activate(@CurrentUser() user: User, @Body() dto: ActivateTwoFactorDTO) {
    return this.twoFactorService.activate(user.id, dto.code);
  }

  @Post('recovery-codes/regenerate')
  @HttpCode(200)
  @ApplyRegenerateRecoveryCodesDoc()
  @AuditAction({
    action: 'auth.2fa.recovery-codes.regenerate',
    resource: 'auth',
    getResourceId: (_result, args) => (args[0] as User)?.id,
    // Only the regeneration event is recorded: neither the plaintext codes
    // nor their hashes may reach the audit trail.
    getBefore: () => ({ recoveryCodesRegeneration: true }),
  })
  async regenerateRecoveryCodes(@CurrentUser() user: User, @Body() dto: RegenerateRecoveryCodesDTO) {
    return {
      recoveryCodes: await this.twoFactorService.regenerateRecoveryCodes(user.id, dto.currentPassword),
    };
  }

  @Post('disable')
  @HttpCode(200)
  @ApplyDisableTwoFactorDoc()
  @AuditAction({
    action: 'auth.2fa.disable',
    resource: 'auth',
    getResourceId: (_result, args) => (args[0] as User)?.id,
    // Only the event is recorded: the audit aspect hands `getBefore` the body,
    // not the authenticated user, so a pinned state value would be a guess, and
    // no factor material may reach the audit trail either way.
    getBefore: () => ({ twoFactorDisableRequested: true }),
  })
  async disable(@CurrentUser() user: User, @Body() dto: DisableTwoFactorDTO, @RequestLang() lang: string | undefined) {
    const result = await this.twoFactorService.disable(user.id, dto.currentPassword, dto.code);

    this.eventEmitter.emit(EmailEvents.TWO_FACTOR_DISABLED, {
      userId: user.id,
      email: user.email,
      name: user.name,
      lang,
    });

    return result;
  }
}
