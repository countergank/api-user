import { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import request from 'supertest';
import { authenticator } from 'otplib';
import { createTestApp } from '../../helpers/create-test-app';
import { seedAdminForE2E } from '../../helpers/seed-admin';
import { EmailEvents } from '../../../src/email/constants/email.events';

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

  /**
   * A fresh user with a verified email. Every state-mutating cycle gets its
   * own user because, since #574, an activated factor can no longer re-enroll.
   */
  async function registerVerifiedUser(): Promise<{
    email: string;
    password: string;
    accessToken: string;
    userId: string;
  }> {
    const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const user = {
      email: `tf-${unique}@example.com`,
      userName: `tfuser-${unique}`,
      password: 'TestW0rd!x97',
      name: 'Tf',
      lastName: 'User',
    };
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

  describe('#574 enroll guard on an active factor', () => {
    // Self-contained: the activated factor belongs to this describe's own
    // user, so a failure or filter in another describe can never mask the
    // guard's outcome through shared state.
    let guardUser: { email: string; password: string; accessToken: string };
    let secret: string;

    beforeAll(async () => {
      guardUser = await registerVerifiedUser();
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${guardUser.accessToken}`)
        .expect(201);
      secret = enroll.body.secret;

      await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${guardUser.accessToken}`)
        .send({ code: authenticator.generate(secret) })
        .expect(200);
    });

    it('rejects enrolling with 409 UA-AUTH-015', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${guardUser.accessToken}`)
        .expect(409);

      expect(response.body.code).toBe('UA-AUTH-015');
    });

    it('keeps the factor intact: the original secret still settles the login challenge', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: guardUser.email, password: guardUser.password })
        .expect(200);
      expect(login.body.twoFactorRequired).toBe(true);

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: authenticator.generate(secret) })
        .expect(200);

      expect(response.body.accessToken).toBeTruthy();
    });
  });

  describe('attempt budget', () => {
    // The main user's factor is already active and cannot re-enroll (#574),
    // so the purge cycle runs on its own fresh user.
    let budgetToken: string;

    beforeAll(async () => {
      ({ accessToken: budgetToken } = await registerVerifiedUser());
    });

    it('purges the enrollment after 5 wrong codes and forces re-enrolling', async () => {
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${budgetToken}`)
        .expect(201);
      const secret = enroll.body.secret;

      for (let attempt = 0; attempt < 5; attempt++) {
        await request(app.getHttpServer())
          .post('/auth/2fa/activate')
          .set('Authorization', `Bearer ${budgetToken}`)
          .send({ code: wrongCodeFor(secret) })
          .expect(401);
      }

      // The pending secret was purged: even the code generated from it no
      // longer activates, because there is no enrollment left to confirm.
      const code = authenticator.generate(secret);
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${budgetToken}`)
        .send({ code })
        .expect(400);

      expect(response.body.code).toBe('UA-AUTH-012');

      // A purged enrollment is not an active factor: starting a fresh one
      // still answers 201 (#574 acceptance criterion).
      await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${budgetToken}`)
        .expect(201);
    });
  });

  describe('secret exposure', () => {
    // A fresh user: the main user's factor is active and cannot re-enroll
    // (#574). Here the document holds a pending secret again while both
    // endpoints are checked.
    let exposureToken: string;
    let exposureUserId: string;

    beforeAll(async () => {
      ({ accessToken: exposureToken, userId: exposureUserId } = await registerVerifiedUser());
      await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${exposureToken}`)
        .expect(201);
    });

    it('never leaks the secret through /auth/me', async () => {
      const response = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${exposureToken}`)
        .expect(200);

      expect(JSON.stringify(response.body)).not.toContain('twoFactorSecret');
    });

    it('never leaks the secret through the admin user detail', async () => {
      const response = await request(app.getHttpServer())
        .get(`/admin/users/${exposureUserId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(JSON.stringify(response.body)).not.toContain('twoFactorSecret');
    });
  });

  describe('#567 login challenge', () => {
    let secret: string;
    let challengeUser: { email: string; password: string; accessToken: string };

    beforeAll(async () => {
      challengeUser = await registerVerifiedUser();
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${challengeUser.accessToken}`)
        .expect(201);
      secret = enroll.body.secret;

      await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${challengeUser.accessToken}`)
        .send({ code: authenticator.generate(secret) })
        .expect(200);
    });

    it('login returns a pending challenge instead of tokens (S1, S2)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: challengeUser.email, password: challengeUser.password })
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
        .send({ email: challengeUser.email, password: challengeUser.password })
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
        .send({ email: challengeUser.email, password: challengeUser.password })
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
        .send({ email: challengeUser.email, password: challengeUser.password })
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
    let recoveryUser: { email: string; password: string; accessToken: string; userId: string };

    /**
     * A fresh enrollment closes over the activation that mints the recovery
     * set: the codes leave the server exactly once, in this response.
     */
    beforeAll(async () => {
      recoveryUser = await registerVerifiedUser();
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
        .expect(201);

      const activation = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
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
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
        .expect(200);

      expect(response.body.recoveryCodesRemaining).toBe(10);
    });

    it('settles a pending challenge with a recovery code, consuming it (S2)', async () => {
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: recoveryUser.email, password: recoveryUser.password })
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
        .send({ email: recoveryUser.email, password: recoveryUser.password })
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
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
        .send({})
        .expect(400);
    });

    it('rejects regeneration with a wrong password with 401 UA-AUTH-002', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/2fa/recovery-codes/regenerate')
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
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
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
        .send({ currentPassword: recoveryUser.password })
        .expect(200);

      expect(regeneration.body.recoveryCodes).toHaveLength(10);
      expect(new Set(regeneration.body.recoveryCodes).size).toBe(10);
      expect(regeneration.body.recoveryCodes).not.toEqual(recoveryCodes);
      for (const oldCode of recoveryCodes) {
        expect(regeneration.body.recoveryCodes).not.toContain(oldCode);
      }

      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: recoveryUser.email, password: recoveryUser.password })
        .expect(200);

      const stale = await request(app.getHttpServer())
        .post('/auth/2fa/challenge')
        .send({ challengeToken: login.body.challengeToken, code: recoveryCodes[1] })
        .expect(401);
      expect(stale.body.code).toBe('UA-AUTH-013');

      const freshLogin = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: recoveryUser.email, password: recoveryUser.password })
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
        .set('Authorization', `Bearer ${recoveryUser.accessToken}`)
        .expect(200);
      expect(JSON.stringify(me.body)).not.toContain('recoveryCodeHashes');

      const detail = await request(app.getHttpServer())
        .get(`/admin/users/${recoveryUser.userId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(JSON.stringify(detail.body)).not.toContain('recoveryCodeHashes');
    });
  });

  describe('#570 disable (POST /auth/2fa/disable)', () => {
    /** Registers a fresh user with an active factor and its recovery codes. */
    async function userWithActiveFactor(): Promise<{
      email: string;
      password: string;
      accessToken: string;
      userId: string;
      secret: string;
      recoveryCodes: string[];
    }> {
      const user = await registerVerifiedUser();
      const enroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(201);
      const activated = await request(app.getHttpServer())
        .post('/auth/2fa/activate')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ code: authenticator.generate(enroll.body.secret) })
        .expect(200);
      return { ...user, secret: enroll.body.secret, recoveryCodes: activated.body.recoveryCodes };
    }

    it('requires authentication', async () => {
      await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .send({ currentPassword: 'TestW0rd!x97', code: '123456' })
        .expect(401);
    });

    it('rejects a wrong password with UA-AUTH-002 and keeps the factor active', async () => {
      const user = await userWithActiveFactor();

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ currentPassword: 'WrongW0rd!x97', code: authenticator.generate(user.secret) })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-002');

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      expect(me.body.twoFactorEnabled).toBe(true);

      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(200);
      expect(login.body.twoFactorRequired).toBe(true);
    });

    it('rejects a wrong second-factor code with UA-AUTH-013 and keeps the factor active', async () => {
      const user = await userWithActiveFactor();

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ currentPassword: user.password, code: wrongCodeFor(user.secret) })
        .expect(401);

      expect(response.body.code).toBe('UA-AUTH-013');

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      expect(me.body.twoFactorEnabled).toBe(true);
      expect(me.body.recoveryCodesRemaining).toBe(10);
    });

    it('disables with the password and a TOTP code, purging the factor and notifying by email', async () => {
      const user = await userWithActiveFactor();

      const detailBefore = await request(app.getHttpServer())
        .get(`/admin/users/${user.userId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(detailBefore.body.twoFactorEnabled).toBe(true);

      const emitter = app.get(EventEmitter2);
      const notified = new Promise<{ userId: string; email: string }>((resolve) => {
        emitter.once(EmailEvents.TWO_FACTOR_DISABLED, (payload: { userId: string; email: string }) =>
          resolve(payload),
        );
      });

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ currentPassword: user.password, code: authenticator.generate(user.secret) })
        .expect(200);
      expect(response.body).toEqual({ twoFactorEnabled: false });
      await expect(notified).resolves.toMatchObject({ userId: user.userId, email: user.email });

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      expect(me.body.twoFactorEnabled).toBe(false);
      expect(me.body.recoveryCodesRemaining).toBe(0);

      const detail = await request(app.getHttpServer())
        .get(`/admin/users/${user.userId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(detail.body.twoFactorEnabled).toBe(false);

      // Password alone now signs in: the login no longer opens a challenge.
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(200);
      expect(login.body.twoFactorRequired).toBeFalsy();
      expect(login.body.challengeToken).toBeUndefined();
      expect(login.body.accessToken).toBeTruthy();

      // No material survives: the account is back to a freshly enrollable state.
      const reEnroll = await request(app.getHttpServer())
        .post('/auth/2fa/enroll')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(201);
      expect(reEnroll.body.secret).not.toBe(user.secret);
    });

    it('disables with the password and a recovery code', async () => {
      const user = await userWithActiveFactor();

      await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ currentPassword: user.password, code: user.recoveryCodes[0].toLowerCase() })
        .expect(200);

      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      expect(me.body.twoFactorEnabled).toBe(false);

      // The purged set is gone: the same recovery code cannot open a challenge.
      const login = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(200);
      expect(login.body.twoFactorRequired).toBeFalsy();
    });

    it('answers UA-AUTH-012 when the factor is already inactive', async () => {
      const user = await registerVerifiedUser();

      const response = await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ currentPassword: user.password, code: '123456' })
        .expect(400);

      expect(response.body.code).toBe('UA-AUTH-012');
    });
  });
});
