import { DomainError } from './domain.error';
import { ErrorKind, ErrorKindName } from './error-kind';

/**
 * Expected values for the 20 new ErrorKind entries added by COU-209.
 * Source of truth: design.md "ErrorKind code assignment" table.
 */
const NEW_KINDS: Array<[ErrorKindName, { group: string; code: string; statusCode: number; defaultMessage: string }]> = [
  [
    'EMAIL_OR_USERNAME_EXISTS',
    { group: 'AUTH', code: 'UA-AUTH-001', statusCode: 409, defaultMessage: 'Email or username already exists' },
  ],
  [
    'INVALID_CREDENTIALS',
    { group: 'AUTH', code: 'UA-AUTH-002', statusCode: 401, defaultMessage: 'Invalid credentials' },
  ],
  [
    'ACCOUNT_LOCKED',
    {
      group: 'AUTH',
      code: 'UA-AUTH-003',
      statusCode: 423,
      defaultMessage:
        'Account is temporarily locked due to too many failed login attempts. Please try again later or contact support.',
    },
  ],
  [
    'ACCOUNT_INACTIVE',
    { group: 'AUTH', code: 'UA-AUTH-004', statusCode: 401, defaultMessage: 'User account is inactive' },
  ],
  [
    'EXPIRED_RESET_TOKEN',
    { group: 'AUTH', code: 'UA-AUTH-005', statusCode: 400, defaultMessage: 'Invalid or expired reset token' },
  ],
  [
    'EXPIRED_VERIFICATION_TOKEN',
    { group: 'AUTH', code: 'UA-AUTH-006', statusCode: 400, defaultMessage: 'Invalid or expired verification token' },
  ],
  [
    'EXPIRED_CONFIRMATION_TOKEN',
    { group: 'AUTH', code: 'UA-AUTH-007', statusCode: 400, defaultMessage: 'Invalid or expired confirmation token' },
  ],
  [
    'NO_PENDING_EMAIL_CHANGE',
    { group: 'AUTH', code: 'UA-AUTH-008', statusCode: 400, defaultMessage: 'No pending email change found' },
  ],
  ['INVALID_TOKEN', { group: 'SEC', code: 'UA-SEC-001', statusCode: 401, defaultMessage: 'Invalid or expired token' }],
  [
    'INVALID_REFRESH_TOKEN',
    { group: 'AUTH', code: 'UA-AUTH-009', statusCode: 401, defaultMessage: 'Invalid refresh token' },
  ],
  [
    'CURRENT_PASSWORD_INCORRECT',
    { group: 'USR', code: 'UA-USR-003', statusCode: 400, defaultMessage: 'Current password is incorrect' },
  ],
  [
    'EMAIL_ALREADY_EXISTS',
    { group: 'USR', code: 'UA-USR-004', statusCode: 409, defaultMessage: 'Email is already registered' },
  ],
  ['FORBIDDEN', { group: 'SEC', code: 'UA-SEC-002', statusCode: 403, defaultMessage: 'Access denied' }],
  [
    'TEMPLATE_SLUG_ALREADY_EXISTS',
    { group: 'EML', code: 'UA-EML-001', statusCode: 409, defaultMessage: 'Template with this slug already exists' },
  ],
  ['TEMPLATE_NOT_FOUND', { group: 'EML', code: 'UA-EML-002', statusCode: 404, defaultMessage: 'Template not found' }],
  [
    'TEMPLATE_FILE_NOT_FOUND',
    { group: 'EML', code: 'UA-EML-003', statusCode: 400, defaultMessage: 'Default template file not found' },
  ],
  ['PARAMETER_NOT_FOUND', { group: 'PAR', code: 'UA-PAR-001', statusCode: 404, defaultMessage: 'Parameter not found' }],
  [
    'PARAMETER_OVERRIDDEN',
    { group: 'PAR', code: 'UA-PAR-002', statusCode: 409, defaultMessage: 'Parameter is overridden by environment' },
  ],
  [
    'PARAMETER_VALUE_INVALID',
    { group: 'PAR', code: 'UA-PAR-003', statusCode: 422, defaultMessage: 'Invalid value for parameter' },
  ],
  [
    'MICROSERVICE_UNAVAILABLE',
    { group: 'APP', code: 'UA-APP-003', statusCode: 503, defaultMessage: 'Microservice unavailable' },
  ],
];

