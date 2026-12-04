import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MinLength } from 'class-validator';

/** Six TOTP digits, or a ten-character Crockford-base32 recovery code. */
const CODE_PATTERN = /^(\d{6}|[0-9A-HJKMNP-TV-Z]{10})$/i;

export class DisableTwoFactorDTO {
  @ApiProperty({
    example: 'TestW0rd!x97',
    description: 'Contraseña actual del usuario: dar de baja el segundo factor exige confirmarla',
    type: String,
  })
  @IsString()
  @MinLength(1)
  currentPassword: string;

  @ApiProperty({
    example: '482913',
    description: 'Código TOTP de 6 dígitos de la app autenticadora, o un código de recuperación de 10 caracteres',
  })
  @IsString()
  @Matches(CODE_PATTERN, { message: 'code must be 6 digits or a 10-character recovery code' })
  code: string;
}
