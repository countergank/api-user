import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DisableTwoFactorDTO } from './disable-two-factor.dto';

describe(DisableTwoFactorDTO.name, () => {
  const build = (code: string, currentPassword = 'TestW0rd!x97') =>
    validateSync(plainToInstance(DisableTwoFactorDTO, { currentPassword, code }), { whitelist: true });

  it('accepts a 6-digit TOTP code and a mixed-case recovery code (#570 S1)', () => {
    expect(build('482913')).toHaveLength(0);
    expect(build('a4kb2m7rxy')).toHaveLength(0);
  });

  it('rejects codes outside both factor shapes with the exact message (#570 S1)', () => {
    const [error] = build('a4kb2m7rx');

    expect(error?.constraints?.matches).toBe('code must be 6 digits or a 10-character recovery code');
    expect(build('4829134')).not.toHaveLength(0);
    expect(build('')).not.toHaveLength(0);
  });

  it('rejects an empty current password (#570 S1)', () => {
    expect(build('482913', '')).not.toHaveLength(0);
  });
});
