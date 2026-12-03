import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { PaginatedResponseDTO } from '../../common/dto/paginated-response.dto';
import { DomainError } from '../../common/errors/domain.error';
import { EncodeService } from '../../encode/encode.service';
import { Role } from '../../rbac/entities/role.entity';
import { Permission } from '../../rbac/entities/permission.entity';
import { Mock } from '../../test-utils';
import { PaginationQueryDTO } from '../dto/pagination-query.dto';
import { User, UserRole } from '../entities/user.entity';
import { CreateUserDTOMock } from '../mocks/create-user-dto.mock';
import { UpdateUserDTOMock } from '../mocks/update-user-dto.mock';
import { UserMock } from '../mocks/user.mock';
import { UserRepository } from '../repository/user.repository';
import { PROFILE_PHOTO_STORAGE } from '../storage/profile-photo-storage';
import { ProfilePhotoUrlResolver } from '../storage/profile-photo-url.resolver';
import { hashEmailChangeCode } from './email-change-code';
import { UserService } from './user.service';

describe(UserService.name, () => {
  let service: UserService;
  let encodeService: { compare: jest.Mock; hash: jest.Mock };

  const mockEventEmitter = {
    emit: jest.fn(),
  };

  const userRepository = {
    existsByName: jest.fn(),
    existsByEmail: jest.fn(),
    existsByEmailExcludingSelf: jest.fn(),
    existsByNameExcludingSelf: jest.fn(),
    create: jest.fn(),
    createWithRole: jest.fn(),
    findById: jest.fn(),
    findByEmail: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn(),
    unsetFields: jest.fn(),
    bumpSessionEpoch: jest.fn(),
    softDelete: jest.fn(),
    findPaginated: jest.fn(),
    findIdsByRole: jest.fn(),
    restoreRecoveryCode: jest.fn(),
  };

  const mockStorage = {
    save: jest.fn<Promise<string>, [string, Buffer, string]>(),
    delete: jest.fn<Promise<void>, [string]>(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue({
      withTransaction: jest.fn((cb) => cb()),
      endSession: jest.fn(),
    }),
  };

  const permissionModel = {
    find: jest.fn(),
  };

  const roleModel = {
    findOne: jest.fn(),
  };

  /** Makes the role lookup answer a role document with exactly these permission ids. */
  const mockRole = (permissionIds: string[] | null): void => {
    roleModel.findOne.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(permissionIds === null ? null : { permissionIds }) }),
    });
  };

  /** Makes the permission catalog answer with exactly these names. */
  const mockCatalog = (names: string[]): void => {
    permissionModel.find.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(names.map((name) => ({ name }))) }),
    });
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        UserRepository,
        ProfilePhotoUrlResolver,
        { provide: PROFILE_PHOTO_STORAGE, useValue: mockStorage },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    })
      .overrideProvider(UserRepository)
      .useValue(userRepository)
      .useMocker((token) => {
        if (token === getConnectionToken()) return mockConnection;
        if (token === EventEmitter2) return mockEventEmitter;
        if (token === getModelToken(Permission.name)) return permissionModel;
        if (token === getModelToken(Role.name)) return roleModel;
        if (typeof token === 'function') return Mock(token);
      })
      .compile();

    service = module.get<UserService>(UserService);
    encodeService = module.get<EncodeService>(EncodeService) as unknown as {
      compare: jest.Mock;
      hash: jest.Mock;
    };
  });

  it(`${UserService.name} should be defined`, () => {
    expect(service).toBeDefined();
  });

  describe(`${UserService.name}.${UserService.prototype.create.name}`, () => {
    const createDto = new CreateUserDTOMock();
    const user = Object.assign(new UserMock(), { _id: { toString: () => '507f1f77bcf86cd799439011' } });
    it(`should be create a ${User.name}`, async () => {
      jest.spyOn(userRepository, 'existsByName').mockResolvedValue(false);
      jest.spyOn(userRepository, 'existsByEmail').mockResolvedValue(false);
      jest.spyOn(userRepository, 'create').mockResolvedValue(user);
      await expect(service.create(createDto)).resolves.toBeInstanceOf(User);
    });
    it(`should throw DomainError when email already exists`, async () => {
      jest.spyOn(userRepository, 'existsByName').mockResolvedValue(false);
      jest.spyOn(userRepository, 'existsByEmail').mockResolvedValue(true);
      await expect(service.create(createDto)).rejects.toBeInstanceOf(DomainError);
      await expect(service.create(createDto)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'ENTITY_EMAIL_ALREADY_EXISTS' }),
      });
    });
    it(`should throw DomainError when username already exists`, async () => {
      jest.spyOn(userRepository, 'existsByName').mockResolvedValue(true);
      jest.spyOn(userRepository, 'existsByEmail').mockResolvedValue(false);
      await expect(service.create(createDto)).rejects.toBeInstanceOf(DomainError);
      await expect(service.create(createDto)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'ENTITY_NAME_ALREADY_EXISTS' }),
      });
    });
  });

  describe(`${UserService.name}.${UserService.prototype.findAll.name}`, () => {
    const user = new UserMock();
    it(`should be return a array of ${User.name}`, async () => {
      jest.spyOn(userRepository, 'findAll').mockResolvedValue([user]);
      await expect(service.findAll()).resolves.toBeInstanceOf(Array<User>);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.findById.name}`, () => {
    const user = new UserMock();
    it(`should be return a ${User.name} by Id`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      await expect(service.findById(user.id)).resolves.toBeInstanceOf(User);
    });
    it(`should throw DomainError when user not found`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(undefined);
      await expect(service.findById(user.id)).rejects.toBeInstanceOf(DomainError);
      await expect(service.findById(user.id)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
    });
  });

  describe(`${UserService.name}.${UserService.prototype.updateUser.name}`, () => {
    const user = new UserMock();
    const updateDto = new UpdateUserDTOMock();

    it(`should update a ${User.name} with partial payload`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);
      await expect(service.updateUser(user.id, updateDto)).resolves.toBeInstanceOf(User);
    });

    it(`should throw DomainError when user not found`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(null);
      await expect(service.updateUser('nonexistent-id', updateDto)).rejects.toBeInstanceOf(DomainError);
      await expect(service.updateUser('nonexistent-id', updateDto)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
    });

    it(`should throw DomainError when email conflicts with another user`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'existsByEmailExcludingSelf').mockResolvedValue(true);
      await expect(service.updateUser(user.id, { email: 'other@example.com' })).rejects.toBeInstanceOf(DomainError);
      await expect(service.updateUser(user.id, { email: 'other@example.com' })).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'ENTITY_EMAIL_ALREADY_EXISTS' }),
      });
    });

    it(`should throw DomainError when userName conflicts with another user`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'existsByNameExcludingSelf').mockResolvedValue(true);
      await expect(service.updateUser(user.id, { userName: 'otheruser' })).rejects.toBeInstanceOf(DomainError);
      await expect(service.updateUser(user.id, { userName: 'otheruser' })).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'ENTITY_NAME_ALREADY_EXISTS' }),
      });
    });

    it(`should allow updating email to same value (self-exclusion)`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'existsByEmailExcludingSelf').mockResolvedValue(false);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);
      await expect(service.updateUser(user.id, { email: user.email })).resolves.toBeInstanceOf(User);
    });

    it(`should allow updating userName to same value (self-exclusion)`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'existsByNameExcludingSelf').mockResolvedValue(false);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);
      await expect(service.updateUser(user.id, { userName: user.userName })).resolves.toBeInstanceOf(User);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.deleteUser.name}`, () => {
    const user = new UserMock();

    it(`should soft-delete an active user`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'softDelete').mockResolvedValue({ ...user, isActive: false, deletedAt: new Date() });
      const result = await service.deleteUser(user.id);
      expect(result).toEqual({ userId: user.id });
      expect(userRepository.softDelete).toHaveBeenCalledWith(user.id);
    });

    it(`should return idempotent success on already-deleted user`, async () => {
      jest.clearAllMocks();
      const deletedUser = { ...user, deletedAt: new Date(), isActive: false };
      jest.spyOn(userRepository, 'findById').mockResolvedValue(deletedUser);
      const result = await service.deleteUser(user.id);
      expect(result).toEqual({ userId: user.id });
      expect(userRepository.softDelete).not.toHaveBeenCalled();
    });

    it(`should throw DomainError when user not found`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(null);
      await expect(service.deleteUser('nonexistent-id')).rejects.toBeInstanceOf(DomainError);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.toggleActiveUser.name}`, () => {
    const user = new UserMock();

    it(`should deactivate an active user`, async () => {
      const activeUser = { ...user, isActive: true };
      jest.spyOn(userRepository, 'findById').mockResolvedValue(activeUser);
      jest.spyOn(userRepository, 'update').mockResolvedValue({ ...activeUser, isActive: false });
      const result = await service.toggleActiveUser(user.id);
      expect(userRepository.update).toHaveBeenCalledWith(user.id, { isActive: false });
      expect(result.isActive).toBe(false);
    });

    it(`should activate an inactive user`, async () => {
      const inactiveUser = { ...user, isActive: false };
      jest.spyOn(userRepository, 'findById').mockResolvedValue(inactiveUser);
      jest.spyOn(userRepository, 'update').mockResolvedValue({ ...inactiveUser, isActive: true });
      const result = await service.toggleActiveUser(user.id);
      expect(userRepository.update).toHaveBeenCalledWith(user.id, { isActive: true });
      expect(result.isActive).toBe(true);
    });

    it(`should throw DomainError when user is soft-deleted`, async () => {
      const deletedUser = { ...user, deletedAt: new Date(), isActive: false };
      jest.spyOn(userRepository, 'findById').mockResolvedValue(deletedUser);
      await expect(service.toggleActiveUser(user.id)).rejects.toBeInstanceOf(DomainError);
    });

    it(`should throw DomainError when user not found`, async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(null);
      await expect(service.toggleActiveUser('nonexistent-id')).rejects.toBeInstanceOf(DomainError);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.findPaginated.name}`, () => {
    it('should delegate to repository and return paginated envelope', async () => {
      const user = new UserMock();
      const filters: PaginationQueryDTO = { page: 1, limit: 20, sortBy: 'createdAt', sortOrder: 'desc' };

      jest.spyOn(userRepository, 'findPaginated').mockResolvedValue({ users: [user], total: 1 });

      const result = await service.findPaginated(filters);

      expect(userRepository.findPaginated).toHaveBeenCalledWith(filters);
      expect(result).toBeInstanceOf(PaginatedResponseDTO);
      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(20);
      expect(result.totalPages).toBe(1);
    });

    it('resolves each user avatarUrl through the profile photo resolver (issue #548)', async () => {
      const withPhoto = Object.assign(new UserMock(), {
        avatarUrl: 'avatar/507f1f77bcf86cd799439011-1700000000000.png',
      });
      const withoutPhoto = new UserMock();
      jest
        .spyOn(userRepository, 'findPaginated')
        .mockResolvedValue({ users: [withPhoto, withoutPhoto], total: 2 });

      const result = await service.findPaginated({ page: 1, limit: 20 });

      expect(result.data[0].avatarUrl).toBe(
        '/uploads/avatars/507f1f77bcf86cd799439011-1700000000000.png',
      );
      expect(result.data[1].avatarUrl).toBeUndefined();
    });

    it('should calculate totalPages correctly', async () => {
      const filters: PaginationQueryDTO = { page: 2, limit: 10, sortBy: 'createdAt', sortOrder: 'desc' };

      jest.spyOn(userRepository, 'findPaginated').mockResolvedValue({ users: [], total: 50 });

      const result = await service.findPaginated(filters);

      expect(result.totalPages).toBe(5);
      expect(result.page).toBe(2);
      expect(result.limit).toBe(10);
    });

    it('defaults page and limit when the filter omits them', async () => {
      jest.spyOn(userRepository, 'findPaginated').mockResolvedValue({ users: [], total: 41 });

      const result = await service.findPaginated({});

      expect(result.page).toBe(1);
      expect(result.limit).toBe(20);
      expect(result.totalPages).toBe(3);
      expect(Number.isNaN(result.totalPages)).toBe(false);
    });

    it('should handle empty results', async () => {
      const filters: PaginationQueryDTO = { page: 1, limit: 20, sortBy: 'createdAt', sortOrder: 'desc' };

      jest.spyOn(userRepository, 'findPaginated').mockResolvedValue({ users: [], total: 0 });

      const result = await service.findPaginated(filters);

      expect(result.data).toEqual([]);
      expect(result.total).toBe(0);
      expect(result.totalPages).toBe(0);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.requestEmailChange.name}`, () => {
    const user = new UserMock();

    /** Issues a code for `user` and returns it, with the code state staged on the document. */
    const issueCode = async (): Promise<string> => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);
      const { code } = await service.requestEmailChangeCode(user.id);
      Object.assign(user, {
        emailChangeCodeHash: hashEmailChangeCode(code, user.id),
        emailChangeCodeExpires: new Date(Date.now() + 60 * 1000),
        emailChangeCodeAttempts: 0,
      });
      return code;
    };

    beforeEach(() => {
      jest.clearAllMocks();
      user.email = 'current@example.com';
      (user as unknown as Record<string, unknown>).id = 'user-1';
    });

    it('should throw DomainError when target email already exists', async () => {
      const code = await issueCode();
      jest.spyOn(userRepository, 'findByEmail').mockResolvedValue(user);
      jest.spyOn(userRepository, 'unsetFields').mockResolvedValue(user);

      await expect(service.requestEmailChange(user.id, { email: 'taken@example.com', code })).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'EMAIL_ALREADY_EXISTS' }),
      });
    });

    it('should request an email change when target email is free', async () => {
      const code = await issueCode();
      jest.spyOn(userRepository, 'findByEmail').mockResolvedValue(null);
      jest.spyOn(userRepository, 'unsetFields').mockResolvedValue(user);

      const result = await service.requestEmailChange(user.id, { email: 'new@example.com', code });

      expect(result.user).toBe(user);
      expect(result.token).toBeDefined();
      const updateCall = userRepository.update.mock.calls.find(
        ([id, data]) => id === user.id && (data as Record<string, unknown>).pendingEmail,
      ) as unknown as [string, Record<string, unknown>];
      expect(updateCall[1]).toMatchObject({ emailChangeInitiatedBy: 'self' });
    });

    it('should reject the current email with 400 without spending the code (S7)', async () => {
      const code = await issueCode();
      const unsetSpy = jest.spyOn(userRepository, 'unsetFields').mockResolvedValue(user);

      await expect(service.requestEmailChange(user.id, { email: user.email, code })).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'VALIDATION_ERROR' }),
      });

      expect(unsetSpy).not.toHaveBeenCalled();
    });
  });

  describe(`${UserService.name}.${UserService.prototype.adminRequestEmailChange.name}`, () => {
    const user = new UserMock();
    const adminId = 'admin-1';

    beforeEach(() => {
      jest.clearAllMocks();
      user.email = 'current@example.com';
      (user as unknown as Record<string, unknown>).id = 'user-1';
    });

    it('should set pendingEmail state and mark the admin initiator', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'findByEmail').mockResolvedValue(null);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);

      const result = await service.adminRequestEmailChange(user.id, 'new@example.com', adminId);

      expect(result.user).toBe(user);
      expect(result.token).toBeDefined();
      const updateCall = userRepository.update.mock.calls.find(
        ([id]) => id === user.id,
      ) as unknown as [string, Record<string, unknown>];
      expect(updateCall[1]).toMatchObject({
        pendingEmail: 'new@example.com',
        emailChangeInitiatedBy: adminId,
      });
      expect(updateCall[1].pendingEmailToken).toEqual(expect.any(String));
      expect(updateCall[1].pendingEmailExpires).toEqual(expect.any(Date));
    });

    it('should reject the current email with 400 (S7 parity)', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);

      await expect(
        service.adminRequestEmailChange(user.id, user.email, adminId),
      ).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'VALIDATION_ERROR' }),
      });

      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('should throw DomainError when the target email is taken (S5)', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'findByEmail').mockResolvedValue(user);

      await expect(
        service.adminRequestEmailChange(user.id, 'taken@example.com', adminId),
      ).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'EMAIL_ALREADY_EXISTS' }),
      });

      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('should throw USER_NOT_FOUND for an unknown id (S5)', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(null);

      await expect(
        service.adminRequestEmailChange('missing-id', 'new@example.com', adminId),
      ).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
    });

    it('should replace an in-flight self-service change with the admin-initiated one', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(user, { pendingEmail: 'old-pending@example.com' }),
      );
      jest.spyOn(userRepository, 'findByEmail').mockResolvedValue(null);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);

      const result = await service.adminRequestEmailChange(user.id, 'new@example.com', adminId);

      const updateCall = userRepository.update.mock.calls.find(
        ([id]) => id === user.id,
      ) as unknown as [string, Record<string, unknown>];
      expect(updateCall[1]).toMatchObject({ pendingEmail: 'new@example.com' });
      expect(result.token).toEqual(expect.any(String));
    });
  });

  describe(`${UserService.name}.${UserService.prototype.adminCancelEmailChange.name}`, () => {
    const user = new UserMock();
    const adminId = 'admin-1';

    beforeEach(() => {
      jest.clearAllMocks();
      user.email = 'current@example.com';
      user.pendingEmail = undefined;
      user.pendingEmailToken = undefined;
      user.emailChangeInitiatedBy = undefined;
      (user as unknown as Record<string, unknown>).id = 'user-1';
    });

    it('should clear the pending change state when one is in flight', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(user, {
          pendingEmail: 'new@example.com',
          pendingEmailToken: 'token-1',
          emailChangeInitiatedBy: adminId,
        }),
      );
      jest.spyOn(userRepository, 'unsetFields').mockResolvedValue(user);

      await service.adminCancelEmailChange(user.id, adminId);

      expect(userRepository.unsetFields).toHaveBeenCalledWith(
        user.id,
        ['pendingEmail', 'pendingEmailToken', 'pendingEmailExpires', 'emailChangeInitiatedBy'],
        undefined,
      );
    });

    it('should be idempotent when no change is pending', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);

      await expect(service.adminCancelEmailChange(user.id, adminId)).resolves.toBeUndefined();

      expect(userRepository.unsetFields).not.toHaveBeenCalled();
    });

    it('should throw USER_NOT_FOUND for an unknown id', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(null);

      await expect(service.adminCancelEmailChange('missing-id', adminId)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
    });
  });

  describe(`${UserService.name}.${UserService.prototype.createWithRole.name}`, () => {
    const baseData = {
      email: 'admin-created@example.com',
      userName: 'admin-created',
      password: 'SecurePass123@',
      name: 'Admin',
      lastName: 'Created',
      role: UserRole.USER,
      isActive: true,
    };

    beforeEach(() => {
      jest.clearAllMocks();
      userRepository.existsByName.mockResolvedValue(false);
      userRepository.existsByEmail.mockResolvedValue(false);
      userRepository.createWithRole.mockImplementation(async (data) =>
        Object.assign(new UserMock(), { _id: { toString: () => 'created-user-id' } }, data),
      );
    });

    it('persists the permissions it receives (S2, S4)', async () => {
      await service.createWithRole({ ...baseData, permissions: ['user:read', 'audit:read'] });

      expect(userRepository.createWithRole).toHaveBeenCalledWith(
        expect.objectContaining({ permissions: ['user:read', 'audit:read'] }),
      );
    });

    it('keeps the current behaviour when no permissions are given (S3, S6)', async () => {
      await service.createWithRole({ ...baseData, permissions: [] });

      expect(userRepository.createWithRole).toHaveBeenCalledWith(expect.objectContaining({ permissions: [] }));
    });
  });

  describe(`${UserService.name}.${UserService.prototype.assertPermissionsAssignable.name}`, () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('returns the catalog-validated permissions (S2)', async () => {
      mockCatalog(['user:read', 'audit:read']);

      await expect(service.assertPermissionsAssignable(['user:read', 'audit:read'])).resolves.toEqual([
        'user:read',
        'audit:read',
      ]);
    });

    it('deduplicates repeated permissions preserving order (S11)', async () => {
      mockCatalog(['user:read', 'audit:read']);

      await expect(service.assertPermissionsAssignable(['user:read', 'audit:read', 'user:read'])).resolves.toEqual([
        'user:read',
        'audit:read',
      ]);
    });

    it('rejects a permission missing from the catalog with VALIDATION_ERROR (S5)', async () => {
      mockCatalog(['user:read']);

      await expect(service.assertPermissionsAssignable(['user:read', 'ghost:read'])).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'VALIDATION_ERROR' }),
      });
    });

    it('rejects the wildcard as an explicit permission (S10)', async () => {
      mockCatalog(['user:read']);

      await expect(service.assertPermissionsAssignable(['*'])).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'VALIDATION_ERROR' }),
      });
    });

    it('answers an empty list without querying the catalog (S3)', async () => {
      await expect(service.assertPermissionsAssignable([])).resolves.toEqual([]);

      expect(permissionModel.find).not.toHaveBeenCalled();
    });
  });

  describe(`${UserService.name}.${UserService.prototype.changePassword.name}`, () => {
    const user = new UserMock();

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should fetch user with includePassword option for transient password validation', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);
      jest.spyOn(userRepository, 'bumpSessionEpoch').mockResolvedValue(user);
      encodeService.compare.mockResolvedValue(true);
      encodeService.hash.mockResolvedValue('hashed-value');

      await service.changePassword(user.id, 'current-pass', 'new-pass');

      expect(userRepository.findById).toHaveBeenCalledWith(user.id, { includePassword: true });
      expect(userRepository.update).toHaveBeenCalledWith(user.id, { password: 'hashed-value' }, expect.anything());
    });

    it('should throw CURRENT_PASSWORD_INCORRECT and not update when current password is invalid', async () => {
      const userWithPassword = Object.assign(new UserMock(), { password: 'stored-hash' });
      jest.spyOn(userRepository, 'findById').mockResolvedValue(userWithPassword);
      encodeService.compare.mockResolvedValue(false);

      await expect(service.changePassword(user.id, 'wrong-pass', 'new-pass')).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'CURRENT_PASSWORD_INCORRECT' }),
      });
      expect(userRepository.update).not.toHaveBeenCalled();
      expect(encodeService.hash).not.toHaveBeenCalled();
    });

    it('should update with hashed new password (never plaintext)', async () => {
      const userWithPassword = Object.assign(new UserMock(), { password: 'stored-hash' });
      jest.spyOn(userRepository, 'findById').mockResolvedValue(userWithPassword);
      jest.spyOn(userRepository, 'bumpSessionEpoch').mockResolvedValue(userWithPassword);
      encodeService.compare.mockResolvedValue(true);
      encodeService.hash.mockResolvedValue('hashed-new-password');

      await service.changePassword(user.id, 'current-pass', 'plain-new-password');

      expect(encodeService.hash).toHaveBeenCalledWith('plain-new-password');
      expect(userRepository.update).toHaveBeenCalledWith(
        user.id,
        { password: 'hashed-new-password' },
        expect.anything(),
      );
    });
  });

  describe(`${UserService.name}.${UserService.prototype.restoreRecoveryCode.name}`, () => {
    const user = new UserMock();

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('re-adds the given hash once and invalidates the user cache', async () => {
      jest.spyOn(userRepository, 'restoreRecoveryCode').mockResolvedValue(user);

      await service.restoreRecoveryCode(user.id, 'hash-a');

      expect(userRepository.restoreRecoveryCode).toHaveBeenCalledWith(user.id, 'hash-a');
      expect(mockEventEmitter.emit).toHaveBeenCalledWith('cache.invalidate.user', {
        pattern: `cache:user:${user.id}`,
      });
    });

    it('throws USER_NOT_FOUND when the document does not exist', async () => {
      jest.spyOn(userRepository, 'restoreRecoveryCode').mockResolvedValue(null);

      await expect(service.restoreRecoveryCode(user.id, 'hash-a')).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
    });
  });

  describe('Cache invalidation (PERF-12 reactive events)', () => {
    const expectUserInvalidation = (userId: string) => {
      expect(mockEventEmitter.emit).toHaveBeenCalledWith('cache.invalidate.user', {
        pattern: `cache:user:${userId}`,
      });
    };

    it('should emit the user invalidation event after create', async () => {
      const createDto = new CreateUserDTOMock();
      const user = Object.assign(new UserMock(), { _id: { toString: () => '507f1f77bcf86cd799439011' } });
      jest.spyOn(userRepository, 'existsByName').mockResolvedValue(false);
      jest.spyOn(userRepository, 'existsByEmail').mockResolvedValue(false);
      jest.spyOn(userRepository, 'create').mockResolvedValue(user);

      await service.create(createDto);

      expectUserInvalidation('507f1f77bcf86cd799439011');
    });

    it('should emit the user invalidation event after updateUser', async () => {
      const user = new UserMock();
      const updateDto = new UpdateUserDTOMock();
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);

      await service.updateUser(user.id, updateDto);

      expectUserInvalidation(user.id);
    });

    it('should emit the user invalidation event after deleteUser', async () => {
      const user = new UserMock();
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'softDelete').mockResolvedValue({ ...user, isActive: false, deletedAt: new Date() });

      await service.deleteUser(user.id);

      expectUserInvalidation(user.id);
    });

    it('should emit the user invalidation event after toggleActiveUser', async () => {
      const user = new UserMock();
      const activeUser = { ...user, isActive: true };
      jest.spyOn(userRepository, 'findById').mockResolvedValue(activeUser);
      jest.spyOn(userRepository, 'update').mockResolvedValue({ ...activeUser, isActive: false });

      await service.toggleActiveUser(user.id);

      expectUserInvalidation(user.id);
    });

    it('should emit the user invalidation event after unlockUser', async () => {
      const user = new UserMock();
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);

      await service.unlockUser(user.id);

      expectUserInvalidation(user.id);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.invalidateAllUserCaches.name}`, () => {
    it('should emit a wildcard user invalidation event (PERF-12)', async () => {
      service.invalidateAllUserCaches();

      expect(mockEventEmitter.emit).toHaveBeenCalledWith('cache.invalidate.user', {
        pattern: 'cache:user:*',
      });
    });
  });

  describe(`${UserService.name}.${UserService.prototype.getEffectivePermissions.name} (issue #536)`, () => {
    it('merges role permissions with the explicit grants, deduplicated', async () => {
      mockRole(['user:read', 'user:update']);
      const user = new UserMock();
      user.role = UserRole.USER;
      user.permissions = ['user:update', 'audit:read'];

      await expect(service.getEffectivePermissions(user)).resolves.toEqual([
        'user:read',
        'user:update',
        'audit:read',
      ]);
    });

    it('returns an empty list for a user whose role has no permissions', async () => {
      mockRole([]);
      const user = new UserMock();
      user.role = UserRole.VIEWER;
      user.permissions = [];

      await expect(service.getEffectivePermissions(user)).resolves.toEqual([]);
    });

    it('returns only the explicit grants when the role is unknown', async () => {
      mockRole(null);
      const user = new UserMock();
      user.role = UserRole.USER;
      user.permissions = ['user:read'];

      await expect(service.getEffectivePermissions(user)).resolves.toEqual(['user:read']);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.adminResendVerification.name} (issue #533)`, () => {
    const user = Object.assign(new UserMock(), { id: 'user-1' } as unknown as Record<string, unknown>);

    beforeEach(() => {
      jest.clearAllMocks();
      user.email = 'pending@example.com';
      user.name = 'Pending';
      user.emailVerificationToken = 'existing-token';
    });

    it('regenerates the verification token and expiry via update, then emits RESEND_VERIFICATION', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);

      await service.adminResendVerification(user.id, 'es');

      expect(userRepository.update).toHaveBeenCalledWith(
        user.id,
        expect.objectContaining({
          emailVerificationToken: expect.any(String),
          emailVerificationExpires: expect.any(Date),
        }),
        undefined,
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'auth.resend-verification',
        expect.objectContaining({
          userId: user.id,
          email: user.email,
          name: user.name,
          verificationToken: expect.any(String),
          lang: 'es',
        }),
      );
    });

    it('throws VALIDATION_ERROR for an already verified user and emits nothing', async () => {
      const verifiedUser = Object.assign(new UserMock(), { id: 'user-2' } as unknown as Record<string, unknown>, {
        email: 'verified@example.com',
      });
      verifiedUser.emailVerificationToken = undefined;
      jest.spyOn(userRepository, 'findById').mockResolvedValue(verifiedUser);
      const updateSpy = jest.spyOn(userRepository, 'update');

      await expect(service.adminResendVerification(verifiedUser.id)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'VALIDATION_ERROR' }),
      });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('propagates USER_NOT_FOUND for an unknown id', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(undefined);

      await expect(service.adminResendVerification('nonexistent-id')).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe(`${UserService.name}.${UserService.prototype.adminResetPassword.name} (issue #533)`, () => {
    const user = Object.assign(new UserMock(), { id: 'user-3' } as unknown as Record<string, unknown>);

    beforeEach(() => {
      jest.clearAllMocks();
      user.email = 'forgotten@example.com';
      user.name = 'Forgotten';
    });

    it('sets the reset token and expiry via update, then emits FORGOT_PASSWORD', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(user);

      await service.adminResetPassword(user.id, 'en');

      expect(userRepository.update).toHaveBeenCalledWith(
        user.id,
        expect.objectContaining({
          resetPasswordToken: expect.any(String),
          resetPasswordExpires: expect.any(Date),
        }),
        undefined,
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'auth.forgot-password',
        expect.objectContaining({
          userId: user.id,
          email: user.email,
          name: user.name,
          resetToken: expect.any(String),
          lang: 'en',
        }),
      );
    });

    it('propagates USER_NOT_FOUND for an unknown id', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(undefined);

      await expect(service.adminResetPassword('nonexistent-id')).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe(`${UserService.name}.${UserService.prototype.findIdsByRole.name}`, () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should return the ids of every user holding the role (S17)', async () => {
      jest.spyOn(userRepository, 'findIdsByRole').mockResolvedValue(['id-1', 'id-2']);

      await expect(service.findIdsByRole(UserRole.USER)).resolves.toEqual(['id-1', 'id-2']);
      expect(userRepository.findIdsByRole).toHaveBeenCalledWith(UserRole.USER);
    });

    it('should return an empty list when no user holds the role (S17)', async () => {
      jest.spyOn(userRepository, 'findIdsByRole').mockResolvedValue([]);

      await expect(service.findIdsByRole(UserRole.VIEWER)).resolves.toEqual([]);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.updateProfilePhoto.name}`, () => {
    const PNG = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0x00, 0x00, 0x00, 0x0d]),
      Buffer.from('IHDR', 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00]),
    ]);
    const JPEG = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.from('JFIF', 'ascii'),
      Buffer.from([0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    ]);
    const WEBP = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x1e, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'ascii'),
      Buffer.from('VP8 ', 'ascii'),
      Buffer.from([0x10, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a]),
    ]);
    const GIF = Buffer.concat([
      Buffer.from('GIF89a', 'ascii'),
      Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]),
    ]);
    const NEW_URL = '/uploads/avatars/user-1-1700000000000.png';

    const user = Object.assign(new UserMock(), { id: 'user-1' });

    const photoFile = (buffer: Buffer, size?: number) => ({
      buffer,
      size: size ?? buffer.length,
      mimetype: 'application/octet-stream',
      originalName: 'photo.bin',
    });

    beforeEach(() => {
      jest.clearAllMocks();
      mockStorage.save.mockResolvedValue(NEW_URL);
      mockStorage.delete.mockResolvedValue(undefined);
      jest.spyOn(userRepository, 'findById').mockResolvedValue(user);
      jest.spyOn(userRepository, 'update').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: NEW_URL }),
      );
    });

    it('stores a valid photo and persists the served URL (S4, S6)', async () => {
      const result = await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(mockStorage.save).toHaveBeenCalledWith(user.id, PNG, 'png');
      expect(userRepository.update).toHaveBeenCalledWith(user.id, { avatarUrl: NEW_URL });
      expect(result).toMatchObject({ avatarUrl: NEW_URL });
    });

    it.each([
      ['jpeg', JPEG, 'jpg'],
      ['webp', WEBP, 'webp'],
    ])('accepts %s by magic bytes, not by client mimetype (S2)', async (_name, buffer, ext) => {
      await service.updateProfilePhoto(user.id, photoFile(buffer));

      expect(mockStorage.save).toHaveBeenCalledWith(user.id, buffer, ext);
    });

    it('rejects a disallowed format with a typed 400 error and does not mutate the user (S2, S6)', async () => {
      await expect(service.updateProfilePhoto(user.id, photoFile(GIF))).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'INVALID_PROFILE_PHOTO_FORMAT', code: 'UA-USR-005', statusCode: 400 }),
      });
      expect(mockStorage.save).not.toHaveBeenCalled();
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('rejects a file over the size limit and does not mutate the user (S3)', async () => {
      const oversized = photoFile(PNG, 2 * 1024 * 1024 + 1);

      await expect(service.updateProfilePhoto(user.id, oversized)).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'PROFILE_PHOTO_TOO_LARGE', code: 'UA-USR-006' }),
      });
      expect(mockStorage.save).not.toHaveBeenCalled();
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('invalidates the cached user document after a photo update (PERF-12)', async () => {
      await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(mockEventEmitter.emit).toHaveBeenCalledWith('cache.invalidate.user', {
        pattern: `cache:user:${user.id}`,
      });
    });

    it('a throwing cache invalidation does not fail the update nor trigger orphan cleanup (R3-update-invalidate-throw)', async () => {
      mockEventEmitter.emit.mockImplementationOnce(() => {
        throw new Error('emit boom');
      });
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

      const result = await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(result).toMatchObject({ avatarUrl: '/uploads/avatars/user-1-1700000000000.png' });
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to invalidate user cache'));
    });

    it('replacing the photo deletes the previously referenced file (S5)', async () => {
      const OLD_URL = '/uploads/avatars/user-1-old.png';
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: OLD_URL }),
      );

      await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(mockStorage.delete).toHaveBeenCalledWith(OLD_URL);
      expect(userRepository.update).toHaveBeenCalledWith(user.id, { avatarUrl: NEW_URL });
    });

    it('a storage failure aborts the update and removes the orphan file (S6)', async () => {
      mockStorage.save.mockRejectedValueOnce(new Error('disk full'));

      await expect(service.updateProfilePhoto(user.id, photoFile(PNG))).rejects.toBeInstanceOf(
        DomainError,
      );
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('a failed replacement keeps the previously referenced file intact (R1-001, R3, R4)', async () => {
      const OLD_URL = '/uploads/avatars/user-1-old.png';
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: OLD_URL }),
      );
      mockStorage.save.mockRejectedValueOnce(new Error('disk full'));

      await expect(service.updateProfilePhoto(user.id, photoFile(PNG))).rejects.toBeInstanceOf(
        DomainError,
      );
      expect(mockStorage.delete).not.toHaveBeenCalledWith(OLD_URL);
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('a failed cleanup of the replaced file keeps the committed new reference (R4-avatar-cleanup-after-commit)', async () => {
      const OLD_URL = '/uploads/avatars/user-1-old.png';
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: OLD_URL }),
      );
      mockStorage.delete.mockRejectedValueOnce(new Error('EACCES'));

      const result = await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(result).toMatchObject({ avatarUrl: NEW_URL });
      expect(mockStorage.delete).toHaveBeenCalledWith(OLD_URL);
      expect(mockStorage.delete).not.toHaveBeenCalledWith(NEW_URL);
    });

    it('logs a warning when the replaced object cannot be removed but still succeeds (S7)', async () => {
      const OLD_URL = '/uploads/avatars/user-1-old.png';
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: OLD_URL }),
      );
      mockStorage.delete.mockRejectedValueOnce(new Error('EACCES'));
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

      const result = await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(result).toMatchObject({ avatarUrl: NEW_URL });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to remove replaced photo'));
    });

    it('stores the object key and resolves the public URL in the response (#546 S3)', async () => {
      const KEY = 'avatar/user-1-1700000000001.png';
      mockStorage.save.mockResolvedValue(KEY);
      jest.spyOn(userRepository, 'update').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: KEY }),
      );

      const result = await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(userRepository.update).toHaveBeenCalledWith(user.id, { avatarUrl: KEY });
      expect(result).toMatchObject({ avatarUrl: '/uploads/avatars/user-1-1700000000001.png' });
    });

    it('replacing a keyed photo deletes the previous object key after committing (#546 S5.3)', async () => {
      const OLD_KEY = 'avatar/user-1-1699999999999.png';
      const NEW_KEY = 'avatar/user-1-1700000000002.png';
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: OLD_KEY }),
      );
      mockStorage.save.mockResolvedValue(NEW_KEY);
      jest.spyOn(userRepository, 'update').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id, avatarUrl: NEW_KEY }),
      );

      await service.updateProfilePhoto(user.id, photoFile(PNG));

      expect(userRepository.update).toHaveBeenCalledWith(user.id, { avatarUrl: NEW_KEY });
      expect(mockStorage.delete).toHaveBeenCalledWith(OLD_KEY);
    });
  });

  describe(`${UserService.name}.${UserService.prototype.deleteProfilePhoto.name}`, () => {
    const PHOTO_KEY = 'avatar/user-1-1700000000000.png';
    const user = Object.assign(new UserMock(), { id: 'user-1' });

    const userWithPhoto = () => Object.assign(new UserMock(), { id: user.id, avatarUrl: PHOTO_KEY });

    beforeEach(() => {
      jest.clearAllMocks();
      mockStorage.delete.mockResolvedValue(undefined);
      jest.spyOn(userRepository, 'findById').mockResolvedValue(userWithPhoto());
      jest.spyOn(userRepository, 'unsetFields').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id }),
      );
    });

    it('clears the stored reference and removes the file (S1)', async () => {
      await service.deleteProfilePhoto(user.id);

      expect(userRepository.unsetFields).toHaveBeenCalledWith(user.id, ['avatarUrl']);
      expect(mockStorage.delete).toHaveBeenCalledWith(PHOTO_KEY);
    });

    it('removes the file only after the reference is cleared (S1)', async () => {
      await service.deleteProfilePhoto(user.id);

      expect(userRepository.unsetFields.mock.invocationCallOrder[0]).toBeLessThan(
        mockStorage.delete.mock.invocationCallOrder[0],
      );
    });

    it('returns the updated profile without the avatar reference (S1, S2)', async () => {
      const result = await service.deleteProfilePhoto(user.id);

      expect(result.id).toBe(user.id);
      expect(result.avatarUrl).toBeUndefined();
    });

    it('invalidates the cached user document after clearing the reference (PERF-12)', async () => {
      await service.deleteProfilePhoto(user.id);

      expect(mockEventEmitter.emit).toHaveBeenCalledWith('cache.invalidate.user', {
        pattern: `cache:user:${user.id}`,
      });
    });

    it('emits the invalidation only after the reference clears and never on a failed write (PERF-12, R3-invalidation-order-unpinned)', async () => {
      await service.deleteProfilePhoto(user.id);

      expect(userRepository.unsetFields.mock.invocationCallOrder[0]).toBeLessThan(
        mockEventEmitter.emit.mock.invocationCallOrder[0],
      );

      jest.spyOn(userRepository, 'unsetFields').mockRejectedValueOnce(new Error('db down'));
      mockEventEmitter.emit.mockClear();

      await expect(service.deleteProfilePhoto(user.id)).rejects.toBeInstanceOf(Error);
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('a throwing cache invalidation stays a warning and keeps the committed deletion (R3-delete-invalidate-throw)', async () => {
      mockEventEmitter.emit.mockImplementationOnce(() => {
        throw new Error('emit boom');
      });
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

      const result = await service.deleteProfilePhoto(user.id);

      expect(result.avatarUrl).toBeUndefined();
      expect(mockStorage.delete).toHaveBeenCalledWith(PHOTO_KEY);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to invalidate user cache'));
    });

    it('does not wait for the file cleanup to settle (R3-blocking-storage-cleanup)', async () => {
      mockStorage.delete.mockReturnValueOnce(new Promise<void>(() => {}));

      const result = await service.deleteProfilePhoto(user.id);

      expect(result.avatarUrl).toBeUndefined();
      expect(mockStorage.delete).toHaveBeenCalledWith(PHOTO_KEY);
    });

    it('is idempotent without a photo: no write and no storage call (S2)', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(
        Object.assign(new UserMock(), { id: user.id }),
      );

      const result = await service.deleteProfilePhoto(user.id);

      expect(userRepository.unsetFields).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
      expect(result.avatarUrl).toBeUndefined();
    });

    it('a failed file removal does not fail the committed deletion (S1)', async () => {
      mockStorage.delete.mockRejectedValueOnce(new Error('EACCES'));
      const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

      const result = await service.deleteProfilePhoto(user.id);

      await new Promise((resolve) => setImmediate(resolve));

      expect(result.avatarUrl).toBeUndefined();
      expect(mockStorage.delete).toHaveBeenCalledWith(PHOTO_KEY);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to remove deleted photo'));
    });

    it('a failed reference update leaves the file in place (S1)', async () => {
      jest.spyOn(userRepository, 'unsetFields').mockRejectedValueOnce(new Error('db down'));

      await expect(service.deleteProfilePhoto(user.id)).rejects.toBeInstanceOf(Error);
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('rejects with USER_NOT_FOUND for an unknown user (S2)', async () => {
      jest.spyOn(userRepository, 'findById').mockResolvedValue(null);

      await expect(service.deleteProfilePhoto('missing')).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });
  });
});
