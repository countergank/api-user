import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { authenticator } from 'otplib';
import { createTestApp } from '../../helpers/create-test-app';
import { seedAdminForE2E } from '../../helpers/seed-admin';

/**
 * E2E del segundo factor: enrolamiento TOTP (#566), challenge del login
 * (#567) y códigos de recuperación (#568). El challenge cubre ambos caminos
 * de login, el budget de códigos y la compatibilidad del login sin 2FA.
 */
describe('TwoFactorController (e2e)', () => {
  let app: INestApplication;
  let accessToken: string;
  let adminToken: string;
  let userId: string;

  const testUser = {
    email: `totp-${Date.now()}@example.com`,
    userName: `totpuser-${Date.now()}`,
    password: 'TestW0rd!x97',
    name: 'Totp',
    lastName: 'User',
  };

  // A hardcoded "wrong" code can collide with the real TOTP of the moment, so
  // every wrong code is derived from the valid one and checked against the
  // same ±1 step window the service tolerates.
  const totp = authenticator.clone({ window: 1 });

  function wrongCodeFor(secret: string): string {
    const valid = authenticator.generate(secret);
    for (let delta = 1; delta <= 10; delta++) {
      const candidate = `${(Number(valid[0]) + delta) % 10}${valid.slice(1)}`;
      if (!totp.verify({ token: candidate, secret })) {
        return candidate;
      }
    }
    throw new Error('no wrong code could be derived');
  }

  beforeAll(async () => {
    app = await createTestApp();

    const response = await request(app.getHttpServer()).post('/auth/register').send(testUser).expect(201);
    accessToken = response.body.accessToken;
    userId = response.body.user.id;

    // Login is part of the challenge cycle, so the user must be active.
    await request(app.getHttpServer())
      .post('/auth/verify-email')
      .send({ token: response.body.verificationToken })
      .expect(200);

    ({ adminToken } = await seedAdminForE2E(app));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('/auth/2fa/enroll (POST)', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).post('/auth/2fa/enroll').expect(401);
    });

    it('returns the secret and the otpauth URL once', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);

      expect(response.body.secret).toMatch(/^[A-Z2-7]+$/);
      expect(response.body.otpauthUrl).toMatch(
        new RegExp(`^otpauth://totp/[^?]*\\?secret=${response.body.secret}`),
      );
    });
  });

  describe('/auth/2fa/activate (POST)', () => {
    let secret: string;

    beforeAll(async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);
      secret = response.body.secret;
    });

    it('rejects a wrong code with 401', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code: wrongCodeFor(secret) })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-013');
    });

    it('activates with the code generated from the secret', async () => {
      const code = authenticator.generate(secret);
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code })
        .expect(200);

      expect(response.body.twoFactorEnabled).toBe(true);
    });

    it('rejects a malformed code with 400', async () => {
      await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code: 'abc' })
        .expect(400);
    });
  });

  describe('attempt budget', () => {
    it('purges the enrollment after 5 wrong codes and forces re-enrolling', async () => {
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);
      const secret = enroll.body.secret;

      for (let attempt = 0; attempt < 5; attempt++) {
        await request(app.getHttpServer())
          .post('/auth/2fa/activate')
          .set('Authorization', `Bearer ${accessToken}`)
          .send({ code: wrongCodeFor(secret) })
          .expect(401);
      }

      // The pending secret was purged: even the code generated from it no
      // longer activates, because there is no enrollment left to confirm.
      const code = authenticator.generate(secret);
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code })
        .expect(400);

      expect(response.body.code).toBe('UA-AUTH-012');
    });
  });

  describe('secret exposure', () => {
    // The budget tests above purged the enrollment, so a fresh one is started
    // here: the document holds a secret again while both endpoints are checked.
    beforeAll(async () => {
      await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);
    });

    it('never leaks the secret through /auth/me', async () => {
      const response = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(JSON.stringify(response.body)).not.toContain('twoFactorSecret');
    });

    it('never leaks the secret through the admin user detail', async () => {
      const response = await request(app.getHttpServer())
        .get(`/admin/users/${userId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(JSON.stringify(response.body)).not.toContain('twoFactorSecret');
    });
  });

  describe('#567 login challenge', () => {
    let secret: string;

    beforeAll(async () => {
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);
      secret = enroll.body.secret;

      await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code: authenticator.generate(secret) })
        .expect(200);
    });

    it('login returns a pending challenge instead of tokens (S1, S2)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);

      expect(response.body.twoFactorRequired).toBe(true);
      expect(typeof response.body.challengeToken).toBe('string');
      expect(response.body.challengeToken).not.toHaveLength(0);
      expect(response.body).not.toHaveProperty('accessToken');
      expect(response.body).not.toHaveProperty('refreshToken');
      expect(response.body).not.toHaveProperty('sessionId');
    });

    it('exchanges the challenge token and a valid TOTP code for tokens, and /auth/me works (S3)', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: authenticator.generate(secret) })
        .expect(200);

      expect(response.body.accessToken).toBeTruthy();
      expect(response.body.refreshToken).toBeTruthy();
      expect(response.body.sessionId).toBeTruthy();

      await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${response.body.accessToken}`)
        .expect(200);
    });

    it('rejects a malformed code with 400', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);

      await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: 'abc' })
        .expect(400);
    });

    it('rejects an unknown challenge token with 401 UA-AUTH-014', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: 'unknown-challenge-token', code: authenticator.generate(secret) })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-014');
    });

    it('kills the challenge after 5 wrong codes: even the correct code is then rejected (S4)', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);
      const challengeToken = login.body.challengeToken;

      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await request(app.getHttpServer())
          .post('/auth/2fa/challenge')
          .send({ challengeToken, code: wrongCodeFor(secret) })
          .expect(401);

        expect(response.body.code).toBe('UA-AUTH-013');
      }

      // The budget was exhausted and the entry deleted: the challenge is
      // dead even for the code that would be valid right now.
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken, code: authenticator.generate(secret) })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-014');
    });

    it('logs in a non-2FA user directly, with tokens and no challenge (S5)', async () => {
      const plainUser = {
        email: `plain-${Date.now()}@example.com`,
        userName: `plainuser-${Date.now()}`,
        password: 'TestW0rd!x97',
        name: 'Plain',
        lastName: 'User',
      };
      const registered = await request(app.getHttpServer()).post('/auth/register').send(plainUser).expect(201);
      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: registered.body.verificationToken })
        .expect(200);

      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: plainUser.email, password: plainUser.password })
        .expect(200);

      expect(response.body.accessToken).toBeTruthy();
      expect(response.body.refreshToken).toBeTruthy();
      expect(response.body).not.toHaveProperty('challengeToken');
      expect(response.body).not.toHaveProperty('twoFactorRequired');
    });
  });

  describe('#568 recovery codes', () => {
    let recoveryCodes: string[];

    /**
     * A fresh enrollment closes over the activation that mints the recovery
     * set: the codes leave the server exactly once, in this response.
     */
    beforeAll(async () => {
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);

      const activation = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code: authenticator.generate(enroll.body.secret) })
        .expect(200);

      recoveryCodes = activation.body.recoveryCodes;
    });

    it('activation returns 10 single-use codes shown exactly once (S1)', () => {
      expect(recoveryCodes).toHaveLength(10);
      expect(new Set(recoveryCodes).size).toBe(10);
      for (const code of recoveryCodes) {
        expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
      }
    });

    it('counts the remaining codes through /auth/me (S5)', async () => {
      const response = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.recoveryCodesRemaining).toBe(10);
    });

    it('settles a pending challenge with a recovery code, consuming it (S2)', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: recoveryCodes[0] })
        .expect(200);

      expect(response.body.accessToken).toBeTruthy();
      expect(response.body.refreshToken).toBeTruthy();

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${response.body.accessToken}`)
        .expect(200);
      expect(me.body.recoveryCodesRemaining).toBe(9);
    });

    it('rejects the reuse of an already consumed code (S3)', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: recoveryCodes[0] })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-013');
    });

    it('requires authentication to regenerate the set (S4)', async () => {
      await request(app.getHttpServer()).post('/auth/2fa/recovery-codes/regenerate').expect(401);
    });

    it('rejects regeneration without the current password with 400', async () => {
      await request(app.getHttpServer())
        .post('/auth/2fa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({})
        .expect(400);
    });

    it('rejects regeneration with a wrong password with 401 UA-AUTH-002', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'wrong-password' })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-002');
    });

    it('rejects regeneration for a user without an active factor with 400 UA-AUTH-012', async () => {
      const plainUser = {
        email: `noregen-${Date.now()}@example.com`,
        userName: `noregen-${Date.now()}`,
        password: 'TestW0rd!x97',
        name: 'No',
        lastName: 'Regen',
      };
      const registered = await request(app.getHttpServer()).post('/auth/register').send(plainUser).expect(201);
      await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: registered.body.verificationToken })
        .expect(200);

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${registered.body.accessToken}`)
        .send({ currentPassword: plainUser.password })
        .expect(400);

      expect(response.body.code).toBe('UA-AUTH-012');
    });

    it('regenerates the set and invalidates every previous code (S4, S6)', async () => {
      const regeneration = await request(app.getHttpServer())
        .post('/auth/2fa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: testUser.password })
        .expect(200);

      expect(regeneration.body.recoveryCodes).toHaveLength(10);
      expect(new Set(regeneration.body.recoveryCodes).size).toBe(10);
      expect(regeneration.body.recoveryCodes).not.toEqual(recoveryCodes);
      for (const oldCode of recoveryCodes) {
        expect(regeneration.body.recoveryCodes).not.toContain(oldCode);
      }

      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);

      const stale = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: recoveryCodes[1] })
        .expect(401);
      expect(stale.body.code).toBe('UA-AUTH-013');

      const freshLogin = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: testUser.email, password: testUser.password })
        .expect(200);
      const fresh = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({
          challengeToken: freshLogin.body.challengeToken,
          code: regeneration.body.recoveryCodes[0],
        })
        .expect(200);
      expect(fresh.body.accessToken).toBeTruthy();

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${fresh.body.accessToken}`)
        .expect(200);
      expect(me.body.recoveryCodesRemaining).toBe(9);
    });

    it('never leaks the stored hashes through /auth/me or the admin detail', async () => {
      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(JSON.stringify(me.body)).not.toContain('recoveryCodeHashes');

      const detail = await request(app.getHttpServer())
        .get(`/admin/users/${userId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(JSON.stringify(detail.body)).not.toContain('recoveryCodeHashes');
    });
  });
});
