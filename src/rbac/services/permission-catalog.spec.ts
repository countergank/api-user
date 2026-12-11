import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_PERMISSIONS } from './permission.service';
import { DEFAULT_ROLES } from './role.service';

/**
 * Parity guard between the runtime permission/role catalog and the copy that
 * `test/global-setup.js` seeds for the e2e environment (T9 / R2-002).
 *
 * The global setup is read as TEXT and never executed: running it would
 * connect to MongoDB and Redis from a unit suite. A drift between both copies
 * once let `session:read`/`session:revoke` exist only in the test seed, so the
 * admin-session routes worked in e2e while production seeding never created
 * their permissions.
 */
const GLOBAL_SETUP_PATH = resolve(__dirname, '..', '..', '..', 'test', 'global-setup.js');

/** Extracts the `const <constantName> = [ ... ];` array literal from the source text. */
function extractArrayBlock(source: string, constantName: string): string {
  const match = new RegExp(`const ${constantName} = \\[([\\s\\S]*?)\\];`).exec(source);
  if (!match) {
    throw new Error(`Array literal "${constantName}" not found in ${GLOBAL_SETUP_PATH}`);
  }
  return match[1];
}

/** Extracts the `name: '...'` values of one array block, in declaration order. */
function extractNames(block: string): string[] {
  const names: string[] = [];
  const namePattern = /name:\s*'([^']+)'/g;
  let match = namePattern.exec(block);
  while (match !== null) {
    names.push(match[1]);
    match = namePattern.exec(block);
  }
  return names;
}

/** Splits expected names into the entries missing from / extra in the global setup copy. */
function diffAgainstGlobalSetup(expected: string[], seeded: string[]) {
  const seededSet = new Set(seeded);
  const expectedSet = new Set(expected);
  return {
    missingInGlobalSetup: expected.filter((name) => !seededSet.has(name)),
    extraInGlobalSetup: seeded.filter((name) => !expectedSet.has(name)),
  };
}

describe('Permission catalog parity with test/global-setup.js (T9 / R2-002)', () => {
  const globalSetupSource = readFileSync(GLOBAL_SETUP_PATH, 'utf8');

  it('seeds exactly the permission names of DEFAULT_PERMISSIONS', () => {
    const seededPermissions = extractNames(extractArrayBlock(globalSetupSource, 'DEFAULT_PERMISSIONS'));
    const catalogPermissions = DEFAULT_PERMISSIONS.map((permission) => permission.name);

    // Non-empty guards: an extraction regression must not pass vacuously.
    expect(seededPermissions.length).toBeGreaterThan(0);
    expect(catalogPermissions.length).toBeGreaterThan(0);

    expect(diffAgainstGlobalSetup(catalogPermissions, seededPermissions)).toEqual({
      missingInGlobalSetup: [],
      extraInGlobalSetup: [],
    });
  });

  it('seeds exactly the role names of DEFAULT_ROLES', () => {
    const seededRoles = extractNames(extractArrayBlock(globalSetupSource, 'DEFAULT_ROLES'));
    const catalogRoles = DEFAULT_ROLES.map((role) => role.name);

    // Non-empty guards: an extraction regression must not pass vacuously.
    expect(seededRoles.length).toBeGreaterThan(0);
    expect(catalogRoles.length).toBeGreaterThan(0);

    expect(diffAgainstGlobalSetup(catalogRoles, seededRoles)).toEqual({
      missingInGlobalSetup: [],
      extraInGlobalSetup: [],
    });
  });
});
