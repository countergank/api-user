import { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { authenticator } from 'otplib';
import request from 'supertest';
import { hashTwoFactorEmailCode } from '../../../src/auth/two-factor/email-code';
import { EmailEvents } from '../../../src/email/constants/email.events';
import { User } from '../../../src/user/entities/user.entity';
import { createTestApp } from '../../helpers/create-test-app';

/**
 * E2E del respaldo del segundo factor por email (#569): el usuario que perdió
 * la app autenticadora y los códigos de recuperación pide un código de 6
 * dígitos por mail y completa el challenge pendiente con él.
 *
 * El código se hashea en reposo y nunca viaja en la respuesta HTTP, así que la
 * única forma de que un test lo conozca es escuchar el mismo evento que consume
 * el listener de email: el contrato es el evento, no el SMTP.
 */
describe('TwoFactor email code fallback (e2e)', () => {
  let app: INestApplication;
  let emitter: EventEmitter2;
  let userModel: Model<User>;

  const mailbox = {
    received: [] as { email: string; name: string; code: string }[],
    reset(): void {
      this.received.length = 0;
    },
    get last(): { email: string; name: string; code: string } | undefined {
      return this.received[this.received.length - 1];
    },
  };

  const listener = (payload: { email: string; name: string; code: string }): void => {
    mailbox.received.push(payload);
  };

  beforeAll(async () => {
    app = await createTestApp();
    emitter = app.get(EventEmitter2);
    emitter.on(EmailEvents.TWO_FACTOR_EMAIL_CODE_REQUESTED, listener);
    userModel = app.get<Model<User>>(getModelToken(User.name));
  });

  afterAll(async () => {
    emitter.off(EmailEvents.TWO_FACTOR_EMAIL_CODE_REQUESTED, listener);
    await app.close();
  });

  beforeEach(() => {
    mailbox.reset();
  });

  interface TwoFactorUser {
    email: string;
    password: string;
    accessToken: string;
    userId: string;
    secret: string;
  }

  /**
   * A fresh user with an active TOTP factor. Every cycle gets its own user
   * because an activated factor can no longer re-enroll (#574).
   */
  async function registerTwoFactorUser(): Promise<TwoFactorUser> {
    const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const user = {
      email: `tfec-${unique}@example.com`,
      userName: `tfecuser-${unique}`,
      password: 'TestW0rd!x97',
      name: 'Tfec',
      lastName: 'User',
    };

    const response = await request(app.getHttpServer()).post('/auth/register').send(user).expect(201);
    await request(app.getHttpServer())
      .post('/auth/verify-email')
      .send({ token: response.body.verificationToken })
      .expect(200);

    const enroll = await request(app.getHttpServer())
      .post('/auth/2fa/enroll')
      .set('Authorization', `Bearer ${response.body.accessToken}`)
      .expect(201);
    await request(app.getHttpServer())
      .post('/auth/2fa/activate')
      .set('Authorization', `Bearer ${response.body.accessToken}`)
      .send({ code: authenticator.generate(enroll.body.secret) })
      .expect(200);

    return {
      email: user.email,
      password: user.password,
      accessToken: response.body.accessToken,
      userId: response.body.user.id,
      secret: enroll.body.secret,
    };
  }

  /** Password login of a 2FA user: returns the pending challenge token. */
  async function pendingChallenge(user: TwoFactorUser): Promise<string> {
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(200);
    expect(login.body.twoFactorRequired).toBe(true);
    return login.body.challengeToken as string;
  }

  function requestEmailCode(challengeToken: string) {
    return request(app.getHttpServer()).post('/auth/2fa/email-code').send({ challengeToken });
  }

  function submitCode(challengeToken: string, code: string) {
    return request(app.getHttpServer()).post('/auth/2fa/challenge').send({ challengeToken, code });
  }

  /** Reads the code state straight from Mongo, hash included. */
  async function codeState(userId: string): Promise<{
    hash?: string;
    expires?: Date;
    attempts?: number;
    sentAt?: Date;
  }> {
    const document = await userModel
      .findById(userId)
      .select(
        '+twoFactorEmailCodeHash +twoFactorEmailCodeExpires +twoFactorEmailCodeAttempts +twoFactorEmailCodeSentAt',
      )
      .lean()
      .exec();
    return {
      hash: document?.twoFactorEmailCodeHash,
      expires: document?.twoFactorEmailCodeExpires,
      attempts: document?.twoFactorEmailCodeAttempts,
      sentAt: document?.twoFactorEmailCodeSentAt,
    };
  }

  /** A wrong code that is also wrong for the TOTP window the service tolerates. */
  function wrongCodeFor(secret: string): string {
    const totp = authenticator.clone({ window: 1 });
    const valid = authenticator.generate(secret);
    for (let delta = 1; delta <= 10; delta++) {
      const candidate = `${(Number(valid[0]) + delta) % 10}${valid.slice(1)}`;
      if (!totp.verify({ token: candidate, secret })) {
        return candidate;
      }
    }
    throw new Error('no wrong code could be derived');
  }

  describe('/auth/2fa/email-code (S1, S2, S5)', () => {
    it('mails a six-digit code to the account address and never returns it', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);

      const response = await requestEmailCode(challengeToken).expect(200);

      // The response carries the message and nothing else: no code, ever.
      expect(Object.keys(response.body)).toEqual(['message']);
      expect(JSON.stringify(response.body)).not.toMatch(/\b\d{6}\b/);

      expect(mailbox.received).toHaveLength(1);
      expect(mailbox.last.email).toBe(user.email);
      expect(mailbox.last.code).toMatch(/^\d{6}$/);

      // S2: only the salted hash is persisted, with the family scheme.
      const state = await codeState(user.userId);
      expect(state.hash).toBe(hashTwoFactorEmailCode(mailbox.last.code, user.userId));
      expect(state.hash).not.toBe(mailbox.last.code);
      expect(state.expires.getTime() - Date.now()).toBeGreaterThan(9 * 60 * 1000);
      expect(state.expires.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
      expect(state.attempts).toBe(0);
    });

    it('rejects an unknown challenge without mailing anything', async () => {
      const response = await requestEmailCode('not-a-real-challenge').expect(401);

      expect(response.body.code).toBe('UA-AUTH-014');
      expect(mailbox.received).toHaveLength(0);
    });

    it('rejects a malformed body with 400', async () => {
      await request(app.getHttpServer()).post('/auth/2fa/email-code').send({}).expect(400);
      expect(mailbox.received).toHaveLength(0);
    });

    it('rejects an oversized challenge token instead of building a huge store key', async () => {
      await request(app.getHttpServer())
        .post('/auth/2fa/email-code')
        .send({ challengeToken: 'x'.repeat(201) })
        .expect(400);
      expect(mailbox.received).toHaveLength(0);
    });

    it('refuses to mail a code when the factor was disabled while the challenge was pending (S5)', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);

      await request(app.getHttpServer())
        .post('/auth/2fa/disable')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .send({ currentPassword: user.password, code: authenticator.generate(user.secret) })
        .expect(200);

      const response = await requestEmailCode(challengeToken).expect(400);

      expect(response.body.code).toBe('UA-AUTH-012');
      expect(mailbox.received).toHaveLength(0);
    });

    it('refuses to mail an address the owner never verified', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);

      // Simulates an account whose email proof was invalidated after the
      // challenge opened: the verification token is what marks it unverified.
      await userModel
        .updateOne({ _id: user.userId }, { $set: { emailVerificationToken: 'pending-proof' } })
        .exec();

      const response = await requestEmailCode(challengeToken).expect(400);

      expect(response.body.code).toBe('UA-COM-005');
      expect(mailbox.received).toHaveLength(0);
    });
  });

  describe('/auth/2fa/challenge with the emailed code (S3)', () => {
    it('completes the login exactly like a TOTP code', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);

      await requestEmailCode(challengeToken).expect(200);

      const response = await submitCode(challengeToken, mailbox.last.code).expect(200);

      expect(response.body.accessToken).toBeTruthy();
      expect(response.body.refreshToken).toBeTruthy();
      expect(response.body.user.id).toBe(user.userId);
    });

    it('is single use: the same code cannot settle another challenge', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);
      const code = mailbox.last.code;

      await submitCode(challengeToken, code).expect(200);

      const secondChallenge = await pendingChallenge(user);
      const reused = await submitCode(secondChallenge, code).expect(401);
      expect(reused.body.code).toBe('UA-AUTH-013');
    });

    it('keeps the TOTP channel working while a code is pending', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);

      const response = await submitCode(challengeToken, authenticator.generate(user.secret)).expect(200);

      expect(response.body.accessToken).toBeTruthy();
    });

    it('a wrong six-digit submission does not burn the mailed code', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);

      const wrong = await submitCode(challengeToken, wrongCodeFor(user.secret)).expect(401);
      expect(wrong.body.code).toBe('UA-AUTH-013');

      const response = await submitCode(challengeToken, mailbox.last.code).expect(200);
      expect(response.body.accessToken).toBeTruthy();
    });
  });

  describe('code lifecycle (S2, S6)', () => {
    it('rejects an expired code and destroys it', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);

      await userModel
        .updateOne({ _id: user.userId }, { $set: { twoFactorEmailCodeExpires: new Date(Date.now() - 1000) } })
        .exec();

      const response = await submitCode(challengeToken, mailbox.last.code).expect(401);
      expect(response.body.code).toBe('UA-AUTH-013');

      const state = await codeState(user.userId);
      expect(state.hash).toBeUndefined();
      expect(state.expires).toBeUndefined();
    });

    it('destroys the code once the 5 attempt budget is spent', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);
      const code = mailbox.last.code;

      for (let attempt = 1; attempt <= 5; attempt++) {
        const wrong = await submitCode(challengeToken, wrongCodeFor(user.secret)).expect(401);
        expect(wrong.body.code).toBe('UA-AUTH-013');
      }

      const state = await codeState(user.userId);
      expect(state.hash).toBeUndefined();
      expect(state.attempts).toBe(0);

      // The valid code is worthless now: the budget took it with it. The 5
      // wrong submissions also spent the challenge budget, so the sixth
      // submission finds no challenge at all.
      const burnt = await submitCode(challengeToken, code).expect(401);
      expect(burnt.body.code).toBe('UA-AUTH-014');
    });

    it('counts concurrent wrong submissions individually, so the budget cannot be lost (review R3)', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);
      const code = mailbox.last.code;

      // Five wrong codes fired together: a read-modify-write budget would let
      // them read the same count and collapse into a single increment, leaving
      // the code alive after the budget was spent.
      const submissions = await Promise.all(
        Array.from({ length: 5 }, () => submitCode(challengeToken, wrongCodeFor(user.secret))),
      );
      for (const submission of submissions) {
        expect(submission.status).toBe(401);
      }

      const state = await codeState(user.userId);
      expect(state.hash).toBeUndefined();
      expect(state.expires).toBeUndefined();

      const burnt = await submitCode(challengeToken, code).expect(401);
      expect(burnt.body.code).toBe('UA-AUTH-014');
    });
  });

  describe('resend throttle (S4)', () => {
    it('rejects a second send inside 60 s and mails only once', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);

      const throttled = await requestEmailCode(challengeToken).expect(400);

      expect(throttled.body.code).toBe('UA-COM-005');
      expect(mailbox.received).toHaveLength(1);
    });

    it('mails exactly one code when two sends race (review R4)', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);

      // A check-then-save throttle would let both requests pass the window and
      // mail a code each; the conditional write admits exactly one.
      const results = await Promise.all([requestEmailCode(challengeToken), requestEmailCode(challengeToken)]);

      expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
      const rejected = results.find((result) => result.status === 400);
      expect(rejected.body.code).toBe('UA-COM-005');
      expect(mailbox.received).toHaveLength(1);
    });

    it('allows a new code once the window passes, and the new code replaces the old one', async () => {
      const user = await registerTwoFactorUser();
      const challengeToken = await pendingChallenge(user);
      await requestEmailCode(challengeToken).expect(200);
      const firstCode = mailbox.last.code;

      await userModel
        .updateOne({ _id: user.userId }, { $unset: { twoFactorEmailCodeSentAt: 1 } })
        .exec();

      await requestEmailCode(challengeToken).expect(200);
      expect(mailbox.received).toHaveLength(2);

      const superseded = await submitCode(challengeToken, firstCode).expect(401);
      expect(superseded.body.code).toBe('UA-AUTH-013');

      const response = await submitCode(challengeToken, mailbox.last.code).expect(200);
      expect(response.body.accessToken).toBeTruthy();
    });
  });
});
