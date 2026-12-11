import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class AdminResetTwoFactorDTO {
  @ApiProperty({
    example: 'TestW0rd!x97',
    description:
      'Contraseña del administrador autenticado que ejecuta la baja: es un step-up del actor, nunca la del usuario afectado. Ausente o incorrecta se rechaza con 401 UA-AUTH-002, porque es un control de seguridad y no un error de forma.',
    type: String,
    required: false,
  })
  @IsOptional()
  @IsString()
  adminPassword?: string;
}
