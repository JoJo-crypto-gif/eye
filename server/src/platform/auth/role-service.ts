import {
  ADMIN_ROLE_SLUG,
  ALL_PERMISSIONS,
  buildPaginationMeta,
  getPaginationOffset,
  PLATFORM_PERMISSIONS,
  type AssignUserRoleRequest,
  type AssignUserRoleResponse,
  type DeleteRoleResponse,
  type KnownPermission,
  type ParsedCreateRoleRequest,
  type RevokeUserRoleResponse,
  type RoleListQuery,
  type RoleListResponse,
  type RoleSummary,
  type UpdateRoleRequest,
  type UpdateRoleResponse,
  type UserRoleAssignmentSummary,
  type UserRoleListResponse,
} from '@eye-clinic/shared';
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AuditService } from '../audit/index.js';
import type { BranchService } from '../branches/index.js';
import {
  branches,
  rolePermissions,
  roles,
  sessions,
  userRoles,
  users,
  type DbExecutor,
  type PlatformDb,
  type RoleRow,
} from '../db/index.js';
import { AppError } from '../http/errors.js';
import {
  assertCanAssignRole,
  assertCanRevokeRole,
  getAuthorizedBranchScope,
  hasPermission,
  isGlobalAdmin,
} from './policy.js';
import {
  isActiveGlobalAdminInDb,
  listSignInCapableActiveGlobalAdminIds,
} from './service.js';
import { loadUserAssignments } from './sessions.js';
import type { AuthenticatedPrincipal, RoleAssignment } from './types.js';

