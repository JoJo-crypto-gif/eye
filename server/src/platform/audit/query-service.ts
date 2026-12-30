import {
  buildPaginationMeta,
  getPaginationOffset,
  parseAuditDateBound,
  PLATFORM_PERMISSIONS,
  type AuditBranchRef,
  type AuditLogEntry,
  type AuditLogListResponse,
  type AuditLogQuery,
  type AuditOutcome,
} from '@eye-clinic/shared';
import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { getAuthorizedBranchScope, hasPermission, isGlobalAdmin } from '../auth/policy.js';
import type { AuthenticatedPrincipal } from '../auth/types.js';
import type { BranchService } from '../branches/index.js';
import { auditLogs, branches, users, type PlatformDb } from '../db/index.js';
import { AppError } from '../http/errors.js';

export interface AuditLogQueryService {
  listAuditLogs(
    principal: AuthenticatedPrincipal,
    query: AuditLogQuery,
  ): Promise<AuditLogListResponse>;
}

export type CreateAuditLogQueryServiceDeps = {
  db: PlatformDb;
  branchService: BranchService;
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readUuidField(metadata: Record<string, unknown>, key: string): string | null {
  const raw = metadata[key];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

function readStaffNameFromSnapshot(snapshot: unknown): string | null {
  if (!isPlainRecord(snapshot)) return null;
  const firstName = typeof snapshot.firstName === 'string' ? snapshot.firstName.trim() : '';
  const lastName = typeof snapshot.lastName === 'string' ? snapshot.lastName.trim() : '';
  const fullName = `${firstName} ${lastName}`.trim();
  return fullName.length > 0 ? fullName : null;
}

function extractStaffNameFromTransferMetadata(metadata: Record<string, unknown>): string | null {
  // Prefer `before` (the staff member's name as known in the source branch), falling back
  // to `after` or a direct `staffName` property if present.
  return (
    readStaffNameFromSnapshot(metadata.before) ??
    readStaffNameFromSnapshot(metadata.after) ??
    (typeof metadata.staffName === 'string' && metadata.staffName.trim().length > 0
      ? metadata.staffName.trim()
      : null)
  );
}

function redactReactivatedMetadataForNonAdmin(
  principal: AuthenticatedPrincipal,
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(metadata.removedRoles)) {
    return metadata;
  }

  // Only reveal removed role assignments with a concrete non-null branchId where
  // the caller holds audit.logs.read (never leak global/admin or other-branch roles).
  const visibleRemovedRoles = metadata.removedRoles.filter((entry) => {
    if (!isPlainRecord(entry)) return false;
    if (typeof entry.branchId !== 'string' || !UUID_REGEX.test(entry.branchId)) {
      return false;
    }
    return hasPermission(principal, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ, entry.branchId);
  });

  return {
    ...metadata,
    removedRoles: visibleRemovedRoles,
    ...(typeof metadata.removedRoleCount === 'number'
      ? { removedRoleCount: visibleRemovedRoles.length }
      : {}),
  };
}

function toAuditOutcome(value: string): AuditOutcome {
  if (value === 'failure' || value === 'denied') {
    return value;
  }
  return 'success';
}

/**
 * Matches audit entries belonging to any branch in `branchIds`, including staff branch
 * transfers whose `metadata->>'fromBranchId'` or `metadata->>'toBranchId'` matches one
 * of those branches. Uses `=` / `IN` on `(metadata ->> 'fromBranchId')` and
 * `(metadata ->> 'toBranchId')` so PostgreSQL can use the partial expression indexes
 * `audit_logs_from_branch_idx` and `audit_logs_to_branch_idx`.
 */
export function buildBranchTransferMatchCondition(branchIds: readonly string[]): SQL {
  if (branchIds.length === 1) {
    const id = branchIds[0]!;
    return or(
      eq(auditLogs.branchId, id),
      sql`(${auditLogs.metadata} ->> 'fromBranchId') = ${id}`,
      sql`(${auditLogs.metadata} ->> 'toBranchId') = ${id}`,
    )!;
  }

  const uniqueIds = [...new Set(branchIds)];
  const idList = sql.join(
    uniqueIds.map((id) => sql`${id}`),
    sql`, `,
  );

  return or(
    inArray(auditLogs.branchId, uniqueIds),
    sql`(${auditLogs.metadata} ->> 'fromBranchId') IN (${idList})`,
    sql`(${auditLogs.metadata} ->> 'toBranchId') IN (${idList})`,
  )!;
}

export function createAuditLogQueryService(
  deps: CreateAuditLogQueryServiceDeps,
): AuditLogQueryService {
  const { db, branchService } = deps;

  return {
    async listAuditLogs(principal, query) {
      const callerIsAdmin = isGlobalAdmin(principal);
      const branchScope = getAuthorizedBranchScope(principal, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ);

      if (
        !callerIsAdmin &&
        branchScope.scope === 'branches' &&
        branchScope.branchIds.length === 0
      ) {
        throw AppError.forbidden();
      }

      if (query.globalOnly === true && !callerIsAdmin) {
        throw AppError.forbidden('Only a global Admin can view global audit log entries');
      }

      if (
        query.branchId !== undefined &&
        !callerIsAdmin &&
        !hasPermission(principal, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ, query.branchId)
      ) {
        throw AppError.forbidden('You do not have permission to read audit logs for this branch');
      }

      const conditions: SQL[] = [];

      if (callerIsAdmin) {
        if (query.globalOnly === true) {
          conditions.push(isNull(auditLogs.branchId));
        } else if (query.branchId !== undefined) {
          conditions.push(buildBranchTransferMatchCondition([query.branchId]));
        }
      } else {
        // Non-Admins NEVER see global (`branch_id IS NULL`) audit entries — even if they
        // hold a custom all-branches role with `audit.logs.read`.
        conditions.push(isNotNull(auditLogs.branchId));

        if (query.branchId !== undefined) {
          conditions.push(buildBranchTransferMatchCondition([query.branchId]));
        } else if (branchScope.scope === 'branches') {
          conditions.push(buildBranchTransferMatchCondition(branchScope.branchIds));
        }
      }

      if (query.action !== undefined) {
        conditions.push(ilike(auditLogs.action, `%${escapeLikePattern(query.action)}%`));
      }

      if (query.outcome !== undefined) {
        conditions.push(eq(auditLogs.outcome, query.outcome));
      }

      if (query.targetType !== undefined) {
        conditions.push(eq(auditLogs.targetType, query.targetType));
      }

      if (query.actorUserId !== undefined) {
        conditions.push(eq(auditLogs.actorUserId, query.actorUserId));
      }

      if (query.from !== undefined) {
        const fromBound = parseAuditDateBound(query.from, 'from');
        conditions.push(gte(auditLogs.createdAt, fromBound.date));
      }

      if (query.to !== undefined) {
        const toBound = parseAuditDateBound(query.to, 'to');
        conditions.push(
          toBound.mode === 'lt'
            ? lt(auditLogs.createdAt, toBound.date)
            : lte(auditLogs.createdAt, toBound.date),
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(auditLogs)
        .where(whereClause);

      const total = countRow?.total ?? 0;
      if (total === 0) {
        return {
          items: [],
          pagination: buildPaginationMeta(query.page, query.pageSize, 0),
        };
      }

      const rows = await db
        .select({
          id: auditLogs.id,
          createdAt: auditLogs.createdAt,
          action: auditLogs.action,
          outcome: auditLogs.outcome,
          actorUserId: auditLogs.actorUserId,
          actorEmail: users.email,
          branchId: auditLogs.branchId,
          branchCode: branches.code,
          branchName: branches.name,
          targetType: auditLogs.targetType,
          targetId: auditLogs.targetId,
          metadata: auditLogs.metadata,
          ipAddress: auditLogs.ipAddress,
          userAgent: auditLogs.userAgent,
          requestId: auditLogs.requestId,
        })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorUserId))
        .leftJoin(branches, eq(branches.id, auditLogs.branchId))
        .where(whereClause)
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(query.pageSize)
        .offset(getPaginationOffset(query.page, query.pageSize));

      // Single batched branch lookup for any transfer references on this page (no N+1).
      const transferBranchIds = new Set<string>();
      for (const row of rows) {
        const meta = isPlainRecord(row.metadata) ? row.metadata : {};
        const fromId = readUuidField(meta, 'fromBranchId');
        const toId = readUuidField(meta, 'toBranchId');
        if (fromId) transferBranchIds.add(fromId);
        if (toId) transferBranchIds.add(toId);
      }

      const transferBranchesMap =
        transferBranchIds.size > 0
          ? await branchService.getBranchesByIds([...transferBranchIds])
          : new Map<string, { id: string; code: string; name: string; isActive: boolean }>();

      const toBranchRef = (branchId: string | null): AuditBranchRef | null => {
        if (!branchId) return null;
        const found = transferBranchesMap.get(branchId);
        if (!found) return null;
        return { id: found.id, code: found.code, name: found.name };
      };

      const items: AuditLogEntry[] = rows.map((row) => {
        const rawMetadata = isPlainRecord(row.metadata) ? row.metadata : {};
        const fromBranchId = readUuidField(rawMetadata, 'fromBranchId');
        const toBranchId = readUuidField(rawMetadata, 'toBranchId');

        const hasPrimaryBranchAccess =
          callerIsAdmin ||
          (row.branchId !== null &&
            hasPermission(principal, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ, row.branchId));

        // Security rule: if a non-Admin sees a branch transfer ONLY because they hold
        // `audit.logs.read` on the source branch (and NOT the destination `row.branchId`),
        // strip the full `before`/`after` snapshot (phone, email, etc.) and return only
        // the staff name plus `fromBranchId` and `toBranchId`.
        let metadata: Record<string, unknown>;
        if (!callerIsAdmin && !hasPrimaryBranchAccess) {
          const staffName = extractStaffNameFromTransferMetadata(rawMetadata);
          metadata = {
            ...(staffName !== null ? { staffName } : {}),
            fromBranchId,
            toBranchId,
          };
        } else if (!callerIsAdmin && row.action === 'auth.user.reactivated') {
          metadata = redactReactivatedMetadataForNonAdmin(principal, rawMetadata);
        } else {
          metadata = rawMetadata;
        }

        return {
          id: row.id,
          createdAt: row.createdAt.toISOString(),
          action: row.action,
          outcome: toAuditOutcome(row.outcome),
          actorUserId: row.actorUserId,
          actorEmail: row.actorEmail ?? null,
          branchId: row.branchId,
          branchCode: row.branchCode ?? null,
          branchName: row.branchName ?? null,
          targetType: row.targetType,
          targetId: row.targetId,
          transferFromBranch: toBranchRef(fromBranchId),
          transferToBranch: toBranchRef(toBranchId),
          metadata,
          // Client IP address and User-Agent are returned to global Admins only.
          ipAddress: callerIsAdmin ? row.ipAddress : null,
          userAgent: callerIsAdmin ? row.userAgent : null,
          requestId: row.requestId,
        };
      });

      return {
        items,
        pagination: buildPaginationMeta(query.page, query.pageSize, total),
      };
    },
  };
}
