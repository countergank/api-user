import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuditLogFilterDTO } from './audit-log-filter.dto';

async function validateFilter(raw: Record<string, unknown>) {
  const dto = plainToInstance(AuditLogFilterDTO, raw);
  const errors = await validate(dto);

  return { dto, errors };
}

describe(AuditLogFilterDTO.name, () => {
  it('accepts date-only and full ISO timestamps on from and to', async () => {
    const dateOnly = await validateFilter({ from: '2026-12-28', to: '2026-12-29' });

    expect(dateOnly.errors).toHaveLength(0);
    expect(dateOnly.dto.from).toBeInstanceOf(Date);
    expect(dateOnly.dto.from?.toISOString()).toBe('2026-12-28T00:00:00.000Z');
    expect(dateOnly.dto.to).toBeInstanceOf(Date);
    expect(dateOnly.dto.to?.toISOString()).toBe('2026-12-29T00:00:00.000Z');

    const timestamps = await validateFilter({
      from: '2024-01-01T00:00:00.000Z',
      to: '2024-12-31T23:59:59.999Z',
    });

    expect(timestamps.errors).toHaveLength(0);
    expect(timestamps.dto.from?.toISOString()).toBe('2024-01-01T00:00:00.000Z');
    expect(timestamps.dto.to?.toISOString()).toBe('2024-12-31T23:59:59.999Z');
  });

  it('rejects an invalid date on from and on to', async () => {
    const invalidFrom = await validateFilter({ from: 'not-a-date' });

    expect(invalidFrom.errors).toHaveLength(1);
    expect(invalidFrom.errors[0].property).toBe('from');

    const invalidTo = await validateFilter({ to: 'not-a-date' });

    expect(invalidTo.errors).toHaveLength(1);
    expect(invalidTo.errors[0].property).toBe('to');
  });

  it('leaves from and to undefined when they are not sent', async () => {
    const { dto, errors } = await validateFilter({ page: '1', limit: '20' });

    expect(errors).toHaveLength(0);
    expect(dto.from).toBeUndefined();
    expect(dto.to).toBeUndefined();
  });

  it('rejects date strings that JavaScript parses but ISO 8601 does not allow', async () => {
    const slash = await validateFilter({ from: '12/28/2026' });

    expect(slash.errors).toHaveLength(1);
    expect(slash.errors[0].property).toBe('from');

    const monthName = await validateFilter({ to: 'Dec 28, 2026' });

    expect(monthName.errors).toHaveLength(1);
    expect(monthName.errors[0].property).toBe('to');
  });

  it('rejects a range where from is after to', async () => {
    const { errors } = await validateFilter({ from: '2026-12-29', to: '2026-12-28' });

    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('to');
    expect(Object.keys(errors[0].constraints ?? {})).toEqual(['FROM_AFTER_TO']);
  });

  it('accepts a range whose bounds are equal and a range with only one bound', async () => {
    const sameDay = await validateFilter({ from: '2026-12-28', to: '2026-12-28' });
    expect(sameDay.errors).toHaveLength(0);

    const onlyFrom = await validateFilter({ from: '2026-12-28' });
    expect(onlyFrom.errors).toHaveLength(0);

    const onlyTo = await validateFilter({ to: '2026-12-28' });
    expect(onlyTo.errors).toHaveLength(0);
  });

  it('still accepts the remaining filters alongside a date range', async () => {
    const { dto, errors } = await validateFilter({
      userId: '507f191e810c19729de860ea',
      action: 'user.create',
      resource: 'user',
      ipAddress: '192.168.1.1',
      from: '2026-01-01',
      to: '2026-05-01',
      page: '2',
      limit: '50',
    });

    expect(errors).toHaveLength(0);
    expect(dto).toEqual(
      expect.objectContaining({
        userId: '507f191e810c19729de860ea',
        action: 'user.create',
        resource: 'user',
        ipAddress: '192.168.1.1',
        page: 2,
        limit: 50,
      }),
    );
  });
});
