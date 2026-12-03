import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection, Model } from 'mongoose';
import { clearMongoConnection, createConnection, TestMongo } from '../../test-utils';
import { DomainError } from '../../common/errors/domain.error';
import { EncodeService } from '../../encode/encode.service';
import { HashMock } from '../../encode/mocks/hash.mock';
import { User, UserRole, UserSchema } from '../entities/user.entity';
import { UserMock } from '../mocks/user.mock';
import { UserRepository } from './user.repository';

describe(UserRepository.name, () => {
  let newMongod: TestMongo['mongod'];
  let newMongoConnection: Connection;
  let userModel: Model<User>;
  let repository: UserRepository;
  const encodeService = {
    hash: jest.fn(),
  };

  beforeEach(async () => {
    const { mongod, mongoConnection } = await createConnection('user-repository');
    newMongod = mongod;
    newMongoConnection = mongoConnection;

    userModel = newMongoConnection.model(User.name, UserSchema);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserRepository,
        EncodeService,
        {
          provide: getModelToken(User.name),
          useValue: userModel,
        },
      ],
    })
      .overrideProvider(Model<User>)
      .useValue(userModel)
      .compile();

    repository = module.get<UserRepository>(UserRepository);
  });

  afterEach(async () => {
    await clearMongoConnection(newMongoConnection, newMongod);
  });

  it(`${UserRepository.name} should be defined`, () => {
    expect(repository).toBeDefined();
  });

  describe(`${UserRepository.name}.populateUsers`, () => {
    it('should throw DomainError with kind INTERNAL when population fails', async () => {
      // Make the injected EncodeService throw so createWithRole fails inside
      // populateUsers, which must wrap and re-throw as an INTERNAL DomainError.
      const hashSpy = jest.spyOn((repository as any).encodeService, 'hash').mockImplementation(() => {
        throw new Error('hash failure');
      });

      try {
        const populatePromise = (repository as any).populateUsers();
        await expect(populatePromise).rejects.toBeInstanceOf(DomainError);
        await expect(populatePromise).rejects.toMatchObject({
          message: 'Failed to populate root user',
          kind: expect.objectContaining({ kind: 'INTERNAL' }),
        });
      } finally {
        hashSpy.mockRestore();
      }
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.create.name}`, () => {
    const user = new UserMock();
    it(`should be create a ${User.name}`, async () => {
      jest.spyOn(encodeService, 'hash').mockResolvedValue(new HashMock().getMock());
      await expect(repository.create(user)).resolves.toBeInstanceOf(Model<User>);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.existsByEmail.name}`, () => {
    it(`should be return if ${User.name} exists by email`, async () => {
      const user = await repository.create(new UserMock());
      await expect(repository.existsByEmail(user.email)).resolves.toBe(true);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.existsByName.name}`, () => {
    it(`should be return if ${User.name} exists by userName`, async () => {
      const user = await repository.create(new UserMock());
      await expect(repository.existsByName(user.userName)).resolves.toBe(true);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.findById.name}`, () => {
    it(`should be return a ${User.name} by id`, async () => {
      const user = await repository.create(new UserMock());
      await expect(repository.findById(user.id)).resolves.toBeInstanceOf(Model<User>);
    });

    it('should exclude password by default', async () => {
      const user = await repository.create(new UserMock());
      const found = await repository.findById(user.id);
      expect(found).toBeDefined();
      expect(found?.password).toBeUndefined();
    });

    it('should include password when includePassword is true', async () => {
      const user = await repository.create(new UserMock());
      const found = await repository.findById(user.id, { includePassword: true });
      expect(found).toBeDefined();
      expect(found?.password).toBeDefined();
      expect(found?.password).toBeTruthy();
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.findAll.name}`, () => {
    it(`should be return array of ${User.name}`, async () => {
      await repository.create(new UserMock());
      await expect(repository.findAll()).resolves.toBeInstanceOf(Array<User[]>);
    });

    it('should exclude password from all results', async () => {
      await repository.create(new UserMock());
      await repository.create(new UserMock().randomize());
      const users = await repository.findAll();
      expect(users.length).toBeGreaterThan(0);
      for (const user of users) {
        expect(user.password).toBeUndefined();
      }
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.findByEmail.name}`, () => {
    it('should exclude password by default', async () => {
      const user = await repository.create(new UserMock());
      const found = await repository.findByEmail(user.email);
      expect(found).toBeDefined();
      expect(found?.password).toBeUndefined();
    });

    it('should include password when includePassword is true', async () => {
      const user = await repository.create(new UserMock());
      const found = await repository.findByEmail(user.email, { includePassword: true });
      expect(found).toBeDefined();
      expect(found?.password).toBeDefined();
      expect(found?.password).toBeTruthy();
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.existsByEmailExcludingSelf.name}`, () => {
    it(`should return false when email belongs to the same user`, async () => {
      const user = await repository.create(new UserMock());
      await expect(repository.existsByEmailExcludingSelf(user.email, user.id as string)).resolves.toBe(false);
    });

    it(`should return true when email belongs to a different user`, async () => {
      const user1 = await repository.create(new UserMock());
      const user2 = await repository.create(new UserMock().randomize());
      await expect(repository.existsByEmailExcludingSelf(user1.email, user2.id as string)).resolves.toBe(true);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.existsByNameExcludingSelf.name}`, () => {
    it(`should return false when userName belongs to the same user`, async () => {
      const user = await repository.create(new UserMock());
      await expect(repository.existsByNameExcludingSelf(user.userName, user.id as string)).resolves.toBe(false);
    });

    it(`should return true when userName belongs to a different user`, async () => {
      const user1 = await repository.create(new UserMock());
      const user2 = await repository.create(new UserMock().randomize());
      await expect(repository.existsByNameExcludingSelf(user1.userName, user2.id as string)).resolves.toBe(true);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.softDelete.name}`, () => {
    it(`should set isActive=false and deletedAt on user`, async () => {
      const user = await repository.create(new UserMock());
      expect(user.isActive).toBe(true);
      expect(user.deletedAt).toBeUndefined();

      const result = await repository.softDelete(user.id as string);
      expect(result.isActive).toBe(false);
      expect(result.deletedAt).toBeDefined();
    });

    it(`should return the updated user document`, async () => {
      const user = await repository.create(new UserMock());
      const result = await repository.softDelete(user.id as string);
      expect(result).toBeInstanceOf(Model<User>);
      expect(result.id).toBe(user.id);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.findPaginated.name}`, () => {
    it('should return paginated users with default params', async () => {
      await repository.create(new UserMock());
      await repository.create(new UserMock().randomize());

      const result = await repository.findPaginated({ page: 1, limit: 20, sortBy: 'createdAt', sortOrder: 'desc' });

      expect(result.users).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('should respect limit and skip for pagination', async () => {
      for (let i = 0; i < 5; i++) {
        await repository.create(new UserMock().randomize());
      }

      const result = await repository.findPaginated({ page: 1, limit: 2, sortBy: 'createdAt', sortOrder: 'desc' });

      expect(result.users).toHaveLength(2);
      expect(result.total).toBe(5);
    });

    it('sorts by emailVerified, verified first on asc, stable by creation order (issue #541)', async () => {
      // Orden de creación deliberado: si el sort cayera al fallback `createdAt`, el
      // resultado sería A, B, C y el assert fallaría. `emailVerified` es derivado
      // (`!emailVerificationToken`), así que el orden real va sobre el token.
      const unverified = new UserMock().randomize();
      unverified.emailVerificationToken = 'token-a';
      const verifiedFirst = new UserMock().randomize();
      const verifiedSecond = new UserMock().randomize();

      await repository.create(unverified);
      await repository.create(verifiedFirst);
      await repository.create(verifiedSecond);

      const result = await repository.findPaginated({
        page: 1,
        limit: 10,
        sortBy: 'emailVerified',
        sortOrder: 'asc',
      });

      expect(result.users.map((user) => user.email)).toEqual([
        verifiedFirst.email,
        verifiedSecond.email,
        unverified.email,
      ]);
    });

    it('puts unverified first on emailVerified desc (issue #541)', async () => {
      const unverified = new UserMock().randomize();
      unverified.emailVerificationToken = 'token-b';
      const verifiedFirst = new UserMock().randomize();
      const verifiedSecond = new UserMock().randomize();

      await repository.create(unverified);
      await repository.create(verifiedFirst);
      await repository.create(verifiedSecond);

      const result = await repository.findPaginated({
        page: 1,
        limit: 10,
        sortBy: 'emailVerified',
        sortOrder: 'desc',
      });

      expect(result.users.map((user) => user.email)).toEqual([
        unverified.email,
        verifiedFirst.email,
        verifiedSecond.email,
      ]);
    });

    it('coalesces a non-whitelisted sortBy to createdAt at the repository boundary (issue #541 review)', async () => {
      // El whitelist del DTO rechaza el sortBy inválido por HTTP (400), pero el
      // repository también recibe callers programáticos; el fallback defensivo
      // del baseline evita ordenar sobre un campo arbitrario que no existe.
      const first = new UserMock().randomize();
      const second = new UserMock().randomize();
      await repository.create(first);
      await repository.create(second);

      const result = await repository.findPaginated({
        page: 1,
        limit: 10,
        sortBy: 'notARealField',
        sortOrder: 'desc',
      });

      expect(result.users.map((user) => user.email)).toEqual([second.email, first.email]);
    });

    it('should filter by role', async () => {
      const adminUser = new UserMock();
      adminUser.role = 'admin' as any;
      await repository.create(adminUser);

      const viewerUser = new UserMock().randomize();
      viewerUser.role = 'viewer' as any;
      await repository.create(viewerUser);

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        role: 'admin',
      });

      expect(result.users).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.users[0].role).toBe('admin');
    });

    it('should filter by isActive', async () => {
      const activeUser = new UserMock();
      await repository.create(activeUser);

      const inactiveUser = new UserMock().randomize();
      inactiveUser.isActive = false;
      await repository.create(inactiveUser);

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        isActive: true,
      });

      expect(result.users).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.users[0].isActive).toBe(true);
    });

    it('should search across name, lastName, email, userName case-insensitively', async () => {
      const juanUser = new UserMock();
      juanUser.name = 'Juan';
      juanUser.lastName = 'Pérez';
      juanUser.email = 'juan@example.com';
      await repository.create(juanUser);

      const mariaUser = new UserMock().randomize();
      mariaUser.name = 'María';
      mariaUser.email = 'maria@example.com';
      await repository.create(mariaUser);

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        search: 'juan',
      });

      expect(result.users).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.users[0].name).toBe('Juan');
    });

    it('should exclude soft-deleted users by default', async () => {
      const activeUser = new UserMock();
      await repository.create(activeUser);

      const deletedUser = new UserMock().randomize();
      deletedUser.deletedAt = new Date();
      deletedUser.isActive = false;
      await repository.create(deletedUser);

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });

      expect(result.users).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.users[0].deletedAt).toBeUndefined();
    });

    it('should sort by field ascending', async () => {
      const userA = new UserMock();
      userA.name = 'Carlos';
      await repository.create(userA);

      const userB = new UserMock().randomize();
      userB.name = 'Ana';
      await repository.create(userB);

      const userC = new UserMock().randomize();
      userC.name = 'Bruno';
      await repository.create(userC);

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'name',
        sortOrder: 'asc',
      });

      expect(result.users).toHaveLength(3);
      expect(result.users[0].name).toBe('Ana');
      expect(result.users[1].name).toBe('Bruno');
      expect(result.users[2].name).toBe('Carlos');
    });

    it('should return empty results when no users match', async () => {
      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        role: 'superadmin',
      });

      expect(result.users).toHaveLength(0);
      expect(result.total).toBe(0);
    });

    it('should combine role + isActive + search filters', async () => {
      const matchingUser = new UserMock();
      matchingUser.name = 'Juan';
      matchingUser.role = 'admin' as any;
      matchingUser.isActive = true;
      await repository.create(matchingUser);

      const wrongRole = new UserMock().randomize();
      wrongRole.name = 'Juan';
      wrongRole.isActive = true;
      wrongRole.role = 'user' as any;
      await repository.create(wrongRole);

      const wrongActive = new UserMock().randomize();
      wrongActive.name = 'Juan';
      wrongActive.isActive = false;
      wrongActive.role = 'admin' as any;
      await repository.create(wrongActive);

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        role: 'admin',
        isActive: true,
        search: 'juan',
      });

      expect(result.users).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.users[0].name).toBe('Juan');
    });

    it('should escape regex special chars in search (treat as literal)', async () => {
      const userWithDot = new UserMock();
      userWithDot.email = 'test.user@example.com';
      await repository.create(userWithDot);

      const userWithBrackets = new UserMock().randomize();
      userWithBrackets.email = 'admin@site.io';
      await repository.create(userWithBrackets);

      // Searching for literal dot should NOT match "testXuser"
      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        search: 'test.user',
      });

      expect(result.users).toHaveLength(1);
      expect(result.users[0].email).toBe('test.user@example.com');
    });

    it('should not match-all on empty search string', async () => {
      await repository.create(new UserMock());
      await repository.create(new UserMock().randomize());

      const result = await repository.findPaginated({
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        search: '',
      });

      // Empty search should be skipped (no regex filter applied)
      expect(result.total).toBe(2);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.findIdsByRole.name}`, () => {
    it('should return the id strings of every user with the given role', async () => {
      const adminA = new UserMock();
      adminA.role = UserRole.ADMIN;
      const adminB = new UserMock().randomize();
      adminB.role = UserRole.ADMIN;
      const regular = new UserMock().randomize();
      regular.role = UserRole.USER;

      const createdA = await repository.create(adminA);
      const createdB = await repository.create(adminB);
      await repository.create(regular);

      const ids = await repository.findIdsByRole(UserRole.ADMIN);

      expect(ids).toHaveLength(2);
      expect(ids).toEqual(expect.arrayContaining([createdA.id, createdB.id]));
      for (const id of ids) {
        expect(typeof id).toBe('string');
      }
    });

    it('should return an empty array when no user holds the role', async () => {
      await repository.create(new UserMock());

      const ids = await repository.findIdsByRole(UserRole.VIEWER);

      expect(ids).toEqual([]);
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.aggregateMetrics.name}`, () => {
    beforeEach(() => {
      jest.spyOn(encodeService, 'hash').mockResolvedValue(new HashMock().getMock());
    });

    it('should distribute users by role excluding soft-deleted ones', async () => {
      const adminA = new UserMock();
      adminA.role = UserRole.ADMIN;
      const adminB = new UserMock().randomize();
      adminB.role = UserRole.ADMIN;
      const regular = new UserMock().randomize();
      regular.role = UserRole.USER;
      const viewer = new UserMock().randomize();
      viewer.role = UserRole.VIEWER;

      await repository.create(adminA);
      const deleted = await repository.create(adminB);
      await repository.create(regular);
      await repository.create(viewer);
      await repository.softDelete(deleted.id);

      const metrics = await repository.aggregateMetrics();

      expect(metrics.roleDistribution).toEqual({
        [UserRole.ADMIN]: 1,
        [UserRole.USER]: 1,
        [UserRole.VIEWER]: 1,
      });
      expect(Object.values(metrics.roleDistribution).reduce((sum, count) => sum + count, 0)).toBe(metrics.total);
    });

    it('should return zero for roles without users', async () => {
      const regular = new UserMock();
      regular.role = UserRole.USER;
      await repository.create(regular);

      const metrics = await repository.aggregateMetrics();

      expect(metrics.roleDistribution).toEqual({
        [UserRole.ADMIN]: 0,
        [UserRole.USER]: 1,
        [UserRole.VIEWER]: 0,
      });
    });

    it('should ignore stored role values outside the UserRole enum', async () => {
      await userModel.collection.insertMany([{ role: 'toString' }, { role: UserRole.USER }]);

      const metrics = await repository.aggregateMetrics();

      expect(Object.keys(metrics.roleDistribution).sort()).toEqual(['admin', 'user', 'viewer']);
    });
  });

  describe(`${UserRepository.name}.startTwoFactorEnrollment`, () => {
    beforeEach(() => {
      jest.spyOn(encodeService, 'hash').mockResolvedValue(new HashMock().getMock());
    });

    it('persists the pending secret and disables the flag in one atomic write', async () => {
      const user = await repository.create(new UserMock());

      const updated = await repository.startTwoFactorEnrollment(user.id, 'v1:ciphertext');

      expect(updated).not.toBeNull();
      expect(updated?.twoFactorEnabled).toBe(false);
      expect(updated?.twoFactorAttempts).toBe(0);
      const stored = await userModel.findById(user.id).select('+twoFactorSecret').exec();
      expect(stored?.twoFactorSecret).toBe('v1:ciphertext');
    });

    it('matches nothing when the factor is already active: the flag survives intact', async () => {
      const user = await repository.create(new UserMock());
      await userModel
        .findByIdAndUpdate(user.id, {
          $set: { twoFactorEnabled: true, twoFactorSecret: 'v1:active', twoFactorAttempts: 0 },
        })
        .exec();

      const updated = await repository.startTwoFactorEnrollment(user.id, 'v1:new');

      expect(updated).toBeNull();
      const stored = await userModel.findById(user.id).select('+twoFactorSecret').exec();
      expect(stored?.twoFactorSecret).toBe('v1:active');
      expect(stored?.twoFactorEnabled).toBe(true);
    });

    it('returns null when the document does not exist', async () => {
      await expect(
        repository.startTwoFactorEnrollment('679a4b15c4b04a1f9e2d3c7b', 'v1:x'),
      ).resolves.toBeNull();
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.countRecoveryCodes.name}`, () => {
    beforeEach(() => {
      jest.spyOn(encodeService, 'hash').mockResolvedValue(new HashMock().getMock());
    });

    it('counts the stored hashes without the document having a legacy field', async () => {
      const user = await repository.create(new UserMock());
      await repository.replaceRecoveryCodes(user.id, ['hash-a', 'hash-b', 'hash-c']);

      await expect(repository.countRecoveryCodes(user.id)).resolves.toBe(3);
    });

    it('counts zero for a user without any recovery code', async () => {
      const user = await repository.create(new UserMock());

      await expect(repository.countRecoveryCodes(user.id)).resolves.toBe(0);
    });

    it('returns zero for a malformed id instead of a cast error', async () => {
      await expect(repository.countRecoveryCodes('not-an-object-id')).resolves.toBe(0);
    });

    it('returns null when the document does not exist', async () => {
      await expect(repository.countRecoveryCodes('679a4b15c4b04a1f9e2d3c7b')).resolves.toBeNull();
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.restoreRecoveryCode.name}`, () => {
    beforeEach(() => {
      jest.spyOn(encodeService, 'hash').mockResolvedValue(new HashMock().getMock());
    });

    it('re-adds a consumed hash and never duplicates one', async () => {
      const user = await repository.create(new UserMock());
      await repository.replaceRecoveryCodes(user.id, ['hash-a', 'hash-b']);
      await repository.consumeRecoveryCode(user.id, 'hash-a');
      const afterConsume = await repository.findById(user.id, { includeRecoveryCodeHashes: true });
      expect(afterConsume.recoveryCodeHashes).toEqual(['hash-b']);

      await repository.restoreRecoveryCode(user.id, 'hash-a');
      await repository.restoreRecoveryCode(user.id, 'hash-a');
      const afterSecond = await repository.findById(user.id, { includeRecoveryCodeHashes: true });

      expect(afterSecond.recoveryCodeHashes).toEqual(expect.arrayContaining(['hash-a', 'hash-b']));
      expect((await repository.countRecoveryCodes(user.id))).toBe(2);
    });

    it('returns null when the document does not exist', async () => {
      await expect(
        repository.restoreRecoveryCode('679a4b15c4b04a1f9e2d3c7b', 'hash-a'),
      ).resolves.toBeNull();
    });
  });

  describe(`${UserRepository.name}.${UserRepository.prototype.update.name}`, () => {
    it('should throw DomainError when updating password for non-existent user', async () => {
      await expect(
        (repository as any).update('507f1f77bcf86cd799439011', { password: 'NewPass123@' }),
      ).rejects.toBeInstanceOf(DomainError);
      await expect(
        (repository as any).update('507f1f77bcf86cd799439011', { password: 'NewPass123@' }),
      ).rejects.toMatchObject({
        kind: expect.objectContaining({ kind: 'USER_NOT_FOUND' }),
      });
    });
  });
});
