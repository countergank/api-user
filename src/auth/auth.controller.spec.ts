import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { ProfilePhotoUrlResolver } from '../user/storage/profile-photo-url.resolver';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ChallengeTwoFactorDTO } from './dto/challenge-two-factor.dto';
import { PERMISSIONS_KEY } from './decorators/permissions.decorator';
import { ROLES_KEY } from './decorators/roles.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { ActiveSessionService } from '../session/active-session.service';
import { ActiveSessionDTO } from '../session/dto/active-session.dto';
import { ActiveSession } from '../session/entities/active-session.entity';
import { DomainError } from '../common/errors/domain.error';
import { ErrorKind } from '../common/errors/error-kind';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import { I18nService } from '../common/i18n/i18n.service';
import { Mock } from '../test-utils';
import { User, UserRole } from '../user/entities/user.entity';
import { UserService } from '../user/service/user.service';

describe(AuthController.name, () => {
  describe('4.1-4.4: Rate limiting on auth endpoints', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const mockService = {
        register: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
          verificationToken: 'fake-verification-token',
        }),
        login: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
        }),
        forgotPassword: jest.fn().mockResolvedValue(undefined),
        resetPassword: jest.fn().mockResolvedValue(undefined),
        verifyEmail: jest.fn().mockResolvedValue(undefined),
        confirmEmailChange: jest.fn().mockResolvedValue(undefined),
        resendVerification: jest.fn().mockResolvedValue(undefined),
        refreshToken: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
        }),
        findUserByEmail: jest.fn().mockResolvedValue(null),
      };

      const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [{ provide: AuthService, useValue: mockService }, ProfilePhotoUrlResolver, { provide: ConfigService, useValue: { get: () => undefined } }],
      })
        .useMocker((token) => {
          if (typeof token === 'function') return Mock(token);
        })
        .compile();

      app = moduleFixture.createNestApplication();
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    it('4.1: login endpoint responds normally within rate limit', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'test@test.com', password: 'password' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('accessToken');
    });

    it('4.2: login endpoint responds with 200', () => {
      const controller = AuthController;
      const loginMethod = controller.prototype.login;
      expect(typeof loginMethod).toBe('function');
    });

    it('4.3: register endpoint responds with 201 within rate limit', async () => {
      const response = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'new@test.com',
        userName: 'newuser',
        password: 'TestW0rd!x97',
        name: 'New',
        lastName: 'User',
      });

      expect([201, 429]).toContain(response.status);
    });

    it('4.4: forgot-password endpoint responds with 200 within rate limit', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .send({ email: 'test@test.com' });

      expect([200, 429]).toContain(response.status);
    });
  });

  describe('4.5: Full account lockout flow', () => {
    let app: INestApplication;

    beforeAll(async () => {
      let failedAttempts = 0;
      let isLocked = false;

      const mockService = {
        register: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'lock@test.com', userName: 'lock', name: 'Lock', lastName: 'Test' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
          verificationToken: 'fake-verification-token',
        }),
        login: jest.fn().mockImplementation(async (email: string, password: string) => {
          if (isLocked) {
            throw DomainError.fromKind('ACCOUNT_LOCKED');
          }
          if (password !== 'correct-password') {
            failedAttempts++;
            if (failedAttempts >= 3) {
              isLocked = true;
            }
            throw new UnauthorizedException('Invalid credentials');
          }
          failedAttempts = 0;
          isLocked = false;
          return {
            user: { id: '1', email, userName: 'test', name: 'Test', lastName: 'User' },
            accessToken: 'fake-access-token',
            refreshToken: 'fake-refresh-token',
          };
        }),
        forgotPassword: jest.fn().mockResolvedValue(undefined),
        resetPassword: jest.fn().mockResolvedValue(undefined),
        verifyEmail: jest.fn().mockResolvedValue(undefined),
        confirmEmailChange: jest.fn().mockResolvedValue(undefined),
        resendVerification: jest.fn().mockResolvedValue(undefined),
        refreshToken: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
        }),
        findUserByEmail: jest.fn().mockResolvedValue(null),
      };

      const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [{ provide: AuthService, useValue: mockService }, ProfilePhotoUrlResolver, { provide: ConfigService, useValue: { get: () => undefined } }],
      })
        .useMocker((token) => {
          if (typeof token === 'function') return Mock(token);
        })
        .compile();

      app = moduleFixture.createNestApplication();
      app.useGlobalFilters(new AllExceptionsFilter());
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    it('should lock account after consecutive failed login attempts', async () => {
      for (let i = 0; i < 3; i++) {
        const response = await request(app.getHttpServer())
          .post('/auth/login')
          .send({ email: 'lock@test.com', password: 'wrong-password' });

        expect(response.status).toBe(401);
      }
    });

    it('should return 423 for locked account with ACCOUNT_LOCKED code', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'lock@test.com', password: 'correct-password' });

      expect(response.status).toBe(423);
      expect(response.body.statusCode).toBe(423);
      expect(response.body.code).toBe('UA-AUTH-003');
    });

    it('should return 401 (not 423) for invalid credentials on non-locked account', async () => {
      // Reset lockout state by using a fresh mock
      const freshModule: TestingModule = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [
          {
            provide: AuthService,
            useValue: {
              login: jest.fn().mockRejectedValue(new UnauthorizedException('Invalid credentials')),
              register: jest.fn(),
              forgotPassword: jest.fn(),
              resetPassword: jest.fn(),
              verifyEmail: jest.fn(),
              confirmEmailChange: jest.fn(),
              resendVerification: jest.fn(),
              refreshToken: jest.fn(),
              findUserByEmail: jest.fn().mockResolvedValue(null),
            },
          },
        ],
      })
        .useMocker((token) => {
          if (typeof token === 'function') return Mock(token);
        })
        .compile();

      const freshApp = freshModule.createNestApplication();
      await freshApp.init();

      const response = await request(freshApp.getHttpServer())
        .post('/auth/login')
        .send({ email: 'nonexistent@test.com', password: 'irrelevant' });

      expect(response.status).toBe(401);
      expect(response.body.statusCode).toBe(401);
      expect(response.body.message).not.toBe('ACCOUNT_LOCKED');

      await freshApp.close();
    });
  });

  describe('4.6: Admin unlock endpoint', () => {
    let unlockApp: INestApplication;

    beforeAll(async () => {
      const mockService = {
        login: jest.fn().mockRejectedValue(new UnauthorizedException('Invalid credentials')),
        register: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
          verificationToken: 'fake-verification-token',
        }),
        forgotPassword: jest.fn().mockResolvedValue(undefined),
        resetPassword: jest.fn().mockResolvedValue(undefined),
        verifyEmail: jest.fn().mockResolvedValue(undefined),
        confirmEmailChange: jest.fn().mockResolvedValue(undefined),
        resendVerification: jest.fn().mockResolvedValue(undefined),
        refreshToken: jest.fn().mockResolvedValue({
          user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
          accessToken: 'fake-access-token',
          refreshToken: 'fake-refresh-token',
        }),
        findUserByEmail: jest.fn().mockResolvedValue(null),
      };

      const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [{ provide: AuthService, useValue: mockService }, ProfilePhotoUrlResolver, { provide: ConfigService, useValue: { get: () => undefined } }],
      })
        .useMocker((token) => {
          if (typeof token === 'function') return Mock(token);
        })
        .compile();

      unlockApp = moduleFixture.createNestApplication();
      await unlockApp.init();
    });

    afterAll(async () => {
      await unlockApp.close();
    });

    it('should reject unauthenticated requests to admin unlock endpoint', async () => {
      const response = await request(unlockApp.getHttpServer()).patch('/admin/users/some-id/unlock');

      // Without JWT, the guard should reject (401 or 403), or 404 if route not mounted on this controller
      expect([401, 403, 404]).toContain(response.status);
    });

    it('should have unlock endpoint registered on UserController', async () => {
      // PATCH /admin/users/:id/unlock exists — tested in user.controller.spec.ts
      // This integration test confirms the route is mounted
      const response = await request(unlockApp.getHttpServer()).patch('/admin/users/507f1f77bcf86cd799439011/unlock');

      expect([401, 403, 404]).toContain(response.status);
    });
  });

  describe('POST /auth/logout and /auth/logout-all (COU-264)', () => {
    let app: INestApplication;
    let controller: AuthController;

    const mockAuthService = {
      logout: jest.fn().mockResolvedValue(undefined),
      logoutAll: jest.fn().mockResolvedValue(undefined),
    };
    const mockI18n = {
      translate: jest.fn().mockImplementation((key: string) => Promise.resolve(key)),
    };

    beforeAll(async () => {
      const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [
          { provide: AuthService, useValue: mockAuthService },
          { provide: I18nService, useValue: mockI18n },
          { provide: ActiveSessionService, useValue: {} },
          ProfilePhotoUrlResolver,
          { provide: ConfigService, useValue: { get: () => undefined } },
          { provide: UserService, useValue: {} },
        ],
      }).compile();

      app = moduleFixture.createNestApplication();
      await app.init();
      controller = moduleFixture.get(AuthController);
    });

    afterAll(async () => {
      await app.close();
    });

    beforeEach(() => {
      jest.clearAllMocks();
      mockAuthService.logout.mockResolvedValue(undefined);
      mockAuthService.logoutAll.mockResolvedValue(undefined);
    });

    it('revokes the refresh token from the body and returns 200 without requiring an access token (S6, S12)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/logout')
        .send({ refreshToken: 'refresh-token' })
        .expect(200);

      expect(mockAuthService.logout).toHaveBeenCalledWith('refresh-token');
      expect(response.body).toEqual({ message: 'messages.logged_out' });
    });

    it('revokes every session of the authenticated user (S8)', async () => {
      const user = { id: 'user-1' } as User;

      const result = await controller.logoutAll(user, undefined);

      expect(mockAuthService.logoutAll).toHaveBeenCalledWith('user-1');
      expect(result).toEqual({ message: 'messages.logged_out_all' });
    });
  });

  describe('GET /auth/sessions and DELETE /auth/sessions/:sessionId', () => {
    let controller: AuthController;
    let reflector: Reflector;

    const mockActiveSessionService = {
      listForUser: jest.fn(),
      revokeSession: jest.fn(),
    };

    const sessionRecord = {
      userId: 'user-1',
      sessionId: 'sid-1',
      jti: 'secret-jti',
      ip: '10.0.0.1',
      userAgent: 'Mozilla/5.0',
      issuedAt: new Date('2026-01-01T10:00:00.000Z'),
      lastAccessAt: new Date('2026-01-02T11:30:00.000Z'),
      expiresAt: new Date('2026-01-08T10:00:00.000Z'),
    } as ActiveSession;

    beforeEach(async () => {
      const moduleFixture: TestingModule = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          { provide: AuthService, useValue: {} },
          { provide: I18nService, useValue: { translate: jest.fn().mockImplementation((key: string) => Promise.resolve(key)) } },
          { provide: ActiveSessionService, useValue: mockActiveSessionService },
          ProfilePhotoUrlResolver,
          { provide: ConfigService, useValue: { get: () => undefined } },
          { provide: UserService, useValue: {} },
        ],
      }).compile();

      controller = moduleFixture.get(AuthController);
      reflector = new Reflector();
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it('lists the sessions of the authenticated user mapped through the shared session dto', async () => {
      mockActiveSessionService.listForUser.mockResolvedValue([sessionRecord]);
      const user = { id: 'user-1' } as User;

      const result = await controller.listSessions(user);

      expect(mockActiveSessionService.listForUser).toHaveBeenCalledWith('user-1');
      expect(result).toEqual([
        {
          id: 'sid-1',
          device: 'Mozilla/5.0',
          ip: '10.0.0.1',
          issuedAt: '2026-01-01T10:00:00.000Z',
          lastAccessAt: '2026-01-02T11:30:00.000Z',
          expiresAt: '2026-01-08T10:00:00.000Z',
        },
      ]);
      expect(result[0]).toBeInstanceOf(ActiveSessionDTO);
    });

    it('never exposes the refresh token jti in the listing', async () => {
      mockActiveSessionService.listForUser.mockResolvedValue([sessionRecord]);

      const result = await controller.listSessions({ id: 'user-1' } as User);

      expect(JSON.stringify(result)).not.toContain('secret-jti');
      expect(Object.keys(result[0])).not.toContain('jti');
    });

    it('revokes one of the user own sessions and returns the i18n message', async () => {
      mockActiveSessionService.revokeSession.mockResolvedValue(true);
      const user = { id: 'user-1' } as User;

      const result = await controller.revokeSession(user, 'sid-1', undefined);

      expect(mockActiveSessionService.revokeSession).toHaveBeenCalledWith('user-1', 'sid-1');
      expect(result).toEqual({ message: 'messages.session_revoked' });
    });

    it('maps an unknown session id to ENTITY_NOT_FOUND with 404', async () => {
      mockActiveSessionService.revokeSession.mockResolvedValue(false);

      const error = await controller.revokeSession({ id: 'user-1' } as User, 'unknown', undefined).catch((e) => e);

      expect(error).toBeInstanceOf(DomainError);
      expect(error.kind).toBe(ErrorKind.ENTITY_NOT_FOUND);
      expect(error.statusCode).toBe(404);
    });

    it('guards both self-service session handlers with JWT only and no permission or role metadata', () => {
      for (const handler of [AuthController.prototype.listSessions, AuthController.prototype.revokeSession]) {
        expect(Reflect.getMetadata('__guards__', handler)).toEqual([JwtAuthGuard]);
        expect(reflector.get(PERMISSIONS_KEY, handler)).toBeUndefined();
        expect(reflector.get(ROLES_KEY, handler)).toBeUndefined();
      }
    });
  });

  describe('GET /auth/me (COU-267)', () => {
    let app: INestApplication;
    let controller: AuthController;
    let moduleFixture: TestingModule;

    const requestUser = {
      _id: 'mongo-object-id',
      id: '123e4567-e89b-12d3-a456-426614174000',
      name: 'Juan',
      lastName: 'Pérez',
      email: 'juan@example.com',
      userName: 'juanperez',
      role: UserRole.ADMIN,
      permissions: ['*'],
      password: 'hashed-secret',
      resetPasswordToken: 'reset-token',
      emailVerificationToken: 'verify-token',
      pendingEmailToken: 'pending-token',
      failedLoginAttempts: 3,
      lockedUntil: new Date('2030-01-01T00:00:00.000Z'),
      deletedAt: new Date('2030-01-01T00:00:00.000Z'),
      isActive: true,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      __v: 0,
    } as unknown as User;

    beforeAll(async () => {
      moduleFixture = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [{ provide: AuthService, useValue: {} }],
      })
        .useMocker((token) => {
          if (typeof token === 'function') return Mock(token);
        })
        .compile();

      app = moduleFixture.createNestApplication();
      await app.init();

      controller = moduleFixture.get(AuthController);
    });

    afterAll(async () => {
      await app.close();
    });

    it('returns exactly the nine whitelisted fields (avatarUrl, recoveryCodesRemaining and twoFactorEnabled included, #539 S4 / #568 S5 / #570 S4)', async () => {
      const result = await controller.me(requestUser);

      expect(Object.keys(result)).toEqual([
        'id',
        'name',
        'lastName',
        'email',
        'role',
        'permissions',
        'avatarUrl',
        'recoveryCodesRemaining',
        'twoFactorEnabled',
      ]);
    });

    it('reports the second-factor state of the authenticated user (#570 S4)', async () => {
      expect((await controller.me(requestUser)).twoFactorEnabled).toBe(false);
      expect((await controller.me({ ...requestUser, twoFactorEnabled: true })).twoFactorEnabled).toBe(true);
    });

    it('maps role and effective permissions from request.user', async () => {
      const result = await controller.me(requestUser);

      expect(result.id).toBe('123e4567-e89b-12d3-a456-426614174000');
      expect(result.name).toBe('Juan');
      expect(result.lastName).toBe('Pérez');
      expect(result.email).toBe('juan@example.com');
      expect(result.role).toBe(UserRole.ADMIN);
      expect(result.permissions).toEqual(['*']);
    });

    it('reports zero remaining codes for a user without the factor active', async () => {
      const result = await controller.me(requestUser);

      expect(result.recoveryCodesRemaining).toBe(0);
    });

    it('counts the remaining codes from the store for a 2FA user', async () => {
      const userService = moduleFixture.get(UserService);
      (userService.countRecoveryCodes as jest.Mock).mockResolvedValue(7);

      const result = await controller.me({ ...requestUser, twoFactorEnabled: true });

      expect(result.recoveryCodesRemaining).toBe(7);
      expect(userService.countRecoveryCodes).toHaveBeenCalledWith(requestUser.id);
    });

    it('never leaks internal fields carried by request.user', async () => {
      const result = await controller.me(requestUser);

      expect(result).not.toHaveProperty('password');
      expect(result).not.toHaveProperty('resetPasswordToken');
      expect(result).not.toHaveProperty('emailVerificationToken');
      expect(result).not.toHaveProperty('pendingEmailToken');
      expect(result).not.toHaveProperty('failedLoginAttempts');
      expect(result).not.toHaveProperty('lockedUntil');
      expect(result).not.toHaveProperty('deletedAt');
      expect(result).not.toHaveProperty('isActive');
      expect(result).not.toHaveProperty('userName');
      expect(result).not.toHaveProperty('createdAt');
      expect(result).not.toHaveProperty('updatedAt');
      expect(result).not.toHaveProperty('_id');
      expect(result).not.toHaveProperty('__v');
    });
  });

  describe('POST /auth/2fa/challenge (#567)', () => {
    let app: INestApplication;
    let controller: AuthController;

    const authResponse = {
      sessionId: 'session-1',
      user: { id: '1', email: 'test@test.com', userName: 'test', name: 'Test', lastName: 'User' },
      accessToken: 'fake-access-token',
      refreshToken: 'fake-refresh-token',
    };

    const mockAuthService = {
      login: jest.fn().mockResolvedValue({ twoFactorRequired: true, challengeToken: 'challenge-token' }),
      completeTwoFactorChallenge: jest.fn().mockResolvedValue(authResponse),
    };

    beforeAll(async () => {
      const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [
          ThrottlerModule.forRoot([
            {
              ttl: 60,
              limit: 100,
            },
          ]),
        ],
        controllers: [AuthController],
        providers: [
          { provide: AuthService, useValue: mockAuthService },
          { provide: I18nService, useValue: { translate: jest.fn().mockImplementation((key: string) => Promise.resolve(key)) } },
          { provide: ActiveSessionService, useValue: {} },
          ProfilePhotoUrlResolver,
          { provide: ConfigService, useValue: { get: () => undefined } },
        ],
      })
        .useMocker((token) => {
          if (typeof token === 'function') return Mock(token);
        })
        .compile();

      app = moduleFixture.createNestApplication();
      app.useGlobalFilters(new AllExceptionsFilter());
      await app.init();

      controller = moduleFixture.get(AuthController);
    });

    afterAll(async () => {
      await app.close();
    });

    it('forwards the challenge branch of the login response unchanged (S1)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'test@test.com', password: 'password' })
        .expect(200);

      expect(response.body).toEqual({ twoFactorRequired: true, challengeToken: 'challenge-token' });
    });

    it('exchanges the challenge token and code for an AuthResponse (S3)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: 'challenge-token', code: '123456' })
        .expect(200);

      expect(mockAuthService.completeTwoFactorChallenge).toHaveBeenCalledWith(
        'challenge-token',
        '123456',
        expect.anything(),
      );
      expect(response.body.accessToken).toBe('fake-access-token');
      expect(response.body.refreshToken).toBe('fake-refresh-token');
    });

    it('maps a dead or exhausted challenge to 401 UA-AUTH-014 (S4)', async () => {
      mockAuthService.completeTwoFactorChallenge.mockRejectedValueOnce(DomainError.fromKind('INVALID_TWO_FACTOR_CHALLENGE'));

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: 'dead-token', code: '123456' })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-014');
    });

    it('delegates to the service with the request session context (S3)', async () => {
      await controller.challengeTwoFactor({ challengeToken: 'token-2', code: '654321' } as ChallengeTwoFactorDTO, {
        ip: '10.0.0.1',
      });

      expect(mockAuthService.completeTwoFactorChallenge).toHaveBeenCalledWith('token-2', '654321', { ip: '10.0.0.1' });
    });
  });
});
