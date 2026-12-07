import { ApiProperty } from '@nestjs/swagger';
import { IsString } from 'class-validator';

/**
 * Request body of the emailed second-factor fallback (#569 S1). The pending
 * challenge token is the proof: the endpoint is unauthenticated on purpose, so
 * a user who lost the app still has a way in.
 */
export class TwoFactorEmailCodeDTO {
  @ApiProperty({
    example: '3q2+7/abc... (base64url, 43 chars)',
    description: 'Challenge token devuelto por POST /auth/login cuando el usuario tiene 2FA habilitado',
  })
  @IsString()
  challengeToken: string;
}
