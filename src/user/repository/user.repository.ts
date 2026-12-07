import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { DomainError } from '../../common/errors/domain.error';
import { escapeRegExp, isLocal } from '../../common/utils';
import { EncodeService } from '../../encode/encode.service';
import { SORTABLE_FIELDS, toMongoSort } from '../dto/pagination-query.dto';
import { UserMetrics } from '../dto/user-metrics.dto';
import { User, UserRole } from '../entities/user.entity';

const DAY_MS = 24 * 60 * 60 * 1000;
const METRICS_WINDOW_DAYS = 30;

type MetricsFacetResult = Record<Exclude<keyof UserMetrics, 'roleDistribution'>, { count: number }[]> & {
  roleDistribution?: { _id: string; count: number }[];
};

@Injectable()
export class UserRepository implements OnApplicationBootstrap {
  private readonly logger = new Logger(UserRepository.name);
  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    private readonly encodeService: EncodeService,
  ) {}

  onApplicationBootstrap() {
    if (isLocal()) {
      this.populateUsers().catch((error) => this.logger.error(error));
    }
  }

  private async populateUsers(): Promise<User> {
    try {
      return await this.createWithRole({
        name: 'User',
        lastName: 'Root',
        email: 'countergank.ti@gmail.com',
        userName: 'root',
        password: 'password',
        role: UserRole.ADMIN,
        permissions: ['*'],
        isActive: true,
      });
    } catch (error) {
      this.logger.error(error);
      throw DomainError.fromKind('INTERNAL', { message: 'Failed to populate root user' });
    }
  }

  async existsByName(name: string): Promise<boolean> {
    const exists = await this.userModel.exists({ userName: name }).exec();
    return Boolean(exists);
  }

  async existsByEmail(email: string): Promise<boolean> {
    const exists = await this.userModel.exists({ email }).exec();
    return Boolean(exists);
  }

  async existsByEmailExcludingSelf(email: string, excludeId: string): Promise<boolean> {
    const exists = await this.userModel.exists({ email, _id: { $ne: excludeId } }).exec();
    return Boolean(exists);
  }

  async existsByNameExcludingSelf(name: string, excludeId: string): Promise<boolean> {
    const exists = await this.userModel.exists({ userName: name, _id: { $ne: excludeId } }).exec();
    return Boolean(exists);
  }

  async create(user: User): Promise<User> {
    user.password = this.encodeService.hash(user.password);
    const newUser = new this.userModel(user);
    return newUser.save();
  }

  async createWithRole(data: {
    email: string;
    userName: string;
    password: string;
    name: string;
    lastName: string;
    role: UserRole;
    permissions: string[];
    isActive: boolean;
  }): Promise<User> {
    const user = new this.userModel({
      ...data,
      password: this.encodeService.hash(data.password),
    });
    return user.save();
  }

  async findById(
    id: string,
    opts?: {
      includePassword?: boolean;
      includeTwoFactorSecret?: boolean;
      includeRecoveryCodeHashes?: boolean;
      includeTwoFactorEmailCode?: boolean;
    },
  ): Promise<User | null> {
    const query = this.userModel.findById(id);
    if (opts?.includePassword) {
      query.select('+password');
    }
    if (opts?.includeTwoFactorSecret) {
      query.select('+twoFactorSecret');
    }
    if (opts?.includeRecoveryCodeHashes) {
      query.select('+recoveryCodeHashes');
    }
    if (opts?.includeTwoFactorEmailCode) {
      query.select(
        '+twoFactorEmailCodeHash +twoFactorEmailCodeExpires +twoFactorEmailCodeAttempts +twoFactorEmailCodeSentAt',
      );
    }
    return query.exec();
  }

  async findByEmail(email: string, opts?: { includePassword?: boolean }): Promise<User | null> {
    const query = this.userModel.findOne({ email });
    if (opts?.includePassword) {
      query.select('+password');
    }
    return query.exec();
  }

  async findByResetToken(token: string): Promise<User | null> {
    return this.userModel
      .findOne({
        resetPasswordToken: token,
        resetPasswordExpires: { $gt: new Date() },
      })
      .exec();
  }

  async findByEmailVerificationToken(token: string): Promise<User | null> {
    return this.userModel
      .findOne({
        emailVerificationToken: token,
        emailVerificationExpires: { $gt: new Date() },
      })
      .exec();
  }

  async findByPendingEmailToken(token: string): Promise<User | null> {
    return this.userModel
      .findOne({
        pendingEmailToken: token,
        pendingEmailExpires: { $gt: new Date() },
      })
      .exec();
  }

  /**
   * Finds the user holding the revert token, regardless of the window (S5).
   *
   * Expiry is deliberately not part of the query: the caller has to tell an
   * expired window (410) from an unknown token (401) and from an already
   * reverted change (200, idempotent — S6).
   */
  async findByEmailRevertToken(token: string): Promise<User | null> {
    return this.userModel.findOne({ emailRevertToken: token }).exec();
  }

  async findAll(): Promise<User[]> {
    return this.userModel.find().exec();
  }

  async findIdsByRole(role: UserRole): Promise<string[]> {
    const users = await this.userModel.find({ role }).select('_id').exec();
    return users.map((user) => user._id.toString());
  }

  /**
   * @param session — optional transaction session; without it the write commits
   * on its own.
   */
  async update(id: string, data: Partial<User>, session?: ClientSession): Promise<User> {
    // If password is being updated, use save() to trigger pre-save hooks for hashing
    if (data.password) {
      const query = this.userModel.findById(id);
      if (session) {
        query.session(session);
      }
      const user = await query.exec();
      if (!user) {
        throw DomainError.fromKind('USER_NOT_FOUND', { message: `User ${id} not found` });
      }
      user.set(data);
      return user.save({ session });
    }

    // Filter out undefined values — Mongoose findByIdAndUpdate ignores them,
    // which is the correct behavior: undefined means "don't touch this field."
    // Callers that need to explicitly remove fields should use unsetFields().
    const defined = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));

    return this.userModel.findByIdAndUpdate(id, defined, { new: true, session }).exec();
  }

  /**
   * Atomically increments the durable session epoch (S16/S17).
   *
   * `$inc` is applied by the server, so concurrent bumps stay monotonic instead
   * of overwriting each other with a stale read-modify-write value. Pass the
   * transaction `session` so the bump commits together with the credential
   * change it must invalidate.
   *
   * @returns the updated user, or `null` when the document does not exist.
   */
  async bumpSessionEpoch(id: string, session?: ClientSession): Promise<User | null> {
    return this.userModel.findByIdAndUpdate(id, { $inc: { sessionEpoch: 1 } }, { new: true, session }).exec();
  }

  /**
   * Explicitly remove fields from a user document (uses MongoDB $unset).
   * Use when you need to actually delete fields, not just skip them.
   */
  async unsetFields(id: string, fields: string[], session?: ClientSession): Promise<User> {
    const $unset = Object.fromEntries(fields.map((f) => [f, 1]));
    return this.userModel.findByIdAndUpdate(id, { $unset }, { new: true, session }).exec();
  }

  /**
   * Counts one failed TOTP activation and keeps the factor disabled in a
   * single server-side write: `$inc` is applied by the server, so concurrent
   * failures can never overwrite each other with a stale read-modify-write
   * count.
   *
   * @returns the updated user, or `null` when the document does not exist.
   */
  async incrementTwoFactorAttempts(id: string): Promise<User | null> {
    return this.userModel
      .findByIdAndUpdate(id, { $inc: { twoFactorAttempts: 1 }, $set: { twoFactorEnabled: false } }, { new: true })
      .exec();
  }

  /**
   * Destroys a TOTP enrollment in one atomic write: the secret ciphertext is
   * `$unset` together with `$set` of the disabled flag and the reset attempt
   * counter, so a reader can never observe half a purge. The emailed fallback
   * code state (#569) dies with the factor: a fallback for a disabled factor
   * must not survive.
   *
   * @returns the updated user, or `null` when the document does not exist.
   */
  async purgeTwoFactorEnrollment(id: string): Promise<User | null> {
    return this.userModel
      .findByIdAndUpdate(
        id,
        {
          $unset: {
            twoFactorSecret: 1,
            recoveryCodeHashes: 1,
            twoFactorEmailCodeHash: 1,
            twoFactorEmailCodeExpires: 1,
            twoFactorEmailCodeSentAt: 1,
          },
          $set: { twoFactorEnabled: false, twoFactorAttempts: 0, twoFactorEmailCodeAttempts: 0 },
        },
        { new: true },
      )
      .exec();
  }

  /**
   * Starts (or restarts) a TOTP enrollment in one atomic write: the filter
   * requires the factor to be disabled, so a concurrent activate that flips
   * the flag between the caller's read and this write matches nothing and
   * returns null instead of clobbering the active secret (#574).
   *
   * @returns the updated user, or `null` when the document does not exist or
   * the factor is already active.
   */
  async startTwoFactorEnrollment(id: string, encryptedSecret: string): Promise<User | null> {
    return this.userModel
      .findOneAndUpdate(
        { _id: id, twoFactorEnabled: { $ne: true } },
        { $set: { twoFactorSecret: encryptedSecret, twoFactorEnabled: false, twoFactorAttempts: 0 } },
        { new: true },
      )
      .exec();
  }

  /**
   * Consumes one recovery code in a single atomic write: the filter requires
   * the hash to still be present and `$pull` removes it, so a code already
   * consumed — or invalidated by a regeneration that replaced the array —
   * matches nothing and returns null. Two concurrent submissions of the same
   * code cannot both succeed: `findOneAndUpdate` serializes on the document.
   *
   * @returns the updated user, or `null` when the code is not consumable.
   */
  async consumeRecoveryCode(id: string, hash: string): Promise<User | null> {
    return this.userModel
      .findOneAndUpdate(
        { _id: id, recoveryCodeHashes: hash },
        { $pull: { recoveryCodeHashes: hash } },
        { new: true },
      )
      .exec();
  }

  /**
   * Replaces the whole recovery-code set in one write, which invalidates
   * every previous code by construction.
   *
   * @returns the updated user, or `null` when the document does not exist.
   */
  async replaceRecoveryCodes(id: string, hashes: string[]): Promise<User | null> {
    return this.userModel
      .findByIdAndUpdate(id, { $set: { recoveryCodeHashes: hashes } }, { new: true })
      .exec();
  }

  /**
   * Re-adds a hash after a failed challenge claim: the consuming `$pull`
   * committed, but a concurrent submission won the challenge, so the code
   * must stay live. `$addToSet` keeps the set duplicate-free.
   *
   * @returns the updated user, or `null` when the document does not exist.
   */
  async restoreRecoveryCode(id: string, hash: string): Promise<User | null> {
    return this.userModel
      .findByIdAndUpdate(id, { $addToSet: { recoveryCodeHashes: hash } }, { new: true })
      .exec();
  }

  /**
   * Consumes the emailed second-factor code in a single atomic write (#569):
   * the filter matches only a live code with that exact hash and `$unset`
   * removes it, so an expired, already-spent or concurrent second submission
   * matches nothing and returns null.
   *
   * @returns the updated user, or `null` when the code is not consumable.
   */
  async consumeTwoFactorEmailCode(id: string, hash: string): Promise<User | null> {
    return this.userModel
      .findOneAndUpdate(
        { _id: id, twoFactorEmailCodeHash: hash, twoFactorEmailCodeExpires: { $gt: new Date() } },
        {
          $unset: { twoFactorEmailCodeHash: 1, twoFactorEmailCodeExpires: 1 },
          $set: { twoFactorEmailCodeAttempts: 0 },
        },
        { new: true },
      )
      .exec();
  }

  /**
   * Re-arms a consumed emailed code after a lost challenge claim: the consume
   * committed but a concurrent submission won the challenge, so the code must
   * not die with the losing submission (#568 R1, applied to #569).
   *
   * The write only applies while no code is stored: a send that minted a fresh
   * code in the meantime wins, and re-arming the stale one would replace it.
   *
   * @returns the updated user, or `null` when a newer code is already stored.
   */
  async restoreTwoFactorEmailCode(id: string, hash: string, expires: Date): Promise<User | null> {
    return this.userModel
      .findOneAndUpdate(
        {
          _id: id,
          $or: [{ twoFactorEmailCodeHash: { $exists: false } }, { twoFactorEmailCodeHash: null }],
        },
        { $set: { twoFactorEmailCodeHash: hash, twoFactorEmailCodeExpires: expires } },
        { new: true },
      )
      .exec();
  }

  /**
   * Destroys the emailed code only while the stored hash is still the one the
   * caller evaluated (#569 review R4-email-code-clear-race). An unconditional
   * unset would delete a code a concurrent send had just minted, telling the
   * user a code was mailed that no longer exists.
   *
   * @returns the updated user, or `null` when that code is no longer stored.
   */
  async clearTwoFactorEmailCode(id: string, hash: string): Promise<User | null> {
    return this.userModel
      .findOneAndUpdate(
        { _id: id, twoFactorEmailCodeHash: hash },
        {
          $unset: { twoFactorEmailCodeHash: 1, twoFactorEmailCodeExpires: 1 },
          $set: { twoFactorEmailCodeAttempts: 0 },
        },
        { new: true },
      )
      .exec();
  }

  /**
   * Issues a new emailed second-factor code in one conditional write (#569 S1,
   * S4; review R4-email-code-throttle-toctou).
   *
   * The filter only matches when the last send is absent or older than the
   * window, so concurrent requests cannot both pass the 60 s throttle: the
   * document serializes them and exactly one mints a code. A null result means
   * the throttle held, not that the user is missing.
   *
   * @returns the updated user, or `null` when a send is still inside the window.
   */
  async issueTwoFactorEmailCode(
    id: string,
    data: { hash: string; expires: Date; sentAt: Date; windowStart: Date },
  ): Promise<User | null> {
    return this.userModel
      .findOneAndUpdate(
        {
          _id: id,
          $or: [
            { twoFactorEmailCodeSentAt: { $exists: false } },
            { twoFactorEmailCodeSentAt: null },
            { twoFactorEmailCodeSentAt: { $lt: data.windowStart } },
          ],
        },
        {
          $set: {
            twoFactorEmailCodeHash: data.hash,
            twoFactorEmailCodeExpires: data.expires,
            twoFactorEmailCodeAttempts: 0,
            twoFactorEmailCodeSentAt: data.sentAt,
          },
        },
        { new: true },
      )
      .exec();
  }

  /**
   * Counts one failed emailed-code validation atomically (#569 S2; review
   * R3-email-attempt-budget-race). `$inc` is applied by the server, so
   * concurrent wrong submissions cannot read the same value and collapse into a
   * single increment: the 5 attempt budget stays exact.
   *
   * The counter is selected explicitly: it is excluded from default queries, so
   * without the explicit select the returned document would carry `undefined`
   * and the caller would read the budget as zero.
   *
   * @returns the updated user, or `null` when the document does not exist.
   */
  async incrementTwoFactorEmailCodeAttempts(id: string): Promise<User | null> {
    return this.userModel
      .findByIdAndUpdate(id, { $inc: { twoFactorEmailCodeAttempts: 1 } }, { new: true })
      .select('+twoFactorEmailCodeAttempts')
      .exec();
  }

  /**
   * Counts the unconsumed recovery codes without loading the hash array: the
   * aggregation projects the size on the server instead of fetching every
   * hash to count in memory.
   *
   * @returns the remaining count, `0` for a malformed id, or `null` when the
   * document does not exist.
   */
  async countRecoveryCodes(id: string): Promise<number | null> {
    if (!Types.ObjectId.isValid(id)) {
      return 0;
    }
    const results = await this.userModel
      .aggregate<{ count: number }>([
        { $match: { _id: new Types.ObjectId(id) } },
        { $project: { _id: 0, count: { $size: { $ifNull: ['$recoveryCodeHashes', []] } } } },
      ])
      .exec();
    return results[0]?.count ?? null;
  }

  async validatePassword(password: string, hashedPassword: string): Promise<boolean> {
    return this.encodeService.compare(password, hashedPassword);
  }

  /**
   * Builds the shared Mongo filter for the admin user list and the CSV export:
   * role/isActive/search predicates; soft-deleted users are excluded unless an
   * explicit `isActive` filter is given. Kept in one place so both consumers
   * can never drift apart.
   */
  private buildListFilter(filters: {
    role?: string;
    isActive?: boolean;
    search?: string;
  }): Record<string, unknown> {
    const mongoFilter: Record<string, unknown> = {};
    const andConditions: Record<string, unknown>[] = [];

    if (filters.role) {
      andConditions.push({ role: filters.role });
    }
    if (filters.isActive !== undefined) {
      andConditions.push({ isActive: filters.isActive });
    } else {
      // Default: exclude soft-deleted users when no isActive filter is specified
      mongoFilter.deletedAt = { $exists: false };
    }
    if (filters.search) {
      // COU-347: the console topbar sends `@userName`. The `@` ADDS a userName lookup with the `@`
      // stripped; it never narrows the four-field search, because a term starting with `@` is also
      // a piece of an email (`@example.com`) and that has to keep matching.
      const term = filters.search.trim();
      const fields = ['name', 'lastName', 'email', 'userName'] as const;
      const or: Record<string, unknown>[] = fields.map((field) => ({
        [field]: new RegExp(escapeRegExp(term), 'i'),
      }));

      if (term.startsWith('@') && term.length > 1) {
        or.push({ userName: new RegExp(escapeRegExp(term.slice(1)), 'i') });
      }

      andConditions.push({ $or: or });
    }

    if (andConditions.length > 0) {
      mongoFilter.$and = andConditions;
    }

    return mongoFilter;
  }

  async findPaginated(filters: {
    page: number;
    limit: number;
    sortBy: string;
    sortOrder: string;
    role?: string;
    isActive?: boolean;
    search?: string;
  }): Promise<{ users: User[]; total: number }> {
    const mongoFilter = this.buildListFilter(filters);

    const sort = toMongoSort(filters.sortBy, filters.sortOrder);

    const skip = (filters.page - 1) * filters.limit;

    const [users, total] = await Promise.all([
      this.userModel
        .find(mongoFilter)
        .sort(sort)
        .skip(skip)
        .limit(filters.limit)
        .exec(),
      this.userModel.countDocuments(mongoFilter).exec(),
    ]);

    return { users, total };
  }

  /**
   * Full filtered set with no page/limit: the CSV export (issue #455) must
   * return every user matching the list filters, sorted like the list.
   */
  async findAllFiltered(filters: {
    sortBy: string;
    sortOrder: string;
    role?: string;
    isActive?: boolean;
    search?: string;
  }): Promise<User[]> {
    const mongoFilter = this.buildListFilter(filters);

    return this.userModel.find(mongoFilter).sort(toMongoSort(filters.sortBy, filters.sortOrder)).exec();
  }

  async softDelete(id: string): Promise<User> {
    return this.userModel.findByIdAndUpdate(id, { isActive: false, deletedAt: new Date() }, { new: true }).exec();
  }

  async aggregateMetrics(): Promise<UserMetrics> {
    const now = new Date();
    const last30Start = new Date(now.getTime() - METRICS_WINDOW_DAYS * DAY_MS);
    const previous30Start = new Date(now.getTime() - 2 * METRICS_WINDOW_DAYS * DAY_MS);

    // `deletedAt: null` matches both absent and explicitly-null fields, so a
    // hypothetical null-valued field never drops a live user from the counts.
    const [result] = await this.userModel
      .aggregate<MetricsFacetResult>([
        { $match: { deletedAt: null } },
        {
          $facet: {
            total: [{ $count: 'count' }],
            active: [{ $match: { isActive: true } }, { $count: 'count' }],
            locked: [{ $match: { lockedUntil: { $gt: now } } }, { $count: 'count' }],
            unverifiedEmail: [{ $match: User.UNVERIFIED_EMAIL_FILTER }, { $count: 'count' }],
            newLast30Days: [{ $match: { createdAt: { $gte: last30Start, $lt: now } } }, { $count: 'count' }],
            newPrevious30Days: [
              { $match: { createdAt: { $gte: previous30Start, $lt: last30Start } } },
              { $count: 'count' },
            ],
            roleDistribution: [{ $group: { _id: '$role', count: { $sum: 1 } } }],
          },
        },
      ])
      .exec();

    // An empty facet yields an empty array, and `$count` never emits a zero row.
    const count = (rows?: { count: number }[]): number => rows?.[0]?.count ?? 0;

    // Every UserRole key is always present, zero included; stored role values
    // outside the enum simply match nothing, so inherited object keys such as
    // `toString` can never leak into the distribution.
    const roleRows = result?.roleDistribution ?? [];
    const roleDistribution = Object.fromEntries(
      Object.values(UserRole).map((role) => [role, roleRows.find((row) => row._id === role)?.count ?? 0]),
    ) as Record<UserRole, number>;

    return {
      total: count(result?.total),
      active: count(result?.active),
      locked: count(result?.locked),
      unverifiedEmail: count(result?.unverifiedEmail),
      newLast30Days: count(result?.newLast30Days),
      newPrevious30Days: count(result?.newPrevious30Days),
      roleDistribution,
    };
  }
}
