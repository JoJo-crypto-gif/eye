import {
  buildPaginationMeta,
  getPaginationOffset,
  PLATFORM_PERMISSIONS,
  type BranchListQuery,
  type BranchListResponse,
  type BranchSummary,
  type CreateBranchRequest,
  type UpdateBranchRequest,
} from '@eye-clinic/shared';
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { AuditService } from '../audit/index.js';
import { getAuthorizedBranchScope, hasPermission, isGlobalAdmin } from '../auth/policy.js';
import type { AuthenticatedPrincipal } from '../auth/types.js';
import { branches, type BranchRow, type DbExecutor, type PlatformDb } from '../db/index.js';
import { AppError } from '../http/errors.js';

export type BranchRequestMeta = {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

/**
 * Dependency interface injected from the HR module so platform branches never
 * query HR tables directly.
 */
export interface BranchActiveStaffChecker {
  hasActiveStaffInBranch(branchId: string, executor?: DbExecutor): Promise<boolean>;
}

export type BranchLookupInfo = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
};

export interface BranchService {
  listBranches(
    principal: AuthenticatedPrincipal,
    query: BranchListQuery,
  ): Promise<BranchListResponse>;
  getBranchById(principal: AuthenticatedPrincipal, branchId: string): Promise<BranchSummary>;
  getBranchesByIds(
    branchIds: readonly string[],
    executor?: DbExecutor,
  ): Promise<Map<string, BranchLookupInfo>>;
  createBranch(
    principal: AuthenticatedPrincipal,
    input: CreateBranchRequest,
    meta?: BranchRequestMeta,
  ): Promise<BranchSummary>;
  updateBranch(
    principal: AuthenticatedPrincipal,
    branchId: string,
    input: UpdateBranchRequest,
    meta?: BranchRequestMeta,
  ): Promise<BranchSummary>;
  assertBranchActive(
    branchId: string,
    executor?: DbExecutor,
    options?: { forShare?: boolean },
  ): Promise<BranchRow>;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function isPgUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && (error as { code?: unknown }).code === '23505') {
    return true;
  }
  if ('cause' in error) {
    const cause = (error as { cause?: unknown }).cause;
    if (
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      (cause as { code?: unknown }).code === '23505'
    ) {
      return true;
    }
  }
  return false;
}

