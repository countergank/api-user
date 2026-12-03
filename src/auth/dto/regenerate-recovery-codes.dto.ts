import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class RegenerateRecoveryCodesDTO {
  @ApiProperty({
    example: 'TestW0rd!x97',
    description: 'Current password, required to mint a new recovery-code set',
    type: String,
  })
  @IsString()
  @MinLength(1)
  currentPassword: string;
}
