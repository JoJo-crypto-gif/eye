import { ADMIN_ROLE_SLUG } from '@eye-clinic/shared';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { AuditService } from '../audit/index.js';
import {
  roles,
  sessions,
  userPasskeys,
  userRecoveryCodes,
  userRoles,
  users,
  userTotp,
  webauthnChallenges,
  type DbExecutor,
  type PlatformDb,
} from '../db/index.js';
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

export type DeactivateLinkedUserResult = {
  disabledLogin: boolean;
  deletedSessions: number;
  voidedAuthLinks: number;
  deletedChallenges: number;
};

export type ReactivateLinkedUserResult = {
  reactivatedLogin: boolean;
  removedRoleCount: number;
  deletedSessions: number;
  voidedAuthLinks: number;
  deletedChallenges: number;
};

export type ResetUserLoginForRecoveryResult = {
  user: PlatformUserLoginStatus;
  previousEmail: string;
  newEmail: string;
  removedTotp: boolean;
  removedPasskeyCount: number;
  removedRecoveryCodeCount: number;
  deletedSessions: number;
  voidedAuthLinks: number;
  deletedChallenges: number;
  rawInviteToken: string;
  inviteExpiresAt: Date;
};

/**
 * Returns IDs of active global Admins who are actually capable of signing in
 * (`is_active = true` AND (`password_hash IS NOT NULL` OR at least one enrolled passkey)).
 * Invited/unactivated Admins with no password and no passkeys are excluded so they can
 * never cause the last sign-in-capable Admin to be revoked, disabled, or login-reset.
 */
