import { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Model } from 'mongoose';
import { authenticator } from 'otplib';
import request from 'supertest';
import { EmailEvents } from '../../../src/email/constants/email.events';
import { User, UserRole } from '../../../src/user/entities/user.entity';
import { waitForAuditRow } from '../../helpers/audit-poll';
import { createTestApp } from '../../helpers/create-test-app';
import { ADMIN_CREDENTIALS, seedAdminForE2E } from '../../helpers/seed-admin';
import { seedRbacUser } from '../../helpers/seed-rbac-users';

interface FactorUser {
  email: string;
  password: string;
  accessToken: string;
  userId: string;
  secret: string;
  recoveryCodes: string[];
}

interface DisabledEmail {
  userId: string;
  email: string;
  name: string;
  lang?: string;
}

/**
 * Baja administrativa del segundo factor ajeno (#578), probada por HTTP contra la
 * aplicación real: el éxito borra secreto, códigos de recuperación y reintentos, y
 * cada rechazo deja al usuario afectado exactamente como estaba y sin aviso por email.
 */
describe('Admin reset of another user two-factor (e2e)', () => {
  let app: INestApplication;
  let adminToken: string;
  let adminId: string;
  let emitter: EventEmitter2;
  const disabledEmails: DisabledEmail[] = [];

  const makeUser = (slug: string) => {
    const unique = `${slug}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    return {
      email: `${unique}@example.com`,
      userName: unique,
      password: 'TestW0rd!x97',
      name: 'Target',
      lastName: slug,
    };
  };

  const userModel = () => app.get<Model<User>>(getModelToken(User.name));

  async function registerVerifiedUser(): Promise<{
    email: string;
    password: string;
    accessToken: string;
    userId: string;
  }> {
    const user = makeUser('target');
    const response = await request(app.getHttpServer()).post('/auth/register').send(user).expect(201);
    await request(app.getHttpServer())
      .post('/auth/verify-email')
      .send({ token: response.body.verificationToken })
      .expect(200);
    return {
      email: user.email,
      password: user.password,
      accessToken: response.body.accessToken,
      userId: response.body.user.id,
    };
  }

  async function userWithActiveFactor(): Promise<FactorUser> {
    const user = await registerVerifiedUser();
    const server = app.getHttpServer();
    const enroll = await request(server)
      .post('/auth/2fa/enroll')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(201);
    const activated = await request(server)
      .post('/auth/2fa/activate')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ code: authenticator.generate(enroll.body.secret) })
      .expect(200);
    return { ...user, secret: enroll.body.secret, recoveryCodes: activated.body.recoveryCodes };
  }

  const resetTarget = (targetId: string, token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .delete(`/admin/users/${targetId}/2fa`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  /** Raw enrollment state, including the `select: false` columns a purge must clear. */
  const rawEnrollment = async (userId: string) => {
    const doc = await userModel().findById(userId).select('+twoFactorSecret +recoveryCodeHashes').lean().exec();
    return {
      twoFactorEnabled: doc?.twoFactorEnabled,
      twoFactorSecret: doc?.twoFactorSecret,
      recoveryCodeHashes: doc?.recoveryCodeHashes,
      twoFactorAttempts: doc?.twoFactorAttempts,
    };
  };

  const expectUntouched = async (userId: string, before: Awaited<ReturnType<typeof rawEnrollment>>) => {
    const after = await rawEnrollment(userId);
    expect(after.twoFactorEnabled).toBe(true);
    expect(after.twoFactorSecret).toBe(before.twoFactorSecret);
    expect(after.recoveryCodeHashes).toEqual(before.recoveryCodeHashes);
    expect(disabledEmails).toEqual([]);
  };

  beforeAll(async () => {
    app = await createTestApp();
    const seeded = await seedAdminForE2E(app);
    adminToken = seeded.adminToken;

    const me = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    adminId = me.body.id;

    emitter = app.get(EventEmitter2);
    emitter.on(EmailEvents.TWO_FACTOR_DISABLED, (payload: DisabledEmail) => disabledEmails.push(payload));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    disabledEmails.length = 0;
  });

  describe('S1 — el éxito borra el factor ajeno y avisa al afectado', () => {
    it('clears secret, recovery codes and retries, and leaves the target signed in', async () => {
      const target = await userWithActiveFactor();

      const response = await resetTarget(target.userId, adminToken, {
        adminPassword: ADMIN_CREDENTIALS.password,
      }).expect(200);
      expect(response.body).toEqual({ twoFactorEnabled: false });

      const state = await rawEnrollment(target.userId);
      expect(state.twoFactorEnabled).toBe(false);
      expect(state.twoFactorSecret).toBeUndefined();
      expect(state.recoveryCodeHashes).toBeUndefined();
      expect(state.twoFactorAttempts).toBe(0);

      const detail = await request(app.getHttpServer())
        .get(`/admin/users/${target.userId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(detail.body.twoFactorEnabled).toBe(false);

      // El reset no cierra sesiones: eso es `logout-all`, fuera de este ticket.
      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${target.accessToken}`)
        .expect(200);
      expect(me.body.twoFactorEnabled).toBe(false);
      expect(me.body.recoveryCodesRemaining).toBe(0);

      // La contraseña sola alcanza: el login ya no abre challenge.
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: target.email, password: target.password })
        .expect(200);
      expect(login.body.twoFactorRequired).toBeFalsy();
      expect(login.body.accessToken).toEqual(expect.any(String));

      expect(disabledEmails).toEqual([{ userId: target.userId, email: target.email, name: 'Target', lang: undefined }]);
    });
  });

  describe('S7 — auditoría del reset', () => {
    it('records the actor, the affected user and the source ip', async () => {
      const target = await userWithActiveFactor();

      await resetTarget(target.userId, adminToken, { adminPassword: ADMIN_CREDENTIALS.password }).expect(200);

      const entry = await waitForAuditRow(
        app,
        async () => {
          const res = await request(app.getHttpServer())
            .get('/admin/audit-logs')
            .query({ action: 'USER_TWO_FACTOR_RESET', limit: 50 })
            .set('Authorization', `Bearer ${adminToken}`)
            .expect(200);
          return (
            (res.body.data as Array<{ action: string; resourceId?: string; userId?: string; ipAddress?: string }>).find(
              (row) => row.resourceId === target.userId,
            ) ?? null
          );
        },
        { label: `USER_TWO_FACTOR_RESET for ${target.userId}` },
      );
      expect(entry.action).toBe('USER_TWO_FACTOR_RESET');
      expect(entry.resourceId).toBe(target.userId);
      expect(entry.userId).toBe(adminId);
      expect(typeof entry.ipAddress).toBe('string');
      expect(entry.ipAddress.length).toBeGreaterThan(0);
      expect(entry.ipAddress).not.toBe('unknown');
    });
  });

  describe('S2 — sin el permiso dedicado no hay reset', () => {
    it('rejects a non-admin token with 403 and leaves the target untouched', async () => {
      const target = await userWithActiveFactor();
      const before = await rawEnrollment(target.userId);
      const plain = await seedRbacUser(app, UserRole.USER, 'twofa-plain');

      await resetTarget(target.userId, plain.token, { adminPassword: plain.password }).expect(403);
      await expectUntouched(target.userId, before);
    });

    it('rejects a non-admin token even when the permission is granted explicitly', async () => {
      const target = await userWithActiveFactor();
      const before = await rawEnrollment(target.userId);
      const granted = await seedRbacUser(app, UserRole.USER, 'twofa-granted', ['user:two-factor-reset']);

      await resetTarget(target.userId, granted.token, { adminPassword: granted.password }).expect(403);
      await expectUntouched(target.userId, before);
    });

    it('lists the dedicated permission in the seeded catalog and the admin role covers it', async () => {
      const permissions = await request(app.getHttpServer())
        .get('/permissions')
        .query({ limit: 100 })
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      const names = (permissions.body.data as Array<{ name: string }>).map((item) => item.name);
      expect(names).toContain('user:two-factor-reset');

      // La matriz del repo es `DEFAULT_ROLES`: admin queda cubierto por el comodín.
      const roles = await request(app.getHttpServer())
        .get('/roles')
        .query({ limit: 100 })
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      const adminRole = (roles.body.data as Array<{ name: string; permissionIds: string[] }>).find(
        (role) => role.name === 'admin',
      );
      expect(adminRole?.permissionIds).toContain('*');
    });
  });

  describe('S3 — el step-up del actor es obligatorio', () => {
    it('rejects a wrong adminPassword with UA-AUTH-002 and keeps the factor', async () => {
      const target = await userWithActiveFactor();
      const before = await rawEnrollment(target.userId);

      const response = await resetTarget(target.userId, adminToken, { adminPassword: 'WrongW0rd!x97' }).expect(401);
      expect(response.body.code).toBe('UA-AUTH-002');
      await expectUntouched(target.userId, before);
    });

    it('rejects a request with no body at all with UA-AUTH-002 and keeps the factor', async () => {
      const target = await userWithActiveFactor();
      const before = await rawEnrollment(target.userId);

      const response = await request(app.getHttpServer())
        .delete(`/admin/users/${target.userId}/2fa`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('UA-AUTH-002');
      await expectUntouched(target.userId, before);
    });

    it('rejects an absent adminPassword with UA-AUTH-002 and keeps the factor', async () => {
      const target = await userWithActiveFactor();
      const before = await rawEnrollment(target.userId);

      const response = await resetTarget(target.userId, adminToken, {}).expect(401);
      expect(response.body.code).toBe('UA-AUTH-002');
      await expectUntouched(target.userId, before);
    });

    it('names the field when a client still sends the old currentPassword', async () => {
      const target = await userWithActiveFactor();
      const before = await rawEnrollment(target.userId);

      // The pipe rejects unknown properties, so the rename fails loudly instead of
      // reading as a wrong password: the caller sees the rejected property name.
      const response = await resetTarget(target.userId, adminToken, {
        currentPassword: ADMIN_CREDENTIALS.password,
      }).expect(400);
      expect(response.body.code).toBe('UA-COM-005');
      expect(JSON.stringify(response.body.details)).toContain('currentPassword');
      await expectUntouched(target.userId, before);
    });
  });

  describe('S4 — el afectado debe tener el factor activo', () => {
    it('rejects a target without two-factor with UA-AUTH-012 and changes nothing', async () => {
      const target = await registerVerifiedUser();

      const response = await resetTarget(target.userId, adminToken, {
        adminPassword: ADMIN_CREDENTIALS.password,
      }).expect(400);
      expect(response.body.code).toBe('UA-AUTH-012');

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${target.accessToken}`)
        .expect(200);
      expect(me.body.twoFactorEnabled).toBe(false);
      expect(disabledEmails).toEqual([]);
    });
  });

  describe('S5 — el actor no puede apuntarse a sí mismo', () => {
    it('rejects a self-target with UA-AUTH-016 and changes nothing', async () => {
      const response = await resetTarget(adminId, adminToken, {
        adminPassword: ADMIN_CREDENTIALS.password,
      }).expect(400);
      expect(response.body.code).toBe('UA-AUTH-016');
      expect(disabledEmails).toEqual([]);
    });
  });

  describe('S6 — id inexistente', () => {
    it('rejects an unknown id with 404 and emits no email', async () => {
      await resetTarget('507f191e810c19729de860ea', adminToken, {
        adminPassword: ADMIN_CREDENTIALS.password,
      }).expect(404);
      expect(disabledEmails).toEqual([]);
    });

    it('rejects a malformed id before touching the database', async () => {
      const response = await resetTarget('not-an-object-id', adminToken, {
        adminPassword: ADMIN_CREDENTIALS.password,
      });
      expect([400, 404]).toContain(response.status);
      expect(disabledEmails).toEqual([]);
    });
  });

  describe('S10 — la ruta queda documentada', () => {
    it('publishes DELETE /admin/users/{id}/2fa under the Admin Users tag', () => {
      const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
      const operation = document.paths['/admin/users/{id}/2fa']?.delete;

      expect(operation).toBeDefined();
      expect(operation?.tags).toContain('Admin Users');
      expect(JSON.stringify(operation)).toContain('user:two-factor-reset');
    });
  });
});
