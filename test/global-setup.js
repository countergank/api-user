const { MongoClient } = require('mongodb');
const Redis = require('ioredis');
const { loadTestEnv, getTestMongoUri } = require('./helpers/test-env');

const DEFAULT_PERMISSIONS = [
  { name: 'user:create', description: 'Create users', category: 'user' },
  { name: 'user:read', description: 'Read users', category: 'user' },
  { name: 'user:update', description: 'Update users', category: 'user' },
  { name: 'user:delete', description: 'Delete users', category: 'user' },
  { name: 'user:unlock', description: 'Unlock user accounts', category: 'user' },
  { name: 'user:two-factor-reset', description: 'Reset two-factor authentication of other users', category: 'user' },
  { name: 'session:read', description: 'Read active sessions of users', category: 'user' },
  { name: 'session:revoke', description: 'Revoke active sessions of users', category: 'user' },
  { name: 'role:create', description: 'Create roles', category: 'system' },
  { name: 'role:read', description: 'Read roles', category: 'system' },
  { name: 'role:update', description: 'Update roles', category: 'system' },
  { name: 'role:delete', description: 'Delete roles', category: 'system' },
  { name: 'permission:create', description: 'Create permissions', category: 'system' },
  { name: 'permission:read', description: 'Read permissions', category: 'system' },
  { name: 'permission:update', description: 'Update permissions', category: 'system' },
  { name: 'permission:delete', description: 'Delete permissions', category: 'system' },
  { name: 'parameter:read', description: 'Read system parameters', category: 'system' },
  { name: 'parameter:update', description: 'Update system parameters', category: 'system' },
  { name: 'cache:read', description: 'Read cache metrics', category: 'system' },
  { name: 'audit:read', description: 'Read audit logs', category: 'system' },
  { name: 'email:read', description: 'Read email templates', category: 'system' },
  { name: 'email:create', description: 'Create email templates', category: 'system' },
  { name: 'email:update', description: 'Update email templates', category: 'system' },
  { name: 'email:delete', description: 'Delete email templates', category: 'system' },
  { name: 'email:send', description: 'Send emails', category: 'system' },
  { name: 'i18n:reload', description: 'Reload i18n translations', category: 'system' },
];

const DEFAULT_ROLES = [
  { name: 'admin', description: 'Administrator with full access', permissionIds: ['*'], isSystem: true, isDefault: false },
  { name: 'user', description: 'Standard user with basic permissions', permissionIds: ['user:read', 'user:update'], isSystem: true, isDefault: true },
  { name: 'viewer', description: 'Read-only user', permissionIds: ['user:read'], isSystem: true, isDefault: false },
];

module.exports = async function () {
  // globalSetup runs BEFORE setupFiles, so resolve the same environment the app
  // under test will use (`.env.local.testing` locally, CI-safe defaults in CI)
  // instead of hardcoding the development database.
  const envFile = loadTestEnv();
  const mongoUri = getTestMongoUri();
  console.log(
    `[global-setup] Target database "${process.env.DATABASE_NAME}" on ${process.env.DATABASE_HOST}:${process.env.DATABASE_PORT} (env file: ${envFile ?? 'none, using defaults'})`,
  );

  // Flush Redis cache so stale cached data from previous runs doesn't mask
  // freshly seeded DB state (e.g. empty permissions/roles arrays cached by a
  // prior e2e run).
  const redis = new Redis({ host: 'localhost', port: 6379, maxRetriesPerRequest: 1 });
  try {
    await redis.flushall();
    console.log('[global-setup] Redis cache flushed');
  } catch (err) {
    console.log('[global-setup] Redis flush skipped (not critical):', err.message);
  } finally {
    redis.disconnect();
  }

  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000 });

  try {
    await client.connect();
    const db = client.db();

    const defaultPermissionNames = DEFAULT_PERMISSIONS.map((permission) => permission.name);
    const existingPermissionNames = await db
      .collection('permissions')
      .distinct('name', { name: { $in: defaultPermissionNames } });
    const missingPermissions = DEFAULT_PERMISSIONS.filter(
      (permission) => !existingPermissionNames.includes(permission.name),
    );
    if (missingPermissions.length > 0) {
      await db.collection('permissions').insertMany(missingPermissions);
      console.log(`[global-setup] Seeded ${missingPermissions.length} missing default permissions`);
    }

    const roleCount = await db.collection('roles').countDocuments();
    if (roleCount === 0) {
      await db.collection('roles').insertMany(DEFAULT_ROLES);
      console.log(`[global-setup] Seeded ${DEFAULT_ROLES.length} default roles`);
    }
  } catch (err) {
    console.error('[global-setup] Failed to seed DB:', err.message);
    throw err;
  } finally {
    await client.close();
  }
};