export async function listSignInCapableActiveGlobalAdminIds(
  adminRoleId: string,
  executor: DbExecutor,
): Promise<string[]> {
  const rows = await executor
    .selectDistinct({ userId: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        eq(users.isActive, true),
        eq(userRoles.roleId, adminRoleId),
        isNull(userRoles.branchId),
        or(
          isNotNull(users.passwordHash),
          sql`EXISTS (SELECT 1 FROM ${userPasskeys} WHERE ${userPasskeys.userId} = ${users.id})`,
        ),
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * Re-verifies inside an active transaction that `userId` is still `is_active = true`
 * and still holds a global (`branch_id IS NULL`) Admin assignment.
 */
export async function isActiveGlobalAdminInDb(
  userId: string,
  adminRoleId: string,
  executor: DbExecutor,
): Promise<boolean> {
  const rows = await executor
    .select({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        eq(users.id, userId),
        eq(users.isActive, true),
        eq(userRoles.roleId, adminRoleId),
        isNull(userRoles.branchId),
      ),
    )
    .limit(1);
  return rows.length > 0;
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
  lockAdminRoleForUpdate(executor: DbExecutor): Promise<void>;
  deactivateLinkedUser(
    input: {
      userId: string;
      actor: AuthenticatedPrincipal;
      branchId: string;
      staffId: string;
      reason?: string | null;
      now: Date;
      meta?: PlatformUserAuditMeta;
    },
    executor?: DbExecutor,
  ): Promise<DeactivateLinkedUserResult>;
  reactivateLinkedUserClearingRoles(
    input: {
      userId: string;
      actorUserId: string;
      branchId: string;
      staffId: string;
      reason?: string | null;
      now: Date;
      meta?: PlatformUserAuditMeta;
    },
    executor?: DbExecutor,
  ): Promise<ReactivateLinkedUserResult>;
  resetUserLoginForRecovery(
    input: {
      userId: string;
      newEmail: string;
      actorUserId: string;
      branchId: string;
      staffId: string;
      reason?: string | null;
      now: Date;
      meta?: PlatformUserAuditMeta;
    },
    executor?: DbExecutor,
  ): Promise<ResetUserLoginForRecoveryResult>;
  disableUserAndDeleteSessions(
    userId: string,
    actorUserId: string | null,
    options?: {
      branchId?: string | null;
      reason?: string;
      now?: Date;
      executor?: DbExecutor;
      meta?: PlatformUserAuditMeta;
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

    async lockAdminRoleForUpdate(executor) {
      await executor
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.slug, ADMIN_ROLE_SLUG))
        .for('update');
    },

    async deactivateLinkedUser(input, executor = db) {
      const execute = async (tx: DbExecutor): Promise<DeactivateLinkedUserResult> => {
        // Ensure admin role lock is held in case caller did not acquire it before staff lock.
        await tx
          .select({ id: roles.id })
          .from(roles)
          .where(eq(roles.slug, ADMIN_ROLE_SLUG))
          .for('update');

        const [targetUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, input.userId))
          .for('update');

        if (!targetUser) {
          return {
            disabledLogin: false,
            deletedSessions: 0,
            voidedAuthLinks: 0,
            deletedChallenges: 0,
          };
        }

        // Security rule: If the target holds ANY role the caller could not revoke
        // (including admin, any role containing auth.roles.manage, all-branches role,
        // another branch's role, or higher permissions), only a global Admin may deactivate.
        if (!isGlobalAdmin(input.actor)) {
          const targetAssignments = await loadUserAssignments(db, targetUser.id, tx);
          for (const assignment of targetAssignments) {
            try {
              assertCanRevokeRole({
                actor: input.actor,
                targetUserId: targetUser.id,
                targetRoleSlug: assignment.roleSlug,
                targetRolePermissions: assignment.permissions,
                targetBranchId: assignment.branchId,
              });
            } catch {
              throw AppError.forbidden(
                'Only a global Admin can deactivate a staff member who holds roles you cannot revoke',
              );
            }
          }
        }

        const disableResult = await this.disableUserAndDeleteSessions(
          targetUser.id,
          input.actor.userId,
          {
            branchId: input.branchId,
            reason: input.reason ?? undefined,
            now: input.now,
            executor: tx,
            meta: input.meta,
          },
        );

        const voidedAuthLinks = await voidPendingAuthTokens(
          db,
          targetUser.id,
          ['set_password', 'password_reset', 'email_change'],
          input.now,
          tx,
        );

        const deletedChallenges = await tx
          .delete(webauthnChallenges)
          .where(eq(webauthnChallenges.userId, targetUser.id))
          .returning({ id: webauthnChallenges.id });

        return {
          disabledLogin: disableResult.disabled,
          deletedSessions: disableResult.deletedSessions,
          voidedAuthLinks,
          deletedChallenges: deletedChallenges.length,
        };
      };

      if (executor !== db) {
        return execute(executor);
      }
      return db.transaction(async (tx) => execute(tx));
    },

    async reactivateLinkedUserClearingRoles(input, executor = db) {
      const execute = async (tx: DbExecutor): Promise<ReactivateLinkedUserResult> => {
        const [targetUser] = await tx
          .select({ id: users.id, email: users.email, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, input.userId))
          .for('update');

        if (!targetUser) {
          return {
            reactivatedLogin: false,
            removedRoleCount: 0,
            deletedSessions: 0,
            voidedAuthLinks: 0,
            deletedChallenges: 0,
          };
        }

        const existingAssignments = await loadUserAssignments(db, targetUser.id, tx);
        const removedRolesSummary = existingAssignments.map((assignment) => ({
          roleId: assignment.roleId,
          roleSlug: assignment.roleSlug,
          branchId: assignment.branchId,
        }));

        // Security rule: Reactivation removes ALL old role assignments so roles must
        // be intentionally granted again, deletes any leftover sessions, voids any
        // pending auth tokens, and clears WebAuthn challenges.
        const deletedRoles = await tx
          .delete(userRoles)
          .where(eq(userRoles.userId, targetUser.id))
          .returning({ id: userRoles.id });

        const deletedSessions = await tx
          .delete(sessions)
          .where(eq(sessions.userId, targetUser.id))
          .returning({ id: sessions.id });

        const voidedAuthLinks = await voidPendingAuthTokens(
          db,
          targetUser.id,
          ['set_password', 'password_reset', 'email_change'],
          input.now,
          tx,
        );

        const deletedChallenges = await tx
          .delete(webauthnChallenges)
          .where(eq(webauthnChallenges.userId, targetUser.id))
          .returning({ id: webauthnChallenges.id });

        await tx
          .update(users)
          .set({
            isActive: true,
            disabledAt: null,
            updatedAt: input.now,
          })
          .where(eq(users.id, targetUser.id));

        // Recorded at branchId: null (Admin-only) because removedRoles may span global
        // and other-branch assignments; hr.staff.reactivated already logs the branch event.
        await auditService.record(
          {
            actorUserId: input.actorUserId,
            branchId: null,
            action: 'auth.user.reactivated',
            targetType: 'user',
            targetId: targetUser.id,
            outcome: 'success',
            metadata: {
              staffId: input.staffId,
              homeBranchId: input.branchId,
              email: targetUser.email,
              removedRoleCount: deletedRoles.length,
              removedRoles: removedRolesSummary,
              deletedSessions: deletedSessions.length,
              voidedAuthLinks,
              deletedChallenges: deletedChallenges.length,
              ...(input.reason ? { reason: input.reason } : {}),
            },
            ipAddress: input.meta?.ipAddress ?? null,
            userAgent: input.meta?.userAgent ?? null,
            requestId: input.meta?.requestId ?? null,
          },
          tx,
        );

        return {
          reactivatedLogin: true,
          removedRoleCount: deletedRoles.length,
          deletedSessions: deletedSessions.length,
          voidedAuthLinks,
          deletedChallenges: deletedChallenges.length,
        };
      };

      if (executor !== db) {
        return execute(executor);
      }
      return db.transaction(async (tx) => execute(tx));
    },

    async resetUserLoginForRecovery(input, executor = db) {
      const normalizedEmail = input.newEmail.trim().toLowerCase();

      const execute = async (tx: DbExecutor): Promise<ResetUserLoginForRecoveryResult> => {
        // Lock the shared admin role row FOR UPDATE (already acquired first by resetStaffLogin)
        // so last-Admin protection and live actor re-verification serialize with revoke/disable.
        const [adminRole] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(eq(roles.slug, ADMIN_ROLE_SLUG))
          .for('update');

        if (adminRole) {
          const actorStillGlobalAdmin = await isActiveGlobalAdminInDb(
            input.actorUserId,
            adminRole.id,
            tx,
          );
          if (!actorStillGlobalAdmin) {
            throw AppError.forbidden('Only an active global Admin can reset a staff login');
          }
        }

        const [targetUser] = await tx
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

        if (!targetUser) {
          throw AppError.notFound('Linked login account not found');
        }
        if (!targetUser.isActive) {
          throw AppError.conflict(
            'Cannot reset login for a disabled user account. Reactivate the staff member first.',
          );
        }

        // Prevent resetting the last sign-in-capable active global Admin (wiping password
        // and passkeys would leave zero Admins able to sign in).
        if (adminRole) {
          const capableAdmins = await listSignInCapableActiveGlobalAdminIds(adminRole.id, tx);
          const targetIsCapableAdmin = capableAdmins.includes(targetUser.id);
          const remainingCapableAdmins = capableAdmins.filter((id) => id !== targetUser.id);
          if (targetIsCapableAdmin && remainingCapableAdmins.length === 0) {
            throw AppError.conflict('Cannot reset login for the last active Admin');
          }
        }

        const previousEmail = targetUser.email;
        const hadExistingCredential = targetUser.passwordHash !== null;

        try {
          await tx
            .update(users)
            .set({
              email: normalizedEmail,
              passwordHash: null,
              updatedAt: input.now,
            })
            .where(eq(users.id, targetUser.id));
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            throw AppError.conflict('A login account with that email address already exists');
          }
          throw error;
        }

        const deletedTotp = await tx
          .delete(userTotp)
          .where(eq(userTotp.userId, targetUser.id))
          .returning({ userId: userTotp.userId });

        const deletedPasskeys = await tx
          .delete(userPasskeys)
          .where(eq(userPasskeys.userId, targetUser.id))
          .returning({ id: userPasskeys.id });

        const deletedRecoveryCodes = await tx
          .delete(userRecoveryCodes)
          .where(eq(userRecoveryCodes.userId, targetUser.id))
          .returning({ id: userRecoveryCodes.id });

        const deletedChallenges = await tx
          .delete(webauthnChallenges)
          .where(eq(webauthnChallenges.userId, targetUser.id))
          .returning({ id: webauthnChallenges.id });

        const deletedSessions = await tx
          .delete(sessions)
          .where(eq(sessions.userId, targetUser.id))
          .returning({ id: sessions.id });

        // Void every previously issued auth link BEFORE issuing the fresh invite.
        const voidedAuthLinks = await voidPendingAuthTokens(
          db,
          targetUser.id,
          ['set_password', 'password_reset', 'email_change'],
          input.now,
          tx,
        );

        const issued = await issueAuthToken(
          db,
          {
            userId: targetUser.id,
            purpose: 'set_password',
            ttlMs: INVITE_TOKEN_TTL_MS,
            now: input.now,
          },
          tx,
        );

        await auditService.record(
          {
            actorUserId: input.actorUserId,
            branchId: input.branchId,
            action: 'auth.user.login_reset',
            targetType: 'user',
            targetId: targetUser.id,
            outcome: 'success',
            metadata: {
              staffId: input.staffId,
              previousEmail,
              newEmail: normalizedEmail,
              hadExistingCredential,
              removedTotp: deletedTotp.length > 0,
              removedPasskeyCount: deletedPasskeys.length,
              removedBackupCodeCount: deletedRecoveryCodes.length,
              deletedSessions: deletedSessions.length,
              voidedAuthLinks,
              deletedChallenges: deletedChallenges.length,
              expiresAt: issued.expiresAt.toISOString(),
              ...(input.reason ? { reason: input.reason } : {}),
            },
            ipAddress: input.meta?.ipAddress ?? null,
            userAgent: input.meta?.userAgent ?? null,
            requestId: input.meta?.requestId ?? null,
          },
          tx,
        );

        return {
          user: {
            userId: targetUser.id,
            email: normalizedEmail,
            isActive: true,
            hasPassword: false,
            disabledAt: null,
          },
          previousEmail,
          newEmail: normalizedEmail,
          removedTotp: deletedTotp.length > 0,
          removedPasskeyCount: deletedPasskeys.length,
          removedRecoveryCodeCount: deletedRecoveryCodes.length,
          deletedSessions: deletedSessions.length,
          voidedAuthLinks,
          deletedChallenges: deletedChallenges.length,
          rawInviteToken: issued.rawToken,
          inviteExpiresAt: issued.expiresAt,
        };
      };

      if (executor !== db) {
        return execute(executor);
      }
      return db.transaction(async (tx) => execute(tx));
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

            const actorStillGlobalAdmin = await isActiveGlobalAdminInDb(
              actorUserId,
              adminRole.id,
              tx,
            );

            if (!actorStillGlobalAdmin) {
              throw AppError.forbidden('Only an Admin can disable an Admin');
            }

            const capableAdmins = await listSignInCapableActiveGlobalAdminIds(adminRole.id, tx);
            const targetIsCapableAdmin = capableAdmins.includes(userId);
            const remainingCapableAdmins = capableAdmins.filter((id) => id !== userId);

            if (targetIsCapableAdmin && remainingCapableAdmins.length === 0) {
              throw AppError.conflict('Cannot disable the last active Admin');
            }
          }
        }

        // Lock the target user row FOR UPDATE before disabling and deleting sessions so
        // an in-flight login (holding users FOR SHARE) strictly serializes with disable.
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');

        const now = options.now ?? new Date();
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
              ipAddress: options.meta?.ipAddress ?? null,
              userAgent: options.meta?.userAgent ?? null,
              requestId: options.meta?.requestId ?? null,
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
