import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiExtraModels,
  ApiInternalServerErrorResponse,
  ApiOperation,
  ApiUnauthorizedResponse,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { BadRequestDTO } from '../../common/dto/bad-request.dto';
import { InternalErrorDTO } from '../../common/dto/internal-error.dto';
import {
  ActivateTwoFactorRequest,
  ActivateTwoFactorResponse,
  ChallengeTwoFactorRequest,
  ChallengeTwoFactorResponse,
  DisableTwoFactorRequest,
  DisableTwoFactorResponse,
  EnrollTwoFactorRequest,
  EnrollTwoFactorResponse,
  RegenerateRecoveryCodesRequest,
  RegenerateRecoveryCodesResponse,
  TwoFactorEmailCodeRequest,
} from './examples/two-factor.examples';

const RateLimitResponse = {
  status: 429,
  description: 'Too many requests. Retry after the specified duration in the Retry-After header.',
  schema: {
    example: {
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Too many requests. Please try again in 45 seconds.',
    },
  },
};

export function ApplyEnrollTwoFactorDoc() {
  return applyDecorators(
    ApiOperation({
      summary: 'Iniciar enrolamiento del segundo factor (TOTP)',
      description:
        'Genera un secreto TOTP y devuelve la URL otpauth:// para el QR. El secreto se muestra una única vez y ' +
        'queda cifrado en el servidor. Re-enrolar invalida el secreto anterior pendiente. Rechaza con 409 ' +
        '(UA-AUTH-015) si el segundo factor ya está activo: hay que darlo de baja antes (#570). El segundo factor ' +
        'se habilita recién al confirmarlo con un código en POST /auth/2fa/activate.',
    }),
    ApiBearerAuth(),
    ApiExtraModels(EnrollTwoFactorRequest, EnrollTwoFactorResponse),
    ApiResponse({
      status: 201,
      description: 'Secreto pendiente de activación generado',
      schema: { $ref: getSchemaPath(EnrollTwoFactorResponse) },
    }),
    ApiConflictResponse({
      description: 'El segundo factor ya está activo para la cuenta (UA-AUTH-015)',
    }),
    ApiUnauthorizedResponse({ description: 'No autenticado o token inválido' }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
    ApiResponse(RateLimitResponse),
  );
}

export function ApplyChallengeTwoFactorDoc() {
  return applyDecorators(
    ApiOperation({
      summary: 'Completar el challenge del segundo factor (login con 2FA)',
      description:
        'Intercambia el challengeToken devuelto por POST /auth/login (usuario con 2FA habilitado) por los tokens de ' +
        'sesión, validando el código TOTP del secreto activo. Sin Bearer token: el challengeToken es la prueba. ' +
        'Budget de 5 códigos por challenge; agotado o expirado (TTL 5 min) hay que re-autenticarse con contraseña.',
    }),
    ApiExtraModels(ChallengeTwoFactorRequest, ChallengeTwoFactorResponse),
    ApiResponse({
      status: 200,
      description: 'Challenge completado: AuthResponse con access y refresh tokens',
      schema: { $ref: getSchemaPath(ChallengeTwoFactorResponse) },
    }),
    ApiBadRequestResponse({ description: 'Body inválido (challengeToken y code de 6 dígitos)' }),
    ApiUnauthorizedResponse({ description: 'Código inválido, o challenge inválido/expirado/agotado' }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
    ApiResponse(RateLimitResponse),
    ApiBody({ schema: { $ref: getSchemaPath(ChallengeTwoFactorRequest) } }),
  );
}

export function ApplyRegenerateRecoveryCodesDoc() {
  return applyDecorators(
    ApiOperation({
      summary: 'Regenerar los códigos de recuperación del segundo factor',
      description:
        'Reemplaza el set completo de códigos de recuperación en una sola escritura: todos los códigos ' +
        'anteriores quedan invalidados de inmediato. El set nuevo se muestra una única vez en esta ' +
        'respuesta. Requiere el segundo factor activo y la contraseña actual como step-up.',
    }),
    ApiBearerAuth(),
    ApiExtraModels(RegenerateRecoveryCodesRequest, RegenerateRecoveryCodesResponse),
    ApiBody({ schema: { $ref: getSchemaPath(RegenerateRecoveryCodesRequest) } }),
    ApiResponse({
      status: 200,
      description: 'Set nuevo de códigos de recuperación generado',
      schema: { $ref: getSchemaPath(RegenerateRecoveryCodesResponse) },
    }),
    ApiBadRequestResponse({
      description: 'Body inválido (falta currentPassword) o segundo factor no activo',
      type: BadRequestDTO,
    }),
    ApiUnauthorizedResponse({ description: 'No autenticado, token inválido o contraseña incorrecta' }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
    ApiResponse(RateLimitResponse),
  );
}

export function ApplyActivateTwoFactorDoc() {
  return applyDecorators(
    ApiOperation({
      summary: 'Activar el segundo factor (TOTP)',
      description:
        'Confirma el enrolamiento validando un código TOTP generado por el secreto pendiente. Con hasta 5 códigos ' +
        'inválidos el enrolamiento se purga y hay que volver a enrolar.',
    }),
    ApiBearerAuth(),
    ApiExtraModels(ActivateTwoFactorRequest, ActivateTwoFactorResponse),
    ApiResponse({
      status: 200,
      description: 'Segundo factor habilitado',
      schema: { $ref: getSchemaPath(ActivateTwoFactorResponse) },
    }),
    ApiBadRequestResponse({ description: 'No hay enrolamiento pendiente', type: BadRequestDTO }),
    ApiUnauthorizedResponse({ description: 'Código inválido o no autenticado' }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
    ApiResponse(RateLimitResponse),
    ApiBody({ schema: { $ref: getSchemaPath(ActivateTwoFactorRequest) } }),
  );
}

export function ApplyDisableTwoFactorDoc() {
  return applyDecorators(
    ApiOperation({
      summary: 'Dar de baja el segundo factor',
      description:
        'Desactiva el segundo factor con doble prueba de identidad: la contraseña actual y un código vivo, TOTP o de ' +
        'recuperación. En una sola escritura se purgan el secreto cifrado, el set de códigos de recuperación y los ' +
        'flags de estado, así que no queda material reutilizable. Un intento rechazado no purga nada: para volver a ' +
        'usar el segundo factor hay que enrolarlo de nuevo.',
    }),
    ApiBearerAuth(),
    ApiExtraModels(DisableTwoFactorRequest, DisableTwoFactorResponse),
    ApiBody({ schema: { $ref: getSchemaPath(DisableTwoFactorRequest) } }),
    ApiResponse({
      status: 200,
      description: 'Segundo factor desactivado',
      schema: { $ref: getSchemaPath(DisableTwoFactorResponse) },
    }),
    ApiBadRequestResponse({
      description: 'Body inválido o segundo factor no activo (UA-AUTH-012)',
      type: BadRequestDTO,
    }),
    ApiUnauthorizedResponse({
      description:
        'No autenticado, token inválido, contraseña incorrecta (UA-AUTH-002) o código de segundo factor inválido ' +
        '(UA-AUTH-013)',
    }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
    ApiResponse(RateLimitResponse),
  );
}

export function ApplyTwoFactorEmailCodeDoc() {
  return applyDecorators(
    ApiOperation({
      summary: 'Solicitar el código de respaldo por email del segundo factor',
      description:
        'Envía un código de 6 dígitos al email verificado de la cuenta para completar un challenge pendiente cuando ' +
        'el usuario no tiene la app autenticadora ni códigos de recuperación. Sin Bearer token: el challengeToken ' +
        'del POST /auth/login es la prueba. El código se guarda hasheado con salt de usuario, vence en 10 minutos, ' +
        'admite 5 intentos y el reenvío tiene un throttle de 60 s. El código nunca viaja en la respuesta.',
    }),
    ApiExtraModels(TwoFactorEmailCodeRequest),
    ApiResponse({
      status: 200,
      description: 'Código de respaldo enviado al email de la cuenta',
      schema: { example: { message: 'Backup code sent to the account email' } },
    }),
    ApiBadRequestResponse({
      description:
        'Body inválido, email de la cuenta sin verificar o reenvío dentro del throttle de 60 s (UA-COM-005), ' +
        'o segundo factor que ya no está activo para la cuenta (400 UA-AUTH-012)',
    }),
    ApiUnauthorizedResponse({ description: 'Challenge inválido o expirado (UA-AUTH-014)' }),
    ApiInternalServerErrorResponse({ description: 'Internal Server Error', type: InternalErrorDTO }),
    ApiResponse(RateLimitResponse),
    ApiBody({ schema: { $ref: getSchemaPath(TwoFactorEmailCodeRequest) } }),
  );
}
