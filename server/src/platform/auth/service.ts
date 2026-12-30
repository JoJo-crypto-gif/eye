import { ADMIN_ROLE_SLUG } from '@eye-clinic/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AuditService } from '../audit/index.js';
import { roles, sessions, userRoles, users, type DbExecutor, type PlatformDb } from '../db/index.js';
import type { EmailService } from '../email/index.js';
import { AppError } from '../http/errors.js';
import { assertCanRevokeRole, isGlobalAdmin } from './policy.js';
import { loadUserAssignments } from './sessions.js';
import { issueAuthToken, voidPendingAuthTokens } from './tokens.js';
import type { AuthenticatedPrincipal } from './types.js';

export const INVITE_TOKEN_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours

export const INVITE_NOT_SENT_WARNING =
  'Invite email was not sent — use Resend invite to try again.';

export type DeliverInviteEmailResult =
  | { sent: true; warning: null }
  | { sent: false; warning: string };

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

export type PlatformUserAuditMeta = {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

export type CreateInvitedUserResult = {
  user: PlatformUserLoginStatus;
  rawInviteToken: string;
  inviteExpiresAt: Date;
};

export type SyncInvitedUserEmailResult =
  | { synced: false; reason: 'not_found' | 'password_already_set' | 'unchanged' }
  | { synced: true; previousEmail: string; newEmail: string; voidedTokens: number };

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

/**
 * Platform user lifecycle service interface.
 * Modules (such as HR) call this interface rather than querying `users` or `sessions` directly.
 */
export interface PlatformUserService {
  getLoginStatusesByUserIds(
    userIds: readonly string[],
    executor?: DbExecutor,
  ): Promise<Map<string, PlatformUserLoginStatus>>;
  createInvitedUser(
    input: {
      email: string;
      actorUserId: string;
      branchId: string;
      staffId: string;
      now: Date;
      meta?: PlatformUserAuditMeta;
    },
    executor?: DbExecutor,
  ): Promise<CreateInvitedUserResult>;
  resendUserInvite(
    input: {
      userId: string;
      actorUserId: string;
      branchId: string;
      staffId: string;
      now: Date;
      meta?: PlatformUserAuditMeta;
    },
    executor?: DbExecutor,
  ): Promise<CreateInvitedUserResult>;
  syncInvitedUserEmailIfUnactivated(
    input: {
      userId: string;
      nextEmail: string | null;
      canWriteUsers: boolean;
      actor: AuthenticatedPrincipal;
      branchId: string;
      staffId: string;
      now: Date;
      meta?: PlatformUserAuditMeta;
    },
    executor?: DbExecutor,
  ): Promise<SyncInvitedUserEmailResult>;
  deliverInviteEmail(input: {
    userId: string;
    staffId: string;
    branchId: string;
    actorUserId: string;
    to: string;
    staffName: string;
    rawToken: string;
    expiresAt: Date;
    isResend?: boolean;
    meta?: PlatformUserAuditMeta;
  }): Promise<DeliverInviteEmailResult>;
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

export type CreatePlatformUserServiceOptions = {
  emailService?: EmailService;
  appOrigin?: string;
};

export function createPlatformUserService(
  db: PlatformDb,
  auditService: AuditService,
  serviceOptions: CreatePlatformUserServiceOptions = {},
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

    async createInvitedUser(input, executor = db) {
      const normalizedEmail = input.email.trim().toLowerCase();

      let created:
        | {
            id: string;
            email: string;
            isActive: boolean;
            disabledAt: Date | null;
          }
        | undefined;

      try {
        // Security rule: NEVER attach a staff record to an existing user just because
        // the email matches. Always insert a fresh user row and refuse 409 on collision.
        const [inserted] = await executor
          .insert(users)
          .values({
            email: normalizedEmail,
            passwordHash: null,
            isActive: true,
            disabledAt: null,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning({
            id: users.id,
            email: users.email,
            isActive: users.isActive,
            disabledAt: users.disabledAt,
          });
        created = inserted;
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw AppError.conflict('A login account with that email address already exists');
        }
        throw error;
      }

      if (!created) {
        throw new Error('Failed to create invited user account');
      }

      const issued = await issueAuthToken(
        db,
        {
          userId: created.id,
          purpose: 'set_password',
          ttlMs: INVITE_TOKEN_TTL_MS,
          now: input.now,
        },
        executor,
      );

      await auditService.record(
        {
          actorUserId: input.actorUserId,
          branchId: input.branchId,
          action: 'auth.user.invited',
          targetType: 'user',
          targetId: created.id,
          outcome: 'success',
          metadata: {
            staffId: input.staffId,
            email: created.email,
            expiresAt: issued.expiresAt.toISOString(),
          },
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          requestId: input.meta?.requestId ?? null,
        },
        executor,
      );

      return {
        user: {
          userId: created.id,
          email: created.email,
          isActive: created.isActive,
          hasPassword: false,
          disabledAt: created.disabledAt,
        },
        rawInviteToken: issued.rawToken,
        inviteExpiresAt: issued.expiresAt,
      };
    },

    async resendUserInvite(input, executor = db) {
      const [user] = await executor
        .select({
          id: users.id,
          email: users.email,
          passwordHash: users.passwordHash,
          isActive: users.isActive,
          disabledAt: users.disabledAt,
        })
        .from(users)
        .where(eq(users.id, input.userId))
        .for('update');

      if (!user) {
        throw AppError.notFound('Linked login account not found');
      }
      if (!user.isActive) {
        throw AppError.conflict('Cannot resend invite for a disabled login account');
      }
      if (user.passwordHash !== null) {
        throw AppError.conflict(
          'This user has already set a password. Ask them to use password reset instead.',
        );
      }

      const issued = await issueAuthToken(
        db,
        {
          userId: user.id,
          purpose: 'set_password',
          ttlMs: INVITE_TOKEN_TTL_MS,
          now: input.now,
        },
        executor,
      );

      await auditService.record(
        {
          actorUserId: input.actorUserId,
          branchId: input.branchId,
          action: 'auth.user.invite_resent',
          targetType: 'user',
          targetId: user.id,
          outcome: 'success',
          metadata: {
            staffId: input.staffId,
            email: user.email,
            expiresAt: issued.expiresAt.toISOString(),
          },
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          requestId: input.meta?.requestId ?? null,
        },
        executor,
      );

      return {
        user: {
          userId: user.id,
          email: user.email,
          isActive: user.isActive,
          hasPassword: false,
          disabledAt: user.disabledAt,
        },
        rawInviteToken: issued.rawToken,
        inviteExpiresAt: issued.expiresAt,
      };
    },

    async syncInvitedUserEmailIfUnactivated(input, executor = db) {
      const [user] = await executor
        .select({
          id: users.id,
          email: users.email,
          passwordHash: users.passwordHash,
          isActive: users.isActive,
        })
        .from(users)
        .where(eq(users.id, input.userId))
        .for('update');

      if (!user) {
        return { synced: false, reason: 'not_found' };
      }

      // Security rule: Once a password is set, editing staff.email NEVER changes users.email.
      if (user.passwordHash !== null) {
        return { synced: false, reason: 'password_already_set' };
      }

      if (!input.canWriteUsers) {
        throw AppError.forbidden(
          'Changing the email of an invited staff member before password setup requires auth.users.write permission',
        );
      }

      // Security rule: If the unactivated user holds any role the caller could not revoke,
      // only a global Admin may change their email (prevents account takeover via invite email swap).
      if (!isGlobalAdmin(input.actor)) {
        const targetAssignments = await loadUserAssignments(db, user.id, executor);
        for (const assignment of targetAssignments) {
          try {
            assertCanRevokeRole({
              actor: input.actor,
              targetUserId: user.id,
              targetRoleSlug: assignment.roleSlug,
              targetRolePermissions: assignment.permissions,
              targetBranchId: assignment.branchId,
            });
          } catch {
            throw AppError.forbidden(
              'Only a global Admin can change the email of an invited user who holds roles you cannot revoke',
            );
          }
        }
      }

      const normalizedNext = input.nextEmail ? input.nextEmail.trim().toLowerCase() : null;
      if (!normalizedNext) {
        throw AppError.validation(
          'Email address cannot be cleared while a pending login invite exists',
        );
      }

      if (normalizedNext === user.email) {
        return { synced: false, reason: 'unchanged' };
      }

      try {
        await executor
          .update(users)
          .set({
            email: normalizedNext,
            updatedAt: input.now,
          })
          .where(eq(users.id, user.id));
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw AppError.conflict('A login account with that email address already exists');
        }
        throw error;
      }

      // Void all pending auth links so no link sent to the old email can still be redeemed.
      const voidedTokens = await voidPendingAuthTokens(
        db,
        user.id,
        ['set_password', 'password_reset', 'email_change'],
        input.now,
        executor,
      );

      await auditService.record(
        {
          actorUserId: input.actor.userId,
          branchId: input.branchId,
          action: 'auth.user.invited_email_updated',
          targetType: 'user',
          targetId: user.id,
          outcome: 'success',
          metadata: {
            staffId: input.staffId,
            previousEmail: user.email,
            newEmail: normalizedNext,
            voidedInviteCount: voidedTokens,
            voidedPurposes: ['set_password', 'password_reset', 'email_change'],
          },
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          requestId: input.meta?.requestId ?? null,
        },
        executor,
      );

      return {
        synced: true,
        previousEmail: user.email,
        newEmail: normalizedNext,
        voidedTokens,
      };
    },

    async deliverInviteEmail(input) {
      const inviteUrl = serviceOptions.appOrigin
        ? `${serviceOptions.appOrigin}/set-password?token=${encodeURIComponent(input.rawToken)}`
        : null;

      try {
        if (!serviceOptions.emailService || !inviteUrl) {
          throw new Error('Email transport is not configured');
        }

        await serviceOptions.emailService.send({
          to: input.to,
          category: 'set_password',
          subject: input.isResend
            ? 'Your new Eye Clinic ERP password setup link'
            : 'Set up your Eye Clinic ERP password',
          text: [
            `Hello ${input.staffName},`,
            '',
            input.isResend
              ? 'A new Eye Clinic ERP invite link has been issued for your account. Any earlier setup link is no longer valid.'
              : 'An Eye Clinic ERP login account has been created for you.',
            '',
            'Set your password using this single-use link (valid for 72 hours):',
            inviteUrl,
            '',
            `Link expires at: ${input.expiresAt.toISOString()}`,
            'If you were not expecting this email, contact your clinic administrator.',
          ].join('\n'),
        });

        return { sent: true, warning: null };
      } catch (error) {
        const rawReason = error instanceof Error ? error.message : 'Email delivery failed';
        const safeReason = rawReason
          .replace(/token=[^&\s]+/gi, 'token=[REDACTED]')
          .slice(0, 200);

        await auditService.record({
          actorUserId: input.actorUserId,
          branchId: input.branchId,
          action: 'auth.user.invite_email_failed',
          targetType: 'user',
          targetId: input.userId,
          outcome: 'failure',
          metadata: {
            staffId: input.staffId,
            email: input.to,
            isResend: Boolean(input.isResend),
            errorName: error instanceof Error ? error.name : 'Error',
            errorMessage: safeReason,
          },
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          requestId: input.meta?.requestId ?? null,
        });

        return { sent: false, warning: INVITE_NOT_SENT_WARNING };
      }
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
