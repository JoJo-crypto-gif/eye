import {
  buildPaginationMeta,
  getPaginationOffset,
  HR_PERMISSIONS,
  type CreateStaffRequest,
  type StaffListQuery,
  type StaffListResponse,
  type StaffLoginStatus,
  type StaffSummary,
  type UpdateStaffRequest,
} from '@eye-clinic/shared';
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { AuditService } from '../../platform/audit/index.js';
import {
  getAuthorizedBranchScope,
  hasPermission,
  type AuthenticatedPrincipal,
  type PlatformUserLoginStatus,
  type PlatformUserService,
} from '../../platform/auth/index.js';
import type { BranchLookupInfo, BranchService } from '../../platform/branches/index.js';
import type { PlatformDb } from '../../platform/db/index.js';
import { AppError } from '../../platform/http/errors.js';
import { staff, type StaffRow } from './schema.js';

export type StaffRequestMeta = {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

export interface StaffService {
  listStaff(principal: AuthenticatedPrincipal, query: StaffListQuery): Promise<StaffListResponse>;
  getStaffById(principal: AuthenticatedPrincipal, staffId: string): Promise<StaffSummary>;
  createStaff(
    principal: AuthenticatedPrincipal,
    input: CreateStaffRequest,
    meta?: StaffRequestMeta,
  ): Promise<StaffSummary>;
  updateStaff(
    principal: AuthenticatedPrincipal,
    staffId: string,
    input: UpdateStaffRequest,
    meta?: StaffRequestMeta,
  ): Promise<StaffSummary>;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function extractPgUniqueConstraint(error: unknown): string | null {
  const inspect = (candidate: unknown): string | null => {
    if (typeof candidate !== 'object' || candidate === null) return null;
    if ('code' in candidate && (candidate as { code?: unknown }).code === '23505') {
      const constraint = (candidate as { constraint?: unknown }).constraint;
      return typeof constraint === 'string' ? constraint : '';
    }
    return null;
  };

  const direct = inspect(error);
  if (direct !== null) return direct;
  if (typeof error === 'object' && error !== null && 'cause' in error) {
    return inspect((error as { cause?: unknown }).cause);
  }
  return null;
}

function mapLoginStatus(
  userId: string | null,
  statusMap: Map<string, PlatformUserLoginStatus>,
): StaffLoginStatus {
  if (!userId) {
    return { state: 'none', userId: null, loginEmail: null };
  }
  const user = statusMap.get(userId);
  if (!user) {
    return { state: 'none', userId, loginEmail: null };
  }
  if (!user.isActive) {
    return { state: 'disabled', userId: user.userId, loginEmail: user.email };
  }
  return {
    state: user.hasPassword ? 'active' : 'invited',
    userId: user.userId,
    loginEmail: user.email,
  };
}

function toStaffSummary(
  row: StaffRow,
  branchMap: Map<string, BranchLookupInfo>,
  loginMap: Map<string, PlatformUserLoginStatus>,
): StaffSummary {
  const branch = branchMap.get(row.branchId);
  return {
    id: row.id,
    branchId: row.branchId,
    branchCode: branch?.code ?? 'UNKNOWN',
    branchName: branch?.name ?? 'Unknown branch',
    userId: row.userId,
    employeeCode: row.employeeCode,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    jobTitle: row.jobTitle,
    department: row.department,
    hireDate: row.hireDate,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    loginStatus: mapLoginStatus(row.userId, loginMap),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStaffAuditSnapshot(row: StaffRow): Record<string, unknown> {
  return {
    branchId: row.branchId,
    employeeCode: row.employeeCode,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    jobTitle: row.jobTitle,
    department: row.department,
    hireDate: row.hireDate,
    isActive: row.isActive,
    hasLinkedUser: row.userId !== null,
  };
}

export type CreateStaffServiceDeps = {
  db: PlatformDb;
  auditService: AuditService;
  branchService: BranchService;
  platformUserService: PlatformUserService;
  now?: () => Date;
};

export function createStaffService(deps: CreateStaffServiceDeps): StaffService {
  const { db, auditService, branchService, platformUserService } = deps;
  const now = deps.now ?? (() => new Date());

  async function hydrateStaffRows(rows: StaffRow[]): Promise<StaffSummary[]> {
    if (rows.length === 0) return [];
    const branchIds = rows.map((row) => row.branchId);
    const userIds = rows
      .map((row) => row.userId)
      .filter((userId): userId is string => userId !== null);

    const [branchMap, loginMap] = await Promise.all([
      branchService.getBranchesByIds(branchIds),
      platformUserService.getLoginStatusesByUserIds(userIds),
    ]);

    return rows.map((row) => toStaffSummary(row, branchMap, loginMap));
  }

  return {
    async listStaff(principal, query) {
      const branchScope = getAuthorizedBranchScope(principal, HR_PERMISSIONS.STAFF_READ);
      if (branchScope.scope === 'branches' && branchScope.branchIds.length === 0) {
        throw AppError.forbidden();
      }

      const conditions: SQL[] = [];

      if (query.branchId !== undefined) {
        if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, query.branchId)) {
          throw AppError.forbidden();
        }
        conditions.push(eq(staff.branchId, query.branchId));
      } else if (branchScope.scope === 'branches') {
        conditions.push(inArray(staff.branchId, branchScope.branchIds));
      }

      if (query.isActive !== undefined) {
        conditions.push(eq(staff.isActive, query.isActive));
      }

      if (query.search !== undefined) {
        const pattern = `%${escapeLikePattern(query.search)}%`;
        const searchCondition = or(
          ilike(staff.employeeCode, pattern),
          ilike(staff.firstName, pattern),
          ilike(staff.lastName, pattern),
          sql`(${staff.firstName} || ' ' || ${staff.lastName}) ILIKE ${pattern}`,
          ilike(staff.email, pattern),
          ilike(staff.phone, pattern),
          ilike(staff.jobTitle, pattern),
          ilike(staff.department, pattern),
        );
        if (searchCondition) {
          conditions.push(searchCondition);
        }
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(staff)
        .where(whereClause);

      const total = countRow?.total ?? 0;

      const rows =
        total === 0
          ? []
          : await db
              .select()
              .from(staff)
              .where(whereClause)
              .orderBy(asc(staff.lastName), asc(staff.firstName), asc(staff.id))
              .limit(query.pageSize)
              .offset(getPaginationOffset(query.page, query.pageSize));

      const items = await hydrateStaffRows(rows);

      return {
        items,
        pagination: buildPaginationMeta(query.page, query.pageSize, total),
      };
    },

    async getStaffById(principal, staffId) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, 'any')) {
        throw AppError.forbidden();
      }

      const [row] = await db.select().from(staff).where(eq(staff.id, staffId)).limit(1);
      if (!row) {
        throw AppError.notFound('Staff member not found');
      }

      // Derive branch authorization strictly from the database record's home branch.
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, row.branchId)) {
        throw AppError.forbidden();
      }

      const [summary] = await hydrateStaffRows([row]);
      if (!summary) {
        throw new Error('Failed to hydrate staff summary');
      }
      return summary;
    },

    async createStaff(principal, input, meta) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, input.branchId)) {
        throw AppError.forbidden();
      }

      const normalizedEmployeeCode = input.employeeCode.trim().toUpperCase();
      const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
      const currentTime = now();

      try {
        const { created, branch } = await db.transaction(async (tx) => {
          // Acquire FOR SHARE on the home branch inside the same transaction so
          // concurrent branch deactivation (FOR UPDATE) cannot race with staff creation.
          const activeBranch = await branchService.assertBranchActive(input.branchId, tx, {
            forShare: true,
          });

          const [inserted] = await tx
            .insert(staff)
            .values({
              branchId: activeBranch.id,
              userId: null,
              employeeCode: normalizedEmployeeCode,
              firstName: input.firstName.trim(),
              lastName: input.lastName.trim(),
              email: normalizedEmail,
              phone: input.phone ?? null,
              jobTitle: input.jobTitle.trim(),
              department: input.department ?? null,
              hireDate: input.hireDate ?? null,
              isActive: true,
              deactivatedAt: null,
              createdAt: currentTime,
              updatedAt: currentTime,
            })
            .returning();

          if (!inserted) {
            throw new Error('Failed to create staff record');
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: inserted.branchId,
              action: 'hr.staff.created',
              targetType: 'staff',
              targetId: inserted.id,
              outcome: 'success',
              metadata: {
                after: toStaffAuditSnapshot(inserted),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return { created: inserted, branch: activeBranch };
        });

        const branchMap = new Map<string, BranchLookupInfo>([
          [
            branch.id,
            {
              id: branch.id,
              code: branch.code,
              name: branch.name,
              isActive: branch.isActive,
            },
          ],
        ]);
        return toStaffSummary(created, branchMap, new Map());
      } catch (error) {
        const constraint = extractPgUniqueConstraint(error);
        if (constraint !== null) {
          if (constraint.includes('email')) {
            throw AppError.conflict('A staff record with that email address already exists');
          }
          throw AppError.conflict(
            `A staff record with employee code "${normalizedEmployeeCode}" already exists`,
          );
        }
        throw error;
      }
    },

    async updateStaff(principal, staffId, input, meta) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, 'any')) {
        throw AppError.forbidden();
      }

      const nextEmployeeCode =
        input.employeeCode !== undefined ? input.employeeCode.trim().toUpperCase() : undefined;
      const nextEmail =
        input.email !== undefined
          ? input.email
            ? input.email.trim().toLowerCase()
            : null
          : undefined;
      const currentTime = now();

      try {
        const updated = await db.transaction(async (tx) => {
          // Lock the staff row so edits, branch transfers, and deactivation serialize cleanly.
          const [existing] = await tx
            .select()
            .from(staff)
            .where(eq(staff.id, staffId))
            .for('update');

          if (!existing) {
            throw AppError.notFound('Staff member not found');
          }

          // Always check write permission against the DB record's current home branch.
          if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, existing.branchId)) {
            throw AppError.forbidden();
          }

          if (!existing.isActive) {
            throw AppError.conflict('Cannot edit a deactivated staff member');
          }

          const nextBranchId = input.branchId ?? existing.branchId;
          const isBranchTransfer = nextBranchId !== existing.branchId;

          if (isBranchTransfer) {
            if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, nextBranchId)) {
              throw AppError.forbidden(
                'Staff write permission is required in both the current and destination branches to transfer staff',
              );
            }

            // Acquire FOR SHARE on the destination branch inside the same transaction
            // so concurrent branch deactivation (FOR UPDATE) cannot race with a transfer.
            await branchService.assertBranchActive(nextBranchId, tx, { forShare: true });
          }

          const [saved] = await tx
            .update(staff)
            .set({
              branchId: nextBranchId,
              employeeCode: nextEmployeeCode ?? existing.employeeCode,
              firstName:
                input.firstName !== undefined ? input.firstName.trim() : existing.firstName,
              lastName: input.lastName !== undefined ? input.lastName.trim() : existing.lastName,
              email: nextEmail !== undefined ? nextEmail : existing.email,
              phone: input.phone !== undefined ? input.phone : existing.phone,
              jobTitle: input.jobTitle !== undefined ? input.jobTitle.trim() : existing.jobTitle,
              department:
                input.department !== undefined ? input.department : existing.department,
              hireDate: input.hireDate !== undefined ? input.hireDate : existing.hireDate,
              updatedAt: currentTime,
            })
            .where(eq(staff.id, staffId))
            .returning();

          if (!saved) {
            throw new Error('Failed to update staff record');
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: saved.branchId,
              action: 'hr.staff.updated',
              targetType: 'staff',
              targetId: saved.id,
              outcome: 'success',
              metadata: {
                before: toStaffAuditSnapshot(existing),
                after: toStaffAuditSnapshot(saved),
                transferred: isBranchTransfer,
                ...(isBranchTransfer
                  ? { fromBranchId: existing.branchId, toBranchId: saved.branchId }
                  : {}),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return saved;
        });

        const [summary] = await hydrateStaffRows([updated]);
        if (!summary) {
          throw new Error('Failed to hydrate updated staff summary');
        }
        return summary;
      } catch (error) {
        const constraint = extractPgUniqueConstraint(error);
        if (constraint !== null) {
          if (constraint.includes('email')) {
            throw AppError.conflict('A staff record with that email address already exists');
          }
          throw AppError.conflict(
            `A staff record with employee code "${nextEmployeeCode ?? ''}" already exists`,
          );
        }
        throw error;
      }
    },
  };
}
