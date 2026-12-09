import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class AdminResetTwoFactorDTO {
  @ApiProperty({
    example: 'TestW0rd!x97',
    description:
      'Contraseña del administrador que ejecuta la baja. Ausente o incorrecta se rechaza con 401 UA-AUTH-002: es un step-up, no un error de forma.',
    type: String,
    required: false,
  })
  @IsOptional()
  @IsString()
  currentPassword?: string;
}