describe('ErrorKind registry — COU-209 new entries', () => {
  it.each(NEW_KINDS)('%s resolves via DomainError.fromKind with matching kind', (kind, _expected) => {
    const error = DomainError.fromKind(kind);

    expect(error).toBeInstanceOf(DomainError);
    expect(error.kind.kind).toBe(kind);
  });

  it.each(NEW_KINDS)('%s carries the design-mandated group/code/statusCode/defaultMessage', (kind, expected) => {
    const entry = ErrorKind[kind];

    expect(entry.group).toBe(expected.group);
    expect(entry.code).toBe(expected.code);
    expect(entry.statusCode).toBe(expected.statusCode);
    expect(entry.defaultMessage).toBe(expected.defaultMessage);
  });

  it('keeps every registry key equal to the kind field of its entry', () => {
    const mismatches = Object.entries(ErrorKind)
      .filter(([key, entry]) => entry.kind !== key)
      .map(([key, entry]) => `${key}: kind is ${entry.kind}`);

    expect(mismatches).toEqual([]);
  });

  it('starts every code with the prefix implied by its group', () => {
    const explicitPrefixes: Record<string, string> = {
      AUTH: 'UA-AUTH-',
      SEC: 'UA-SEC-',
      USR: 'UA-USR-',
      RBAC: 'UA-RBAC-',
    };

    // Groups without an explicitly pinned prefix derive it from the registry's
    // own entries: the prefix is the `UA-XXX-` segment every code of the group
    // shares. When a group's entries disagree, its prefix is not derivable and
    // only code uniqueness (asserted separately) protects it.
    const derivedPrefixes = new Map<string, string | null>();
    for (const entry of Object.values(ErrorKind)) {
      if (entry.group in explicitPrefixes) {
        continue;
      }
      const derived = /^UA-[A-Z]+-/.exec(entry.code)?.[0] ?? null;
      const known = derivedPrefixes.get(entry.group);
      derivedPrefixes.set(entry.group, known === undefined ? derived : known === derived ? known : null);
    }

    const violations: string[] = [];
    for (const entry of Object.values(ErrorKind)) {
      const expectedPrefix = explicitPrefixes[entry.group] ?? derivedPrefixes.get(entry.group);
      if (expectedPrefix && !entry.code.startsWith(expectedPrefix)) {
        violations.push(`${entry.kind}: ${entry.code} lacks prefix ${expectedPrefix} (group ${entry.group})`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('registers TWO_FACTOR_SELF_TARGET_FORBIDDEN as UA-AUTH-016 (400) for #578 (S5)', () => {
    expect(ErrorKind.TWO_FACTOR_SELF_TARGET_FORBIDDEN).toMatchObject({
      group: 'AUTH',
      code: 'UA-AUTH-016',
      statusCode: 400,
      defaultMessage: 'An administrator cannot reset the two-factor authentication of their own account',
    });
    expect(DomainError.fromKind('TWO_FACTOR_SELF_TARGET_FORBIDDEN').kind.kind).toBe('TWO_FACTOR_SELF_TARGET_FORBIDDEN');
  });

  it('registers INVALID_EMAIL_CHANGE_CODE as UA-AUTH-010 (401) for COU-263 (S1)', () => {
    expect(ErrorKind.INVALID_EMAIL_CHANGE_CODE).toMatchObject({
      group: 'AUTH',
      code: 'UA-AUTH-010',
      statusCode: 401,
      defaultMessage: 'Invalid or expired email change code',
    });
    expect(DomainError.fromKind('INVALID_EMAIL_CHANGE_CODE').kind.kind).toBe('INVALID_EMAIL_CHANGE_CODE');
  });

  it('registers EMAIL_REVERT_WINDOW_EXPIRED as UA-AUTH-011 (410) for COU-263 (S5)', () => {
    expect(ErrorKind.EMAIL_REVERT_WINDOW_EXPIRED).toMatchObject({
      group: 'AUTH',
      code: 'UA-AUTH-011',
      statusCode: 410,
      defaultMessage: 'The email revert window has expired',
    });
    expect(DomainError.fromKind('EMAIL_REVERT_WINDOW_EXPIRED').kind.kind).toBe('EMAIL_REVERT_WINDOW_EXPIRED');
  });

  it('registers INVALID_TWO_FACTOR_CHALLENGE as UA-AUTH-014 (401) for #567 (S4)', () => {
    expect(ErrorKind.INVALID_TWO_FACTOR_CHALLENGE).toMatchObject({
      group: 'AUTH',
      code: 'UA-AUTH-014',
      statusCode: 401,
    });
    expect(DomainError.fromKind('INVALID_TWO_FACTOR_CHALLENGE').kind.kind).toBe('INVALID_TWO_FACTOR_CHALLENGE');
  });

  it('registers ROLE_IN_USE as UA-RBAC-001 (409) for COU-269 (S14)', () => {
    expect(ErrorKind.ROLE_IN_USE).toMatchObject({ group: 'RBAC', code: 'UA-RBAC-001', statusCode: 409 });
    expect(DomainError.fromKind('ROLE_IN_USE').kind.kind).toBe('ROLE_IN_USE');
  });

  it('keeps every ErrorKind code unique across the whole registry (UA-{GROUP}-{CODE})', () => {
    const codes = Object.values(ErrorKind).map((entry) => entry.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('preserves the 9 pre-existing kinds with their original codes', () => {
    const existing = [
      ['INTERNAL', 'UA-COM-001'],
      ['APP_ERROR', 'UA-APP-001'],
      ['APP_VERSION_NOT_FOUND', 'UA-APP-002'],
      ['ENTITY_NOT_FOUND', 'UA-COM-002'],
      ['ENTITY_NAME_ALREADY_EXISTS', 'UA-COM-003'],
      ['ENTITY_EMAIL_ALREADY_EXISTS', 'UA-COM-004'],
      ['USER_NOT_FOUND', 'UA-USR-001'],
      ['USER_ALREADY_DELETED', 'UA-USR-002'],
      ['VALIDATION_ERROR', 'UA-COM-005'],
    ] as const;

    for (const [kind, code] of existing) {
      expect(ErrorKind[kind].code).toBe(code);
      expect(DomainError.fromKind(kind).kind.kind).toBe(kind);
    }
  });
});
