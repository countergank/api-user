import { Body, Controller, Delete, Param, UseGuards } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RequirePermissions } from '../../auth/decorators/permissions.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../../auth/guards/permissions.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { AuditAction } from '../../common/audit/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequestLang } from '../../common/decorators/request-lang.decorator';
import { EmailEvents } from '../../email/constants/email.events';
import { ResetUserTwoFactorDoc } from '../api-docs/admin-two-factor.decorator';
import { AdminResetTwoFactorDTO } from '../dto/admin-reset-two-factor.dto';
import { User, UserRole } from '../entities/user.entity';
import { AdminTwoFactorResetService } from '../service/admin-two-factor-reset.service';

@Controller('admin/users')
@UseGuards(JwtAuthGuard, PermissionGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminTwoFactorController {
  constructor(
    private readonly adminTwoFactorResetService: AdminTwoFactorResetService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @ResetUserTwoFactorDoc()
  @RequirePermissions('user:two-factor-reset')
  @AuditAction({
    action: 'USER_TWO_FACTOR_RESET',
    resource: 'user',
    getResourceId: (_result: unknown, args: unknown[]) => args[0] as string, // id from @Param('id')
  })
  @Delete(':id/2fa')
  async reset(
    @Param('id') id: string,
    @Body() dto: AdminResetTwoFactorDTO,
    @CurrentUser() admin: User,
    @RequestLang() lang: string | undefined,
  ): Promise<{ twoFactorEnabled: boolean }> {
    const target = await this.adminTwoFactorResetService.reset(admin.id, id, dto?.currentPassword);

    this.eventEmitter.emit(EmailEvents.TWO_FACTOR_DISABLED, {
      userId: target.id,
      email: target.email,
      name: target.name,
      lang,
    });

    return { twoFactorEnabled: target.twoFactorEnabled };
  }
}
