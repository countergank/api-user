import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * Request body of the emailed second-factor fallback (#569 S1). The pending
 * challenge token is the proof: the endpoint is unauthenticated on purpose, so
 * a user who lost the app still has a way in.
 */
export class TwoFactorEmailCodeDTO {
  @ApiProperty({
    example: 'Xk3q2-7_abCdefGhIjKlMnOpQrStUvWxYz0123456789',
    description: 'Challenge token devuelto por POST /auth/login cuando el usuario tiene 2FA habilitado',
  })
  @IsString()
  @IsNotEmpty()
  // A challenge token is 43 base64url characters; the bound only keeps an
  // oversized body out of the Redis key built from it.
  @MaxLength(200)
  challengeToken: string;
}
