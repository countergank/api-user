import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { Permission, PermissionCategory } from '../entities/permission.entity';
import { AuditAction } from '../../common/audit/audit.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { CacheService } from '../../config/cache';

const PERM_ALL_KEY = 'rbac:permissions:all';
const PERM_NAME_PREFIX = 'rbac:permissions:name:';
const PERM_TTL_MS = 900_000; // 15 minutes

export const DEFAULT_PERMISSIONS = [
  { name: 'user:create', description: 'Create users', category: PermissionCategory.USER },
  { name: 'user:read', description: 'Read users', category: PermissionCategory.USER },
  { name: 'user:update', description: 'Update users', category: PermissionCategory.USER },
  { name: 'user:delete', description: 'Delete users', category: PermissionCategory.USER },
  { name: 'user:unlock', description: 'Unlock user accounts', category: PermissionCategory.USER },
  {
    name: 'user:two-factor-reset',
    description: 'Reset two-factor authentication of other users',
    category: PermissionCategory.USER,
  },
  { name: 'session:read', description: 'Read active sessions of users', category: PermissionCategory.USER },
  { name: 'session:revoke', description: 'Revoke active sessions of users', category: PermissionCategory.USER },
  { name: 'role:create', description: 'Create roles', category: PermissionCategory.SYSTEM },
  { name: 'role:read', description: 'Read roles', category: PermissionCategory.SYSTEM },
  { name: 'role:update', description: 'Update roles', category: PermissionCategory.SYSTEM },
  { name: 'role:delete', description: 'Delete roles', category: PermissionCategory.SYSTEM },
  { name: 'permission:create', description: 'Create permissions', category: PermissionCategory.SYSTEM },
  { name: 'permission:read', description: 'Read permissions', category: PermissionCategory.SYSTEM },
  { name: 'permission:update', description: 'Update permissions', category: PermissionCategory.SYSTEM },
  { name: 'permission:delete', description: 'Delete permissions', category: PermissionCategory.SYSTEM },
  { name: 'parameter:read', description: 'Read system parameters', category: PermissionCategory.SYSTEM },
  { name: 'parameter:update', description: 'Update system parameters', category: PermissionCategory.SYSTEM },
  { name: 'cache:read', description: 'Read cache metrics', category: PermissionCategory.SYSTEM },
  { name: 'audit:read', description: 'Read audit logs', category: PermissionCategory.SYSTEM },
  { name: 'email:read', description: 'Read email templates', category: PermissionCategory.SYSTEM },
  { name: 'email:create', description: 'Create email templates', category: PermissionCategory.SYSTEM },
  { name: 'email:update', description: 'Update email templates', category: PermissionCategory.SYSTEM },
  { name: 'email:delete', description: 'Delete email templates', category: PermissionCategory.SYSTEM },
  { name: 'email:send', description: 'Send emails', category: PermissionCategory.SYSTEM },
  { name: 'i18n:reload', description: 'Reload i18n translations', category: PermissionCategory.SYSTEM },
];

/**
 * Detects a MongoDB duplicate-key error (code `11000`).
 *
 * `insertMany(..., { ordered: false })` keeps inserting the remaining documents
 * when one collides, but still rejects with a bulk write error carrying the
 * duplicate. Seeding tolerates it: an already-existing permission is not a
 * failure, so a concurrent seeder (bootstrap vs. test global setup) cannot abort
 * the whole seed.
 */
function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const candidate = error as { code?: number; writeErrors?: Array<{ err?: { code?: number } }> };

  if (candidate.code === 11000) {
    return true;
  }

  return (
    Array.isArray(candidate.writeErrors) &&
    candidate.writeErrors.length > 0 &&
    candidate.writeErrors.every((writeError) => writeError?.err?.code === 11000)
  );
}

@Injectable()
export class PermissionService {
  private readonly logger = new Logger(PermissionService.name);

