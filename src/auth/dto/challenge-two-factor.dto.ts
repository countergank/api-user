import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

/** Six TOTP digits, or a ten-character Crockford-base32 recovery code. */
const CODE_PATTERN = /^(\d{6}|[0-9A-HJKMNP-TV-Z]{10})$/i;

export class ChallengeTwoFactorDTO {
  @ApiProperty({
    example: '3q2+7/abc... (base64url, 43 chars)',
    description: 'Challenge token devuelto por POST /auth/login cuando el usuario tiene 2FA habilitado',
  })
  @IsString()
  challengeToken: string;

  @ApiProperty({
    example: '482913',
    description:
      'Código TOTP de 6 dígitos de la app autenticadora, o un código de recuperación de 10 caracteres',
  })
  @IsString()
  @Length(6, 10)
  @Matches(CODE_PATTERN, { message: 'code must be 6 digits or a 10-character recovery code' })
  code: string;
}
