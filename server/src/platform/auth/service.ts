import { ADMIN_ROLE_SLUG } from '@eye-clinic/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AuditService } from '../audit/index.js';
import { roles, sessions, userRoles, users, type DbExecutor, type PlatformDb } from '../db/index.js';
import { AppError } from '../http/errors.js';

export type DisableUserResult = {
  disabled: boolean;
  deletedSessions: number;
};

export type PlatformUserLoginStatus = {
  userId: string;
  email: string;
  isActive: boolean;
  hasPassword: boolean;
  disabledAt: Date | null;
};

/**
 * Platform user lifecycle service interface.
 * Modules (such as HR) call this interface rather than querying `users` or `sessions` directly.
 */
export interface PlatformUserService {
  getLoginStatusesByUserIds(
    userIds: readonly string[],
    executor?: DbExecutor,
  ): Promise<Map<string, PlatformUserLoginStatus>>;
  disableUserAndDeleteSessions(
    userId: string,
    actorUserId: string | null,
    options?: {
      branchId?: string | null;
      reason?: string;
      executor?: DbExecutor;
    },
  ): Promise<DisableUserResult>;
}

export function createPlatformUserService(
  db: PlatformDb,
  auditService: AuditService,
): PlatformUserService {
  return {
    async getLoginStatusesByUserIds(userIds, executor = db) {
      const uniqueIds = [...new Set(userIds)];
      const result = new Map<string, PlatformUserLoginStatus>();
      if (uniqueIds.length === 0) {
        return result;
      }

      const rows = await executor
        .select({
          userId: users.id,
          email: users.email,
          isActive: users.isActive,
          hasPassword: sql<boolean>`${users.passwordHash} IS NOT NULL`,
          disabledAt: users.disabledAt,
        })
        .from(users)
        .where(inArray(users.id, uniqueIds));

      for (const row of rows) {
        result.set(row.userId, row);
      }
      return result;
    },

    async disableUserAndDeleteSessions(userId, actorUserId, options = {}) {
      const execute = async (tx: DbExecutor): Promise<DisableUserResult> => {
        // Lock the admin role row so concurrent disable-admin calls serialize safely
        // and cannot race to leave zero active Admins.
        const [adminRole] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(eq(roles.slug, ADMIN_ROLE_SLUG))
          .for('update');

        if (adminRole) {
          const targetAdminAssignments = await tx
            .select({ id: userRoles.id })
            .from(userRoles)
            .where(and(eq(userRoles.userId, userId), eq(userRoles.roleId, adminRole.id)))
            .limit(1);

          if (targetAdminAssignments.length > 0) {
            if (!actorUserId) {
              throw AppError.forbidden('Only an Admin can disable an Admin');
            }

            const actorGlobalAdmin = await tx
              .select({ id: users.id })
              .from(users)
              .innerJoin(userRoles, eq(userRoles.userId, users.id))
              .where(
                and(
                  eq(users.id, actorUserId),
                  eq(users.isActive, true),
                  eq(userRoles.roleId, adminRole.id),
                  isNull(userRoles.branchId),
                ),
              )
              .limit(1);

            if (actorGlobalAdmin.length === 0) {
              throw AppError.forbidden('Only an Admin can disable an Admin');
            }

            const activeAdmins = await tx
              .selectDistinct({ userId: users.id })
              .from(users)
              .innerJoin(userRoles, eq(userRoles.userId, users.id))
              .where(
                and(
                  eq(users.isActive, true),
                  eq(userRoles.roleId, adminRole.id),
                  isNull(userRoles.branchId),
                ),
              );

            const targetIsActiveAdmin = activeAdmins.some((row) => row.userId === userId);
            const remainingActiveAdmins = activeAdmins.filter((row) => row.userId !== userId);

            if (targetIsActiveAdmin && remainingActiveAdmins.length === 0) {
              throw AppError.conflict('Cannot disable the last active Admin');
            }
          }
        }

        const now = new Date();
        const updatedUsers = await tx
          .update(users)
          .set({
            isActive: false,
            disabledAt: now,
            updatedAt: now,
          })
          .where(eq(users.id, userId))
          .returning({ id: users.id });

        const deletedSessions = await tx
          .delete(sessions)
          .where(eq(sessions.userId, userId))
          .returning({ id: sessions.id });

        const disabled = updatedUsers.length > 0;
        if (disabled) {
          await auditService.record(
            {
              actorUserId,
              branchId: options.branchId ?? null,
              action: 'auth.user.disabled',
              targetType: 'user',
              targetId: userId,
              outcome: 'success',
              metadata: {
                deletedSessions: deletedSessions.length,
                ...(options.reason ? { reason: options.reason } : {}),
              },
            },
            tx,
          );
        }

        return {
          disabled,
          deletedSessions: deletedSessions.length,
        };
      };

      if (options.executor) {
        return execute(options.executor);
      }
      return db.transaction(async (tx) => execute(tx));
    },
  };
}