export type RoleRequestMeta = {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

/**
 * Dependency interface injected from the HR module so platform role services
 * never query the `staff` table directly.
 */
export interface RoleTargetStaffLookup {
  getStaffByUserId(
    userId: string,
    executor?: DbExecutor,
    options?: { forShare?: boolean },
  ): Promise<{ staffId: string; branchId: string; isActive: boolean } | null>;
}

export interface RoleService {
  listRoles(principal: AuthenticatedPrincipal, query: RoleListQuery): Promise<RoleListResponse>;
  getRoleById(principal: AuthenticatedPrincipal, roleId: string): Promise<RoleSummary>;
  createRole(
    principal: AuthenticatedPrincipal,
    input: ParsedCreateRoleRequest,
    meta?: RoleRequestMeta,
  ): Promise<RoleSummary>;
  updateRole(
    principal: AuthenticatedPrincipal,
    roleId: string,
    input: UpdateRoleRequest,
    meta?: RoleRequestMeta,
  ): Promise<UpdateRoleResponse>;
  deleteRole(
    principal: AuthenticatedPrincipal,
    roleId: string,
    meta?: RoleRequestMeta,
  ): Promise<DeleteRoleResponse>;
  listUserRoles(
    principal: AuthenticatedPrincipal,
    targetUserId: string,
  ): Promise<UserRoleListResponse>;
  assignUserRole(
    principal: AuthenticatedPrincipal,
    targetUserId: string,
    input: AssignUserRoleRequest,
    meta?: RoleRequestMeta,
  ): Promise<AssignUserRoleResponse>;
  revokeUserRole(
    principal: AuthenticatedPrincipal,
    targetUserId: string,
    assignmentId: string,
    meta?: RoleRequestMeta,
  ): Promise<RevokeUserRoleResponse>;
}

export type CreateRoleServiceDeps = {
  db: PlatformDb;
  auditService: AuditService;
  branchService: BranchService;
  targetStaffLookup: RoleTargetStaffLookup;
  now?: () => Date;
};

const KNOWN_PERMISSION_SET = new Set<string>(ALL_PERMISSIONS);

function toKnownPermissions(values: readonly string[]): KnownPermission[] {
  const unique = new Set<KnownPermission>();
  for (const value of values) {
    if (KNOWN_PERMISSION_SET.has(value)) {
      unique.add(value as KnownPermission);
    }
  }
  return [...unique].sort();
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function extractPgErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  if ('cause' in error) {
    const cause = (error as { cause?: unknown }).cause;
    if (
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      typeof (cause as { code?: unknown }).code === 'string'
    ) {
      return (cause as { code: string }).code;
    }
  }
  return null;
}

function assertGlobalAdminRoleEditor(principal: AuthenticatedPrincipal, action: string): void {
  if (!isGlobalAdmin(principal)) {
    throw AppError.forbidden(`Only a global Admin can ${action} roles`);
  }
}

function toRoleSummary(
  row: RoleRow,
  permissions: KnownPermission[],
  assignedUserCount: number,
): RoleSummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem,
    requireMfa: row.requireMfa,
    permissions,
    assignedUserCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRoleAuditSnapshot(row: RoleRow, permissions: readonly string[]): Record<string, unknown> {
  return {
    slug: row.slug,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem,
    requireMfa: row.requireMfa,
    permissions: [...permissions].sort(),
  };
}

/**
 * Computes a user's sorted permissions strictly within a single branch scope
 * (`branchId === null` considers global assignments only; a concrete branch ID
 * considers only assignments for that exact branch so branch-scoped audit logs
 * never leak hidden global roles such as Administrator).
 */
function effectivePermissionsForScope(
  assignments: readonly RoleAssignment[],
  branchId: string | null,
): string[] {
  const perms = new Set<string>();
  for (const assignment of assignments) {
    if (assignment.branchId !== branchId) continue;
    for (const permission of assignment.permissions) {
      perms.add(permission);
    }
  }
  return [...perms].sort();
}

async function loadPermissionsByRoleIds(
  roleIds: readonly string[],
  executor: DbExecutor,
): Promise<Map<string, KnownPermission[]>> {
  const result = new Map<string, KnownPermission[]>();
  if (roleIds.length === 0) return result;

  const rows = await executor
    .select({
      roleId: rolePermissions.roleId,
      permission: rolePermissions.permission,
    })
    .from(rolePermissions)
    .where(inArray(rolePermissions.roleId, [...roleIds]));

  const rawByRole = new Map<string, string[]>();
  for (const row of rows) {
    let list = rawByRole.get(row.roleId);
    if (!list) {
      list = [];
      rawByRole.set(row.roleId, list);
    }
    list.push(row.permission);
  }

  for (const roleId of roleIds) {
    result.set(roleId, toKnownPermissions(rawByRole.get(roleId) ?? []));
  }
  return result;
}

async function loadAssignedUserCountsByRoleIds(
  roleIds: readonly string[],
  executor: DbExecutor,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (roleIds.length === 0) return result;

  const rows = await executor
    .select({
      roleId: userRoles.roleId,
      count: sql<number>`count(DISTINCT ${userRoles.userId})::int`,
    })
    .from(userRoles)
    .where(inArray(userRoles.roleId, [...roleIds]))
    .groupBy(userRoles.roleId);

  for (const row of rows) {
    result.set(row.roleId, row.count);
  }
  return result;
}

export function createRoleService(deps: CreateRoleServiceDeps): RoleService {
  const { db, auditService, branchService, targetStaffLookup } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    async listRoles(principal, query) {
      if (!hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_ROLES_READ, 'any')) {
        throw AppError.forbidden();
      }

      const conditions: SQL[] = [];
      if (query.search !== undefined) {
        const pattern = `%${escapeLikePattern(query.search)}%`;
        const searchCondition = or(
          ilike(roles.slug, pattern),
          ilike(roles.name, pattern),
          ilike(roles.description, pattern),
        );
        if (searchCondition) {
          conditions.push(searchCondition);
        }
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(roles)
        .where(whereClause);

      const total = countRow?.total ?? 0;
      if (total === 0) {
        return {
          items: [],
          pagination: buildPaginationMeta(query.page, query.pageSize, 0),
        };
      }

      const pageRows = await db
        .select()
        .from(roles)
        .where(whereClause)
        .orderBy(desc(roles.isSystem), asc(roles.name), asc(roles.id))
        .limit(query.pageSize)
        .offset(getPaginationOffset(query.page, query.pageSize));

      const roleIds = pageRows.map((row) => row.id);
      const [permissionsMap, countsMap] = await Promise.all([
        loadPermissionsByRoleIds(roleIds, db),
        loadAssignedUserCountsByRoleIds(roleIds, db),
      ]);

      return {
        items: pageRows.map((row) =>
          toRoleSummary(row, permissionsMap.get(row.id) ?? [], countsMap.get(row.id) ?? 0),
        ),
        pagination: buildPaginationMeta(query.page, query.pageSize, total),
      };
    },

    async getRoleById(principal, roleId) {
      if (!hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_ROLES_READ, 'any')) {
        throw AppError.forbidden();
      }

      const [row] = await db.select().from(roles).where(eq(roles.id, roleId)).limit(1);
      if (!row) {
        throw AppError.notFound('Role not found');
      }

      const [permissionsMap, countsMap] = await Promise.all([
        loadPermissionsByRoleIds([row.id], db),
        loadAssignedUserCountsByRoleIds([row.id], db),
      ]);

      return toRoleSummary(row, permissionsMap.get(row.id) ?? [], countsMap.get(row.id) ?? 0);
    },

    async createRole(principal, input, meta) {
      assertGlobalAdminRoleEditor(principal, 'create');

      const normalizedSlug = input.slug.trim().toLowerCase();
      const normalizedName = input.name.trim();
      const normalizedDescription = input.description ?? null;
      const permissions = toKnownPermissions(input.permissions);
      const currentTime = now();

      try {
        const created = await db.transaction(async (tx) => {
          // Lock the shared admin role row FOR SHARE (obeying global lock order
          // roles(admin) -> roles(other) -> staff -> branches -> users) and re-verify
          // live active global Admin status so a concurrently demoted/disabled caller
          // cannot create roles.
          const [adminRole] = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(eq(roles.slug, ADMIN_ROLE_SLUG))
            .for('share');

          if (adminRole) {
            const actorStillGlobalAdmin = await isActiveGlobalAdminInDb(
              principal.userId,
              adminRole.id,
              tx,
            );
            if (!actorStillGlobalAdmin) {
              throw AppError.forbidden('Only an active global Admin can create roles');
            }
          }

          const [inserted] = await tx
            .insert(roles)
            .values({
              slug: normalizedSlug,
              name: normalizedName,
              description: normalizedDescription,
              isSystem: false,
              requireMfa: input.requireMfa,
              createdAt: currentTime,
              updatedAt: currentTime,
            })
            .returning();

          if (!inserted) {
            throw new Error('Failed to create role');
          }

          if (permissions.length > 0) {
            await tx.insert(rolePermissions).values(
              permissions.map((permission) => ({
                roleId: inserted.id,
                permission,
                createdAt: currentTime,
              })),
            );
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: null,
              action: 'auth.role.created',
              targetType: 'role',
              targetId: inserted.id,
              outcome: 'success',
              metadata: {
                before: { permissions: [] },
                after: toRoleAuditSnapshot(inserted, permissions),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return inserted;
        });

        return toRoleSummary(created, permissions, 0);
      } catch (error) {
        if (extractPgErrorCode(error) === '23505') {
          throw AppError.conflict(`A role with slug "${normalizedSlug}" already exists`);
        }
        throw error;
      }
    },

    async updateRole(principal, roleId, input, meta) {
      assertGlobalAdminRoleEditor(principal, 'edit');

      const nextSlug = input.slug !== undefined ? input.slug.trim().toLowerCase() : undefined;
      const nextName = input.name !== undefined ? input.name.trim() : undefined;
      const nextPermissions =
        input.permissions !== undefined ? toKnownPermissions(input.permissions) : undefined;
      const currentTime = now();

      try {
        const result = await db.transaction(async (tx) => {
          // Obey strict lock order roles(admin) -> roles(other) -> users without upgrading
          // FOR SHARE -> FOR UPDATE on the same row when roleId IS the admin role.
          const [adminRoleRef] = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(eq(roles.slug, ADMIN_ROLE_SLUG))
            .limit(1);

          let existing: RoleRow | undefined;
          if (adminRoleRef && adminRoleRef.id === roleId) {
            const [lockedAdminRole] = await tx
              .select()
              .from(roles)
              .where(eq(roles.id, roleId))
              .for('update');
            existing = lockedAdminRole;
          } else {
            if (adminRoleRef) {
              await tx
                .select({ id: roles.id })
                .from(roles)
                .where(eq(roles.id, adminRoleRef.id))
                .for('share');
            }
            const [lockedRole] = await tx
              .select()
              .from(roles)
              .where(eq(roles.id, roleId))
              .for('update');
            existing = lockedRole;
          }

          if (adminRoleRef) {
            const actorStillGlobalAdmin = await isActiveGlobalAdminInDb(
              principal.userId,
              adminRoleRef.id,
              tx,
            );
            if (!actorStillGlobalAdmin) {
              throw AppError.forbidden('Only an active global Admin can edit roles');
            }
          }

          if (!existing) {
            throw AppError.notFound('Role not found');
          }

          // Security rule: On the Administrator role, a global Admin may change ONLY require_mfa.
          // Name, slug, description, and permissions remain locked (403).
          if (existing.slug === ADMIN_ROLE_SLUG) {
            if (
              input.slug !== undefined ||
              input.name !== undefined ||
              input.description !== undefined ||
              input.permissions !== undefined
            ) {
              throw AppError.forbidden(
                'Only requireMfa can be changed on the Administrator role; name, slug, description, and permissions are locked',
              );
            }
          }

          const permissionsMap = await loadPermissionsByRoleIds([existing.id], tx);
          const beforePermissions = permissionsMap.get(existing.id) ?? [];
          const afterPermissions = nextPermissions ?? beforePermissions;

          const [saved] = await tx
            .update(roles)
            .set({
              slug: nextSlug ?? existing.slug,
              name: nextName ?? existing.name,
              description:
                input.description !== undefined ? input.description : existing.description,
              requireMfa: input.requireMfa !== undefined ? input.requireMfa : existing.requireMfa,
              updatedAt: currentTime,
            })
            .where(eq(roles.id, roleId))
            .returning();

          if (!saved) {
            throw new Error('Failed to update role');
          }

          if (nextPermissions !== undefined) {
            await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId));
            if (nextPermissions.length > 0) {
              await tx.insert(rolePermissions).values(
                nextPermissions.map((permission) => ({
                  roleId: saved.id,
                  permission,
                  createdAt: currentTime,
                })),
              );
            }
          }

          // Dual-defense require_mfa enforcement (trigger 1): when require_mfa switches
          // false -> true, lock affected users rows FOR UPDATE (sorted by id ASC, obeying
          // global lock order roles -> users) before terminating every unverified session
          // so an in-flight login cannot commit a pre-MFA session after deletion.
          let terminatedSessions = 0;
          if (!existing.requireMfa && saved.requireMfa) {
            const affectedUsers = await tx
              .selectDistinct({ userId: userRoles.userId })
              .from(userRoles)
              .where(eq(userRoles.roleId, saved.id))
              .orderBy(asc(userRoles.userId));

            const affectedUserIds = affectedUsers.map((row) => row.userId);
            if (affectedUserIds.length > 0) {
              await tx
                .select({ id: users.id })
                .from(users)
                .where(inArray(users.id, affectedUserIds))
                .orderBy(asc(users.id))
                .for('update');

              const deleted = await tx
                .delete(sessions)
                .where(
                  and(inArray(sessions.userId, affectedUserIds), isNull(sessions.mfaVerifiedAt)),
                )
                .returning({ id: sessions.id });
              terminatedSessions = deleted.length;
            }
          }

          const countsMap = await loadAssignedUserCountsByRoleIds([saved.id], tx);

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: null,
              action: 'auth.role.updated',
              targetType: 'role',
              targetId: saved.id,
              outcome: 'success',
              metadata: {
                before: toRoleAuditSnapshot(existing, beforePermissions),
                after: toRoleAuditSnapshot(saved, afterPermissions),
                terminatedSessions,
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return {
            summary: toRoleSummary(saved, afterPermissions, countsMap.get(saved.id) ?? 0),
            terminatedSessions,
          };
        });

        return {
          ...result.summary,
          terminatedSessions: result.terminatedSessions,
        };
      } catch (error) {
        if (extractPgErrorCode(error) === '23505') {
          throw AppError.conflict(`A role with slug "${nextSlug ?? ''}" already exists`);
        }
        throw error;
      }
    },

    async deleteRole(principal, roleId, meta) {
      assertGlobalAdminRoleEditor(principal, 'delete');

      try {
        await db.transaction(async (tx) => {
          // Acquire FOR SHARE on admin role FIRST (obeying roles(admin) -> roles(other))
          // and re-verify live active global Admin status inside the transaction.
          const [adminRole] = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(eq(roles.slug, ADMIN_ROLE_SLUG))
            .for('share');

          if (adminRole) {
            const actorStillGlobalAdmin = await isActiveGlobalAdminInDb(
              principal.userId,
              adminRole.id,
              tx,
            );
            if (!actorStillGlobalAdmin) {
              throw AppError.forbidden('Only an active global Admin can delete roles');
            }
            if (adminRole.id === roleId) {
              throw AppError.forbidden('The Administrator system role cannot be deleted');
            }
          }

          const [existing] = await tx
            .select()
            .from(roles)
            .where(eq(roles.id, roleId))
            .for('update');

          if (!existing) {
            throw AppError.notFound('Role not found');
          }

          if (existing.slug === ADMIN_ROLE_SLUG || existing.isSystem) {
            throw AppError.forbidden('The Administrator system role cannot be deleted');
          }

          const assignedRows = await tx
            .select({ id: userRoles.id })
            .from(userRoles)
            .where(eq(userRoles.roleId, roleId))
            .limit(1);

          if (assignedRows.length > 0) {
            throw AppError.conflict(
              'Cannot delete a role that is currently assigned to one or more users',
            );
          }

          const permissionsMap = await loadPermissionsByRoleIds([existing.id], tx);
          const beforePermissions = permissionsMap.get(existing.id) ?? [];

          await tx.delete(roles).where(eq(roles.id, roleId));

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: null,
              action: 'auth.role.deleted',
              targetType: 'role',
              targetId: existing.id,
              outcome: 'success',
              metadata: {
                before: toRoleAuditSnapshot(existing, beforePermissions),
                after: null,
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );
        });

        return {
          deleted: true,
          roleId,
        };
      } catch (error) {
        if (extractPgErrorCode(error) === '23503') {
          throw AppError.conflict(
            'Cannot delete a role that is currently assigned to one or more users',
          );
        }
        throw error;
      }
    },

    async listUserRoles(principal, targetUserId) {
      const callerIsAdmin = isGlobalAdmin(principal);
      const branchScope = getAuthorizedBranchScope(principal, PLATFORM_PERMISSIONS.AUTH_USERS_READ);

      if (!callerIsAdmin && branchScope.scope === 'branches' && branchScope.branchIds.length === 0) {
        throw AppError.forbidden();
      }

      const [targetUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, targetUserId))
        .limit(1);

      if (!targetUser) {
        throw AppError.notFound('User not found');
      }

      const conditions: SQL[] = [eq(userRoles.userId, targetUserId)];

      // Security rule: non-Admins see ONLY assignments in branches where they hold
      // auth.users.read (strictly excluding global branch_id IS NULL and other branches).
      if (!callerIsAdmin) {
        conditions.push(isNotNull(userRoles.branchId));
        if (branchScope.scope === 'branches') {
          conditions.push(inArray(userRoles.branchId, branchScope.branchIds));
        }
      }

      const rows = await db
        .select({
          id: userRoles.id,
          userId: userRoles.userId,
          roleId: roles.id,
          roleSlug: roles.slug,
          roleName: roles.name,
          requireMfa: roles.requireMfa,
          branchId: userRoles.branchId,
          branchCode: branches.code,
          branchName: branches.name,
          assignedBy: userRoles.assignedBy,
          createdAt: userRoles.createdAt,
          permission: rolePermissions.permission,
        })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .leftJoin(branches, eq(branches.id, userRoles.branchId))
        .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
        .where(and(...conditions))
        .orderBy(asc(roles.name), asc(branches.name), asc(userRoles.createdAt), asc(userRoles.id));

      const grouped = new Map<
        string,
        Omit<UserRoleAssignmentSummary, 'permissions'> & { rawPermissions: string[] }
      >();

      for (const row of rows) {
        let entry = grouped.get(row.id);
        if (!entry) {
          entry = {
            id: row.id,
            userId: row.userId,
            roleId: row.roleId,
            roleSlug: row.roleSlug,
            roleName: row.roleName,
            requireMfa: row.requireMfa,
            branchId: row.branchId,
            branchCode: row.branchCode,
            branchName: row.branchName,
            assignedBy: row.assignedBy,
            createdAt: row.createdAt.toISOString(),
            rawPermissions: [],
          };
          grouped.set(row.id, entry);
        }
        if (row.permission !== null) {
          entry.rawPermissions.push(row.permission);
        }
      }

      const assignments: UserRoleAssignmentSummary[] = [...grouped.values()].map(
        ({ rawPermissions, ...rest }) => ({
          ...rest,
          permissions: toKnownPermissions(rawPermissions),
        }),
      );

      return {
        userId: targetUserId,
        assignments,
      };
    },

    async assignUserRole(principal, targetUserId, input, meta) {
      // Fail-fast authorization checks before touching DB locks.
      if (!hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, 'any')) {
        throw AppError.forbidden();
      }
      if (principal.userId === targetUserId) {
        throw AppError.forbidden('You cannot change your own role');
      }

      const callerIsAdmin = isGlobalAdmin(principal);
      if (input.branchId === null && !callerIsAdmin) {
        throw AppError.forbidden('Only an Admin can assign an all-branches role assignment');
      }
      if (
        input.branchId !== null &&
        !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, input.branchId)
      ) {
        throw AppError.forbidden('You do not have permission to assign roles for this branch');
      }

      const currentTime = now();

      try {
        return await db.transaction(async (tx) => {
          // Strict global lock order across all services:
          // roles(admin) -> roles(other) -> staff -> branches -> users.
          // 1a. Lock the shared admin role row FOR SHARE FIRST so role assignment serializes
          //     with concurrent role revocations and user/staff deactivations (which lock
          //     roles(admin) FOR UPDATE), ensuring the live-actor check sees committed state.
          const [adminRole] = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(eq(roles.slug, ADMIN_ROLE_SLUG))
            .for('share');

          // 1b. Lock the target role FOR SHARE so assignment cannot race with role delete/edit
          //     (including require_mfa toggling).
          const [targetRole] = await tx
            .select()
            .from(roles)
            .where(eq(roles.id, input.roleId))
            .for('share');

          if (!targetRole) {
            throw AppError.notFound('Role not found');
          }

          // Re-verify live actor active status and current role assignments inside the
          // transaction so a concurrently disabled or demoted caller cannot grant roles.
          const [actorRow] = await tx
            .select({ id: users.id, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, principal.userId))
            .limit(1);

          if (!actorRow || !actorRow.isActive) {
            throw AppError.forbidden('Your account is no longer active');
          }

          const liveActorAssignments = await loadUserAssignments(db, principal.userId, tx);
          const liveActor: AuthenticatedPrincipal = {
            ...principal,
            assignments: liveActorAssignments,
          };
          const liveCallerIsAdmin =
            adminRole !== undefined
              ? isGlobalAdmin(liveActor) &&
                (await isActiveGlobalAdminInDb(principal.userId, adminRole.id, tx))
              : isGlobalAdmin(liveActor);

          const permissionsMap = await loadPermissionsByRoleIds([targetRole.id], tx);
          const targetRolePermissions = permissionsMap.get(targetRole.id) ?? [];

          // Enforce full assignment policy against liveActor (Admin-only for
          // admin/all-branches/auth.roles.manage, no self-assign, no assigning permissions
          // the caller does not currently hold in target branch).
          assertCanAssignRole({
            actor: liveActor,
            targetUserId,
            targetRoleSlug: targetRole.slug,
            targetRolePermissions,
            targetBranchId: input.branchId,
          });

          // 2. Non-Admin home-branch scope rule: a non-Admin may assign roles ONLY to active
          //    staff whose home branch is a branch where the caller holds auth.roles.manage.
          //    Acquires FOR SHARE on staff so a concurrent branch transfer cannot race.
          if (!liveCallerIsAdmin) {
            const staffRecord = await targetStaffLookup.getStaffByUserId(targetUserId, tx, {
              forShare: true,
            });
            if (!staffRecord) {
              throw AppError.forbidden(
                'You can only assign roles to staff members within your authorized branches',
              );
            }
            if (
              !hasPermission(
                liveActor,
                PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
                staffRecord.branchId,
              )
            ) {
              throw AppError.forbidden(
                'You can only assign roles to staff whose home branch is within your role management scope',
              );
            }
            if (!staffRecord.isActive) {
              throw AppError.conflict('Cannot assign roles to an inactive staff member');
            }
          }

          // 3. When assigning to a specific branch, lock the branch row FOR SHARE and verify it
          //    is active so assignment cannot race with branch deactivation.
          let branchCode: string | null = null;
          let branchName: string | null = null;
          if (input.branchId !== null) {
            const activeBranch = await branchService.assertBranchActive(input.branchId, tx, {
              forShare: true,
            });
            branchCode = activeBranch.code;
            branchName = activeBranch.name;
          }

          // 4. Lock the target user row FOR UPDATE so role assignment strictly serializes with
          //    PlatformUserService.syncInvitedUserEmailIfUnactivated (prevents an unactivated
          //    user's email swap from racing with a privileged role assignment).
          const [targetUser] = await tx
            .select({
              id: users.id,
              email: users.email,
              passwordHash: users.passwordHash,
              isActive: users.isActive,
            })
            .from(users)
            .where(eq(users.id, targetUserId))
            .for('update');

          if (!targetUser) {
            throw AppError.notFound('User not found');
          }
          if (!targetUser.isActive) {
            throw AppError.conflict('Cannot assign roles to a disabled user account');
          }

          // Fail-closed login email verification: when the target account has not set a
          // password yet, the caller must send the login email they confirmed, and it must
          // still match users.email under the FOR UPDATE lock. Also refuse a stale
          // expectedLoginEmail if the caller provided one and users.email has since changed.
          const currentLoginEmail = targetUser.email.trim().toLowerCase();
          if (targetUser.passwordHash === null) {
            if (!input.expectedLoginEmail) {
              throw AppError.conflict(
                'This user has not set a password yet. Confirm their current login email and try again.',
              );
            }
            if (input.expectedLoginEmail !== currentLoginEmail) {
              throw AppError.conflict(
                "The user's login email no longer matches the confirmed address. Refresh and verify their current login email before assigning a role.",
              );
            }
          } else if (
            input.expectedLoginEmail !== undefined &&
            input.expectedLoginEmail !== currentLoginEmail
          ) {
            throw AppError.conflict(
              "The user's login email no longer matches the confirmed address. Refresh and verify their current login email before assigning a role.",
            );
          }

          const beforeAssignments = await loadUserAssignments(db, targetUserId, tx);
          const beforePermissions = effectivePermissionsForScope(beforeAssignments, input.branchId);

          const [inserted] = await tx
            .insert(userRoles)
            .values({
              userId: targetUserId,
              roleId: targetRole.id,
              branchId: input.branchId,
              assignedBy: principal.userId,
              createdAt: currentTime,
            })
            .returning();

          if (!inserted) {
            throw new Error('Failed to create role assignment');
          }

          const afterPermissions = [
            ...new Set([...beforePermissions, ...targetRolePermissions]),
          ].sort();

          // Dual-defense require_mfa enforcement (trigger 2): assigning a require_mfa role
          // immediately terminates every session for the target user that has not passed MFA.
          let terminatedSessions = 0;
          if (targetRole.requireMfa) {
            const deleted = await tx
              .delete(sessions)
              .where(and(eq(sessions.userId, targetUserId), isNull(sessions.mfaVerifiedAt)))
              .returning({ id: sessions.id });
            terminatedSessions = deleted.length;
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: input.branchId,
              action: 'auth.user_role.assigned',
              targetType: 'user',
              targetId: targetUserId,
              outcome: 'success',
              metadata: {
                assignmentId: inserted.id,
                roleId: targetRole.id,
                roleSlug: targetRole.slug,
                roleName: targetRole.name,
                branchId: input.branchId,
                requireMfa: targetRole.requireMfa,
                rolePermissions: targetRolePermissions,
                beforePermissions,
                afterPermissions,
                terminatedSessions,
                confirmedLoginEmail: input.expectedLoginEmail ?? null,
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return {
            assignment: {
              id: inserted.id,
              userId: inserted.userId,
              roleId: targetRole.id,
              roleSlug: targetRole.slug,
              roleName: targetRole.name,
              requireMfa: targetRole.requireMfa,
              permissions: targetRolePermissions,
              branchId: inserted.branchId,
              branchCode,
              branchName,
              assignedBy: inserted.assignedBy,
              createdAt: inserted.createdAt.toISOString(),
            },
            terminatedSessions,
          };
        });
      } catch (error) {
        if (extractPgErrorCode(error) === '23505') {
          throw AppError.conflict('This user already holds that role in the selected branch scope');
        }
        throw error;
      }
    },

    async revokeUserRole(principal, targetUserId, assignmentId, meta) {
      if (!hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, 'any')) {
        throw AppError.forbidden();
      }
      if (principal.userId === targetUserId) {
        throw AppError.forbidden('You cannot change your own role');
      }

      return db.transaction(async (tx) => {
        // Lock the admin role row FOR UPDATE FIRST — the exact same row lock used by
        // PlatformUserService.disableUserAndDeleteSessions — so concurrent revoke and
        // disable calls serialize safely and can never leave zero active global Admins.
        const [adminRole] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(eq(roles.slug, ADMIN_ROLE_SLUG))
          .for('update');

        // Lock target user row FOR UPDATE (obeys global lock order: roles -> users) so
        // revocation also serializes with assignment and unactivated email changes.
        const [targetUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, targetUserId))
          .for('update');

        if (!targetUser) {
          throw AppError.notFound('User not found');
        }

        const [assignment] = await tx
          .select({
            id: userRoles.id,
            userId: userRoles.userId,
            roleId: userRoles.roleId,
            branchId: userRoles.branchId,
            roleSlug: roles.slug,
            roleName: roles.name,
          })
          .from(userRoles)
          .innerJoin(roles, eq(roles.id, userRoles.roleId))
          .where(and(eq(userRoles.id, assignmentId), eq(userRoles.userId, targetUserId)))
          .limit(1);

        if (!assignment) {
          throw AppError.notFound('Role assignment not found');
        }

        const [actorRow] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, principal.userId))
          .limit(1);

        if (!actorRow || !actorRow.isActive) {
          throw AppError.forbidden('Your account is no longer active');
        }

        const liveActorAssignments = await loadUserAssignments(db, principal.userId, tx);
        const liveActor: AuthenticatedPrincipal = {
          ...principal,
          assignments: liveActorAssignments,
        };

        const permissionsMap = await loadPermissionsByRoleIds([assignment.roleId], tx);
        const targetRolePermissions = permissionsMap.get(assignment.roleId) ?? [];

        assertCanRevokeRole({
          actor: liveActor,
          targetUserId,
          targetRoleSlug: assignment.roleSlug,
          targetRolePermissions,
          targetBranchId: assignment.branchId,
        });

        // Prevent revoking the last sign-in-capable active global Admin.
        if (adminRole && assignment.roleId === adminRole.id && assignment.branchId === null) {
          const capableAdmins = await listSignInCapableActiveGlobalAdminIds(adminRole.id, tx);
          const targetIsCapableAdmin = capableAdmins.includes(targetUserId);
          const remainingCapableAdmins = capableAdmins.filter((id) => id !== targetUserId);

          if (targetIsCapableAdmin && remainingCapableAdmins.length === 0) {
            throw AppError.conflict('Cannot revoke the last active Admin');
          }
        }

        const beforeAssignments = await loadUserAssignments(db, targetUserId, tx);
        const beforePermissions = effectivePermissionsForScope(
          beforeAssignments,
          assignment.branchId,
        );

        await tx
          .delete(userRoles)
          .where(and(eq(userRoles.id, assignment.id), eq(userRoles.userId, targetUserId)));

        const afterAssignments = await loadUserAssignments(db, targetUserId, tx);
        const afterPermissions = effectivePermissionsForScope(
          afterAssignments,
          assignment.branchId,
        );

        await auditService.record(
          {
            actorUserId: principal.userId,
            branchId: assignment.branchId,
            action: 'auth.user_role.revoked',
            targetType: 'user',
            targetId: targetUserId,
            outcome: 'success',
            metadata: {
              assignmentId: assignment.id,
              roleId: assignment.roleId,
              roleSlug: assignment.roleSlug,
              roleName: assignment.roleName,
              branchId: assignment.branchId,
              rolePermissions: targetRolePermissions,
              beforePermissions,
              afterPermissions,
            },
            ipAddress: meta?.ipAddress ?? null,
            userAgent: meta?.userAgent ?? null,
            requestId: meta?.requestId ?? null,
          },
          tx,
        );

        return {
          revoked: true,
          assignmentId: assignment.id,
          userId: targetUserId,
          roleId: assignment.roleId,
          branchId: assignment.branchId,
        };
      });
    },
  };
}
