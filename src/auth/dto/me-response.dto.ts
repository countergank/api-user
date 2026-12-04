import { ApiProperty } from '@nestjs/swagger';
import { User, UserRole } from '../../user/entities/user.entity';

/**
 * DTO de respuesta del usuario autenticado.
 * Expone una whitelist explícita de campos: nunca el documento completo.
 * @example
 * {
 *   id: '123e4567-e89b-12d3-a456-426614174000',
 *   name: 'Juan',
 *   lastName: 'Pérez',
 *   email: 'juan@example.com',
 *   role: 'user',
 *   permissions: ['user:read']
 * }
 */
export class MeResponseDTO {
  @ApiProperty({
    example: '123e4567-e89b-12d3-a456-426614174000',
    description: 'ID único del usuario',
  })
  id: string;

  @ApiProperty({
    example: 'Juan',
    description: 'Nombre del usuario',
  })
  name: string;

  @ApiProperty({
    example: 'Pérez',
    description: 'Apellido del usuario',
  })
  lastName: string;

  @ApiProperty({
    example: 'juan@example.com',
    description: 'Email del usuario',
  })
  email: string;

  @ApiProperty({
    example: 'user',
    description: 'Rol del usuario (admin, user, viewer)',
    enum: UserRole,
    enumName: 'UserRole',
  })
  role: UserRole;

  @ApiProperty({
    example: ['user:read'],
    type: [String],
    description: 'Permisos efectivos del usuario (rol + permisos explícitos, sin duplicados)',
  })
  permissions: string[];

  @ApiProperty({
    example: '/uploads/avatars/507f1f77bcf86cd799439011-1700000000000.png',
    description: 'URL pública de la foto de perfil (undefined si nunca cargó una)',
    required: false,
    nullable: true,
  })
  avatarUrl?: string;

  @ApiProperty({
    example: 7,
    description: 'Códigos de recuperación del segundo factor aún sin consumir (0 si el segundo factor no está activo)',
  })
  recoveryCodesRemaining: number;

  @ApiProperty({
    example: true,
    description: 'Indica si el segundo factor está activo para la cuenta',
  })
  twoFactorEnabled: boolean;

  constructor(user: User, avatarUrl?: string, recoveryCodesRemaining = 0) {
    this.id = user.id;
    this.name = user.name;
    this.lastName = user.lastName;
    this.email = user.email;
    this.role = user.role;
    this.permissions = user.permissions;
    this.avatarUrl = avatarUrl ?? user.avatarUrl;
    this.recoveryCodesRemaining = recoveryCodesRemaining;
    this.twoFactorEnabled = user.twoFactorEnabled === true;
  }

  static of(user: User, avatarUrl?: string, recoveryCodesRemaining?: number): MeResponseDTO {
    return new MeResponseDTO(user, avatarUrl, recoveryCodesRemaining);
  }
}
