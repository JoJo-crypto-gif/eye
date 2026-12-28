import { eq } from 'drizzle-orm';
import type { AuditService } from '../audit/index.js';
import { sessions, users, type DbExecutor, type PlatformDb } from '../db/index.js';

export type DisableUserResult = {
  disabled: boolean;
  deletedSessions: number;
};

/**
 * Platform user lifecycle service interface.
 * Modules (such as HR) call this interface rather than querying `users` or `sessions` directly.
 */
export interface PlatformUserService {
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
    async disableUserAndDeleteSessions(userId, actorUserId, options = {}) {
      const execute = async (tx: DbExecutor): Promise<DisableUserResult> => {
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