  constructor(
    @InjectModel(Permission.name) private permissionModel: Model<Permission>,
    private readonly cacheService: CacheService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async findAll(): Promise<Permission[]> {
    try {
      const cached = await this.cacheService.get<Permission[]>(PERM_ALL_KEY);
      if (cached !== undefined) return cached;
    } catch {
      this.logger.warn('Cache get failed for permissions:all, falling back to DB');
    }

    const perms = await this.permissionModel.find().exec();

    try {
      await this.cacheService.set(PERM_ALL_KEY, perms, PERM_TTL_MS);
    } catch {
      this.logger.warn('Cache set failed for permissions:all');
    }

    return perms;
  }

  async findByIds(ids: string[]): Promise<Permission[]> {
    return this.permissionModel.find({ _id: { $in: ids } }).exec();
  }

  async findByNames(names: string[]): Promise<Permission[]> {
    if (names.length === 0) return [];

    const results: Permission[] = [];
    const missingNames: string[] = [];

    // Check cache for each name individually
    for (const name of names) {
      const cacheKey = `${PERM_NAME_PREFIX}${name}`;
      try {
        const cached = await this.cacheService.get<Permission>(cacheKey);
        if (cached !== undefined) {
          results.push(cached);
          continue;
        }
      } catch {
        this.logger.warn(`Cache get failed for ${cacheKey}, treating as miss`);
      }
      missingNames.push(name);
    }

    // Query DB only for missing names
    if (missingNames.length > 0) {
      const dbPerms = await this.permissionModel.find({ name: { $in: missingNames } }).exec();
      const dbPermMap = new Map(dbPerms.map((p) => [p.name, p]));

      for (const name of missingNames) {
        const perm = dbPermMap.get(name) ?? null;
        results.push(perm as Permission);
        try {
          await this.cacheService.set(`${PERM_NAME_PREFIX}${name}`, perm, PERM_TTL_MS);
        } catch {
          this.logger.warn(`Cache set failed for ${PERM_NAME_PREFIX}${name}`);
        }
      }
    }

    return results;
  }

  async findByName(name: string): Promise<Permission | null> {
    const cacheKey = `${PERM_NAME_PREFIX}${name}`;

    try {
      const cached = await this.cacheService.get<Permission | null>(cacheKey);
      if (cached !== undefined) return cached;
    } catch {
      this.logger.warn(`Cache get failed for ${cacheKey}, falling back to DB`);
    }

    const perm = await this.permissionModel.findOne({ name }).exec();

    try {
      await this.cacheService.set(cacheKey, perm, PERM_TTL_MS);
    } catch {
      this.logger.warn(`Cache set failed for ${cacheKey}`);
    }

    return perm;
  }

  @AuditAction({
    action: 'permission.create',
    resource: 'permission',
    getResourceId: (result) => (result as Permission)._id.toString(),
    getAfter: (result) => {
      const p = result as Permission;
      return { permissionId: p._id.toString(), name: p.name };
    },
  })
  async create(permissionData: Partial<Permission>): Promise<Permission> {
    if (permissionData.name !== undefined) {
      const existing = await this.findByName(permissionData.name);
      if (existing) {
        throw DomainError.fromKind('ENTITY_NAME_ALREADY_EXISTS');
      }
    }

    const permission = new this.permissionModel(permissionData);

    let saved: Permission;
    try {
      saved = await permission.save();
    } catch (error) {
      // A concurrent create can slip past the findByName check and collide
      // with the unique index; the client still deserves the 409, not a raw 500.
      if (isDuplicateKeyError(error)) {
        throw DomainError.fromKind('ENTITY_NAME_ALREADY_EXISTS');
      }
      throw error;
    }

    this.invalidatePermissionCaches('permission create');

    return saved;
  }

  /**
   * Edits the documentation and the active flag of a permission (S4).
   *
   * Only `description`, `category` and `isActive` are writable: `name` is the
   * identity roles reference, so a smuggled rename is dropped here instead of
   * reaching the unique index as a raw 500. Role assignments are never touched
   * by this update (S5); deactivating a permission only stops it from being
   * granted anew.
   *
   * @throws DomainError ENTITY_NOT_FOUND (UA-COM-002, 404) when the permission
   * does not exist.
   */
  async update(
    permissionId: string,
    changes: Partial<Pick<Permission, 'description' | 'category' | 'isActive'>>,
  ): Promise<Permission> {
    // A malformed id would reach Mongo as a CastError (500); it is still just
    // a permission that does not exist.
    if (!isValidObjectId(permissionId)) {
      throw DomainError.fromKind('ENTITY_NOT_FOUND');
    }

    const editable: Partial<Permission> = {};
    if (changes.description !== undefined) editable.description = changes.description;
    if (changes.category !== undefined) editable.category = changes.category;
    if (changes.isActive !== undefined) editable.isActive = changes.isActive;

    const updated = await this.permissionModel.findByIdAndUpdate(permissionId, editable, { new: true }).exec();
    if (!updated) {
      throw DomainError.fromKind('ENTITY_NOT_FOUND');
    }

    this.invalidatePermissionCaches('permission update');

    return updated;
  }

  async createMany(
    permissionsData: { name: string; description: string; category: PermissionCategory }[],
  ): Promise<Permission[]> {
    let result: Permission[] = [];

    try {
      // `ordered: false` keeps one duplicate from aborting the rest of the batch.
      result = (await this.permissionModel.insertMany(permissionsData, {
        ordered: false,
      })) as unknown as Permission[];
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      // A concurrent seeder may have inserted the same permission between the
      // read and the insert. Already-existing permissions are benign.
      this.logger.warn(
        'Tolerated duplicate-key permission inserts during seeding; already-existing permissions are not a failure',
      );
    }

    this.invalidatePermissionCaches('permission createMany');

    return result;
  }

  async seedDefaultPermissions(): Promise<void> {
    const defaultNames = DEFAULT_PERMISSIONS.map((permission) => permission.name);
    const existing = await this.permissionModel.find({ name: { $in: defaultNames } }, { name: 1 }).exec();
    const existingNames = new Set(existing.map((permission) => permission.name));
    const missing = DEFAULT_PERMISSIONS.filter((permission) => !existingNames.has(permission.name));

    if (missing.length === 0) {
      return;
    }

    await this.createMany(missing);
  }

  /**
   * Best-effort permission-cache invalidation for a completed write.
   *
   * Reactive: emits cache.invalidate.rbac; CacheService performs the Redis
   * deletions. MongoDB is the source of truth and a stale permission cache is
   * strictly more restrictive (a revoked grant can only linger, never a new
   * one), so letting the write succeed cannot widen access.
   */
  private invalidatePermissionCaches(operation: string): void {
    this.logger.debug(`Invalidating permission cache after ${operation}`);
    this.eventEmitter.emit('cache.invalidate.rbac', { pattern: 'cache:rbac:*' });
  }
}
