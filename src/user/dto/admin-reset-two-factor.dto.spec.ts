import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminResetTwoFactorDTO } from './admin-reset-two-factor.dto';

/**
 * Step-up contract of the admin 2FA reset (#578 S3, T12 / R2-005).
 *
 * `adminPassword` is `@IsOptional` on purpose: a missing password must
 * surface as 401 UA-AUTH-002 in the service, not as a 400 pipe error. These
 * tests pin that decision so a well-meaning `@IsNotEmpty`/`@MinLength(1)`
 * cannot silently turn the step-up into a form validation.
 */
describe(AdminResetTwoFactorDTO.name, () => {
  it('accepts an empty body so a missing password reaches the service as a 401 UA-AUTH-002 step-up', async () => {
    const errors = await validate(plainToInstance(AdminResetTwoFactorDTO, {}));

    expect(errors).toEqual([]);
  });

  it('accepts a string adminPassword', async () => {
    const errors = await validate(plainToInstance(AdminResetTwoFactorDTO, { adminPassword: 'x' }));

    expect(errors).toEqual([]);
  });

  it('still rejects a non-string adminPassword so the pipe guards the field type', async () => {
    const errors = await validate(plainToInstance(AdminResetTwoFactorDTO, { adminPassword: 123 }));

    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('adminPassword');
    expect(Object.keys(errors[0].constraints ?? {})).toContain('isString');
  });
});
