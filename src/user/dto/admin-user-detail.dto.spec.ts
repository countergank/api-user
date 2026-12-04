import { User, UserRole } from '../entities/user.entity';
import { AdminUserDetailDTO } from './admin-user-detail.dto';

describe(AdminUserDetailDTO.name, () => {
  const input = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    name: 'Juan',
    lastName: 'Pérez',
    email: 'juan@example.com',
    userName: 'juanperez',
    role: UserRole.USER,
    isActive: true,
    permissions: ['user:read'],
    twoFactorEnabled: true,
    // Never serialized by this DTO.
    password: 'hashed-secret',
    twoFactorSecret: 'v1:ciphertext',
    recoveryCodeHashes: ['hash-1'],
  } as unknown as User;

  it('exposes the second-factor state of the user (#570 S4)', () => {
    expect(AdminUserDetailDTO.ofDetail(input, ['user:read']).twoFactorEnabled).toBe(true);
    expect(
      AdminUserDetailDTO.ofDetail({ ...input, twoFactorEnabled: false } as unknown as User, ['user:read'])
        .twoFactorEnabled,
    ).toBe(false);
  });

  it('never serializes the factor material', () => {
    const result = AdminUserDetailDTO.ofDetail(input, ['user:read']);

    expect(result).not.toHaveProperty('twoFactorSecret');
    expect(result).not.toHaveProperty('recoveryCodeHashes');
    expect(result).not.toHaveProperty('password');
  });
});