function toBranchSummary(row: BranchRow): BranchSummary {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address,
    phone: row.phone,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toBranchAuditSnapshot(row: BranchRow): Record<string, unknown> {
  return {
    code: row.code,
    name: row.name,
    address: row.address,
    phone: row.phone,
    isActive: row.isActive,
  };
}

function assertGlobalAdminBranchManager(principal: AuthenticatedPrincipal, action: string): void {
  if (
    !isGlobalAdmin(principal) ||
    !hasPermission(principal, PLATFORM_PERMISSIONS.BRANCHES_MANAGE, 'all')
  ) {
    throw AppError.forbidden(`Only an Admin can ${action} branches`);
  }
}

export function createBranchService(
  db: PlatformDb,
  auditService: AuditService,
  activeStaffChecker: BranchActiveStaffChecker,
  now: () => Date = () => new Date(),
): BranchService {
  return {
    async listBranches(principal, query) {
      const branchScope = getAuthorizedBranchScope(principal, PLATFORM_PERMISSIONS.BRANCHES_READ);
      if (branchScope.scope === 'branches' && branchScope.branchIds.length === 0) {
        throw AppError.forbidden();
      }

      const conditions: SQL[] = [];

      if (branchScope.scope === 'branches') {
        conditions.push(inArray(branches.id, branchScope.branchIds));
      }

      if (query.isActive !== undefined) {
        conditions.push(eq(branches.isActive, query.isActive));
      }

      if (query.search !== undefined) {
        const pattern = `%${escapeLikePattern(query.search)}%`;
        const searchCondition = or(
          ilike(branches.code, pattern),
          ilike(branches.name, pattern),
          ilike(branches.address, pattern),
          ilike(branches.phone, pattern),
        );
        if (searchCondition) {
          conditions.push(searchCondition);
        }
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(branches)
        .where(whereClause);

      const total = countRow?.total ?? 0;

      const rows =
        total === 0
          ? []
          : await db
              .select()
              .from(branches)
              .where(whereClause)
              .orderBy(asc(branches.name), asc(branches.id))
              .limit(query.pageSize)
              .offset(getPaginationOffset(query.page, query.pageSize));

      return {
        items: rows.map(toBranchSummary),
        pagination: buildPaginationMeta(query.page, query.pageSize, total),
      };
    },

    async getBranchById(principal, branchId) {
      if (!hasPermission(principal, PLATFORM_PERMISSIONS.BRANCHES_READ, branchId)) {
        throw AppError.forbidden();
      }

      const [row] = await db.select().from(branches).where(eq(branches.id, branchId)).limit(1);
      if (!row) {
        throw AppError.notFound('Branch not found');
      }

      return toBranchSummary(row);
    },

    async getBranchesByIds(branchIds, executor = db) {
      const uniqueIds = [...new Set(branchIds)];
      const result = new Map<string, BranchLookupInfo>();
      if (uniqueIds.length === 0) {
        return result;
      }

      const rows = await executor
        .select({
          id: branches.id,
          code: branches.code,
          name: branches.name,
          isActive: branches.isActive,
        })
        .from(branches)
        .where(inArray(branches.id, uniqueIds));

      for (const row of rows) {
        result.set(row.id, row);
      }
      return result;
    },

    async createBranch(principal, input, meta) {
      assertGlobalAdminBranchManager(principal, 'create');

      const normalizedCode = input.code.trim().toUpperCase();
      const normalizedName = input.name.trim();
      const normalizedAddress = input.address ?? null;
      const normalizedPhone = input.phone ?? null;
      const currentTime = now();

      try {
        const created = await db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(branches)
            .values({
              code: normalizedCode,
              name: normalizedName,
              address: normalizedAddress,
              phone: normalizedPhone,
              isActive: true,
              createdAt: currentTime,
              updatedAt: currentTime,
            })
            .returning();

          if (!inserted) {
            throw new Error('Failed to create branch');
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: inserted.id,
              action: 'platform.branch.created',
              targetType: 'branch',
              targetId: inserted.id,
              outcome: 'success',
              metadata: {
                after: toBranchAuditSnapshot(inserted),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return inserted;
        });

        return toBranchSummary(created);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw AppError.conflict(`A branch with code "${normalizedCode}" already exists`);
        }
        throw error;
      }
    },

    async updateBranch(principal, branchId, input, meta) {
      assertGlobalAdminBranchManager(principal, 'edit');

      const nextCode = input.code !== undefined ? input.code.trim().toUpperCase() : undefined;
      const nextName = input.name !== undefined ? input.name.trim() : undefined;
      const currentTime = now();

      try {
        const updated = await db.transaction(async (tx) => {
          // Lock the branch row so deactivation cannot race with concurrent staff writes.
          const [existing] = await tx
            .select()
            .from(branches)
            .where(eq(branches.id, branchId))
            .for('update');

          if (!existing) {
            throw AppError.notFound('Branch not found');
          }

          if (input.isActive === false && existing.isActive) {
            const hasActiveStaff = await activeStaffChecker.hasActiveStaffInBranch(branchId, tx);
            if (hasActiveStaff) {
              throw AppError.conflict('Cannot deactivate a branch that still has active staff');
            }
          }

          const [saved] = await tx
            .update(branches)
            .set({
              code: nextCode ?? existing.code,
              name: nextName ?? existing.name,
              address: input.address !== undefined ? input.address : existing.address,
              phone: input.phone !== undefined ? input.phone : existing.phone,
              isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
              updatedAt: currentTime,
            })
            .where(eq(branches.id, branchId))
            .returning();

          if (!saved) {
            throw new Error('Failed to update branch');
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: saved.id,
              action: 'platform.branch.updated',
              targetType: 'branch',
              targetId: saved.id,
              outcome: 'success',
              metadata: {
                before: toBranchAuditSnapshot(existing),
                after: toBranchAuditSnapshot(saved),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return saved;
        });

        return toBranchSummary(updated);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw AppError.conflict(
            `A branch with code "${nextCode ?? ''}" already exists`,
          );
        }
        throw error;
      }
    },

    async assertBranchActive(branchId, executor = db, options = {}) {
      const baseQuery = executor.select().from(branches).where(eq(branches.id, branchId));
      const [row] = options.forShare
        ? await baseQuery.for('share')
        : await baseQuery.limit(1);

      if (!row) {
        throw AppError.notFound('Branch not found');
      }
      if (!row.isActive) {
        throw AppError.conflict('Branch is inactive');
      }
      return row;
    },
  };
}
