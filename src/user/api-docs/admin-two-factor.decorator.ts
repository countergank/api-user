import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  ApiInternalServerErrorResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { BadRequestDTO } from '../../common/dto/bad-request.dto';
import { InternalErrorDTO } from '../../common/dto/internal-error.dto';
import { AdminResetTwoFactorDTO } from '../dto/admin-reset-two-factor.dto';

export function ResetUserTwoFactorDoc() {
  return applyDecorators(
    ApiTags('Admin Users'),
    ApiBearerAuth(),
    ApiOperation({
      summary: 'Dar de baja el segundo factor de otro usuario (Admin)',
      description:
        'Borra el secreto TOTP, los códigos de recuperación y los reintentos pendientes del usuario ' +
        'afectado, y deja `twoFactorEnabled` en false. Exige el permiso `user:two-factor-reset` y la ' +
        'contraseña del administrador actor como step-up. No cierra las sesiones del afectado: para eso ' +
        'está `POST /admin/users/{id}/logout-all`.\n\n**i18n Support**: Use `Accept-Language` header (es, en, pt) to receive messages in your preferred language.',
    }),
    ApiExtraModels(AdminResetTwoFactorDTO),
    ApiBody({
      required: false,
      schema: {
        $ref: getSchemaPath(AdminResetTwoFactorDTO),
        example: { adminPassword: 'TestW0rd!x97' },
      },
    }),
    ApiResponse({
      status: 200,
      description: 'Segundo factor dado de baja; el afectado recibe el aviso por email',
      schema: { example: { twoFactorEnabled: false } },
    }),
    ApiBadRequestResponse({
      description:
        'El usuario afectado no tiene segundo factor activo (UA-AUTH-012), o el actor se apuntó a sí mismo (UA-AUTH-016)',
      type: BadRequestDTO,
    }),
    ApiResponse({
      status: 401,
      description: 'Step-up fallido: `adminPassword` ausente o incorrecta. Es la contraseña del administrador actor, no la del usuario afectado (UA-AUTH-002)',
    }),
    ApiResponse({
      status: 403,
      description: 'Acceso denegado: falta el permiso `user:two-factor-reset`',
    }),
    ApiResponse({ status: 404, description: 'Usuario no encontrado' }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
  );
}
