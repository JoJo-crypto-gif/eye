import {
  buildPaginationMeta,
  getPaginationOffset,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type CreateStaffLoginRequest,
  type CreateStaffRequest,
  type CreateStaffResponse,
  type DeactivateStaffRequest,
  type DeactivateStaffResponse,
  type ReactivateStaffRequest,
  type ReactivateStaffResponse,
  type ResetStaffLoginRequest,
  type ResetStaffLoginResponse,
  type StaffListQuery,
  type StaffListResponse,
  type StaffLoginInviteResponse,
  type StaffLoginStatus,
  type StaffSummary,
  type UpdateStaffRequest,
} from '@eye-clinic/shared';
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { AuditService } from '../../platform/audit/index.js';
import {
  getAuthorizedBranchScope,
  hasPermission,
  isGlobalAdmin,
  RATE_LIMIT_POLICIES,
  type AuthenticatedPrincipal,
  type CreateInvitedUserResult,
  type PlatformUserLoginStatus,
  type PlatformUserService,
  type RateLimiter,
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
  ): Promise<CreateStaffResponse>;
  updateStaff(
    principal: AuthenticatedPrincipal,
    staffId: string,
    input: UpdateStaffRequest,
    meta?: StaffRequestMeta,
  ): Promise<StaffSummary>;
  createStaffLogin(
    principal: AuthenticatedPrincipal,
    staffId: string,
    input?: CreateStaffLoginRequest,
    meta?: StaffRequestMeta,
  ): Promise<StaffLoginInviteResponse>;
  resendStaffInvite(
    principal: AuthenticatedPrincipal,
    staffId: string,
    meta?: StaffRequestMeta,
  ): Promise<StaffLoginInviteResponse>;
  deactivateStaff(
    principal: AuthenticatedPrincipal,
    staffId: string,
    input?: DeactivateStaffRequest,
    meta?: StaffRequestMeta,
  ): Promise<DeactivateStaffResponse>;
  reactivateStaff(
    principal: AuthenticatedPrincipal,
    staffId: string,
    input?: ReactivateStaffRequest,
    meta?: StaffRequestMeta,
  ): Promise<ReactivateStaffResponse>;
  resetStaffLogin(
    principal: AuthenticatedPrincipal,
    staffId: string,
    input: ResetStaffLoginRequest,
    meta?: StaffRequestMeta,
  ): Promise<ResetStaffLoginResponse>;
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
  rateLimiter: RateLimiter;
  now?: () => Date;
};

export function createStaffService(deps: CreateStaffServiceDeps): StaffService {
  const { db, auditService, branchService, platformUserService, rateLimiter } = deps;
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

      const wantsLogin = input.createLogin === true;
      if (wantsLogin && !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, input.branchId)) {
        throw AppError.forbidden('Creating a staff login requires auth.users.write permission');
      }

      const normalizedEmployeeCode = input.employeeCode.trim().toUpperCase();
      const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
      if (wantsLogin && !normalizedEmail) {
        throw AppError.validation('Work email is required when creating a login');
      }

      const currentTime = now();

      try {
        const { created, branch, invited } = await db.transaction(async (tx) => {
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

          let finalStaff = inserted;
          let invitedResult: CreateInvitedUserResult | null = null;

          if (wantsLogin) {
            invitedResult = await platformUserService.createInvitedUser(
              {
                email: normalizedEmail!,
                actorUserId: principal.userId,
                branchId: activeBranch.id,
                staffId: inserted.id,
                now: currentTime,
                meta,
              },
              tx,
            );

            const [linked] = await tx
              .update(staff)
              .set({
                userId: invitedResult.user.userId,
                updatedAt: currentTime,
              })
              .where(eq(staff.id, inserted.id))
              .returning();

            if (!linked) {
              throw new Error('Failed to link invited login to staff record');
            }
            finalStaff = linked;
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: finalStaff.branchId,
              action: 'hr.staff.created',
              targetType: 'staff',
              targetId: finalStaff.id,
              outcome: 'success',
              metadata: {
                after: toStaffAuditSnapshot(finalStaff),
                loginCreated: wantsLogin,
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return { created: finalStaff, branch: activeBranch, invited: invitedResult };
        });

        let inviteEmailSent: boolean | undefined;
        let warning: string | null = null;

        if (invited) {
          const delivery = await platformUserService.deliverInviteEmail({
            userId: invited.user.userId,
            staffId: created.id,
            branchId: created.branchId,
            actorUserId: principal.userId,
            to: invited.user.email,
            staffName: `${created.firstName} ${created.lastName}`,
            rawToken: invited.rawInviteToken,
            expiresAt: invited.inviteExpiresAt,
            meta,
          });
          inviteEmailSent = delivery.sent;
          warning = delivery.warning;
        }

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
        const loginMap = new Map<string, PlatformUserLoginStatus>(
          invited ? [[invited.user.userId, invited.user]] : [],
        );
        const summary = toStaffSummary(created, branchMap, loginMap);
        return invited ? { ...summary, inviteEmailSent, warning } : summary;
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

          // Invited-user email edit rule:
          // - If linked user has password_hash IS NULL, changing staff email requires auth.users.write,
          //   updates users.email (409 on collision), and voids old set_password tokens.
          // - Once password_hash IS NOT NULL, editing staff.email NEVER changes users.email.
          const emailChanged = nextEmail !== undefined && nextEmail !== existing.email;
          let invitedUserEmailSynced = false;

          if (emailChanged && existing.userId !== null) {
            const canWriteUsers =
              hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, existing.branchId) &&
              (!isBranchTransfer ||
                hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, nextBranchId));

            const syncResult = await platformUserService.syncInvitedUserEmailIfUnactivated(
              {
                userId: existing.userId,
                nextEmail: nextEmail ?? null,
                canWriteUsers,
                actor: principal,
                branchId: nextBranchId,
                staffId: existing.id,
                now: currentTime,
                meta,
              },
              tx,
            );
            invitedUserEmailSynced = syncResult.synced;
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
                invitedUserEmailSynced,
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

    async createStaffLogin(principal, staffId, input = {}, meta) {
      if (
        !hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, 'any') ||
        !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, 'any')
      ) {
        throw AppError.forbidden();
      }

      const providedEmail = input.email ? input.email.trim().toLowerCase() : null;
      const currentTime = now();

      try {
        const { updated, invited } = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(staff)
            .where(eq(staff.id, staffId))
            .for('update');

          if (!existing) {
            throw AppError.notFound('Staff member not found');
          }

          if (
            !hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, existing.branchId) ||
            !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, existing.branchId)
          ) {
            throw AppError.forbidden();
          }

          if (!existing.isActive) {
            throw AppError.conflict('Cannot create a login for a deactivated staff member');
          }

          if (existing.userId !== null) {
            throw AppError.conflict('This staff member already has a login account');
          }

          // Acquire FOR SHARE on home branch so login creation cannot run on an inactive branch.
          await branchService.assertBranchActive(existing.branchId, tx, { forShare: true });

          const effectiveEmail = providedEmail ?? existing.email;
          if (!effectiveEmail) {
            throw AppError.validation('A work email address is required to create a login');
          }

          const invitedResult = await platformUserService.createInvitedUser(
            {
              email: effectiveEmail,
              actorUserId: principal.userId,
              branchId: existing.branchId,
              staffId: existing.id,
              now: currentTime,
              meta,
            },
            tx,
          );

          const [saved] = await tx
            .update(staff)
            .set({
              userId: invitedResult.user.userId,
              email: existing.email ?? effectiveEmail,
              updatedAt: currentTime,
            })
            .where(eq(staff.id, existing.id))
            .returning();

          if (!saved) {
            throw new Error('Failed to link login to staff record');
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: saved.branchId,
              action: 'hr.staff.login_created',
              targetType: 'staff',
              targetId: saved.id,
              outcome: 'success',
              metadata: {
                userId: invitedResult.user.userId,
                loginEmail: invitedResult.user.email,
                inviteExpiresAt: invitedResult.inviteExpiresAt.toISOString(),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return { updated: saved, invited: invitedResult };
        });

        const delivery = await platformUserService.deliverInviteEmail({
          userId: invited.user.userId,
          staffId: updated.id,
          branchId: updated.branchId,
          actorUserId: principal.userId,
          to: invited.user.email,
          staffName: `${updated.firstName} ${updated.lastName}`,
          rawToken: invited.rawInviteToken,
          expiresAt: invited.inviteExpiresAt,
          meta,
        });

        const [summary] = await hydrateStaffRows([updated]);
        if (!summary) {
          throw new Error('Failed to hydrate staff summary');
        }
        return {
          staff: summary,
          inviteExpiresAt: invited.inviteExpiresAt.toISOString(),
          inviteEmailSent: delivery.sent,
          warning: delivery.warning,
          message: delivery.sent
            ? 'Login created and 72-hour invite email sent.'
            : `Login created, but ${delivery.warning}`,
        };
      } catch (error) {
        const constraint = extractPgUniqueConstraint(error);
        if (constraint !== null && constraint.includes('email')) {
          throw AppError.conflict('A staff record with that email address already exists');
        }
        throw error;
      }
    },

    async resendStaffInvite(principal, staffId, meta) {
      if (
        !hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, 'any') ||
        !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, 'any')
      ) {
        throw AppError.forbidden();
      }

      const [preflight] = await db.select().from(staff).where(eq(staff.id, staffId)).limit(1);
      if (!preflight) {
        throw AppError.notFound('Staff member not found');
      }

      if (
        !hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, preflight.branchId) ||
        !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, preflight.branchId)
      ) {
        throw AppError.forbidden();
      }

      if (!preflight.isActive) {
        throw AppError.conflict('Cannot resend an invite for a deactivated staff member');
      }
      if (!preflight.userId) {
        throw AppError.conflict('This staff member does not have a login account');
      }

      const statusMap = await platformUserService.getLoginStatusesByUserIds([preflight.userId]);
      const loginStatus = statusMap.get(preflight.userId);
      if (!loginStatus) {
        throw AppError.notFound('Linked login account not found');
      }
      if (!loginStatus.isActive) {
        throw AppError.conflict('Cannot resend invite for a disabled login account');
      }
      if (loginStatus.hasPassword) {
        throw AppError.conflict(
          'This user has already set a password. Ask them to use password reset instead.',
        );
      }

      const currentTime = now();
      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.inviteResend,
        { ip: meta?.ipAddress ?? 'unknown', accountKey: preflight.userId },
        currentTime,
      );

      const { updated, resent } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(staff)
          .where(eq(staff.id, staffId))
          .for('update');

        if (!locked) {
          throw AppError.notFound('Staff member not found');
        }
        if (
          !hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, locked.branchId) ||
          !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, locked.branchId)
        ) {
          throw AppError.forbidden();
        }
        if (!locked.isActive) {
          throw AppError.conflict('Cannot resend an invite for a deactivated staff member');
        }
        if (!locked.userId) {
          throw AppError.conflict('This staff member does not have a login account');
        }

        await branchService.assertBranchActive(locked.branchId, tx, { forShare: true });

        const resentResult = await platformUserService.resendUserInvite(
          {
            userId: locked.userId,
            actorUserId: principal.userId,
            branchId: locked.branchId,
            staffId: locked.id,
            now: currentTime,
            meta,
          },
          tx,
        );

        return { updated: locked, resent: resentResult };
      });

      const delivery = await platformUserService.deliverInviteEmail({
        userId: resent.user.userId,
        staffId: updated.id,
        branchId: updated.branchId,
        actorUserId: principal.userId,
        to: resent.user.email,
        staffName: `${updated.firstName} ${updated.lastName}`,
        rawToken: resent.rawInviteToken,
        expiresAt: resent.inviteExpiresAt,
        isResend: true,
        meta,
      });

      const [summary] = await hydrateStaffRows([updated]);
      if (!summary) {
        throw new Error('Failed to hydrate staff summary');
      }
      return {
        staff: summary,
        inviteExpiresAt: resent.inviteExpiresAt.toISOString(),
        inviteEmailSent: delivery.sent,
        warning: delivery.warning,
        message: delivery.sent
          ? 'A fresh 72-hour invite email was sent and any previous link was voided.'
          : delivery.warning,
      };
    },

    async deactivateStaff(principal, staffId, input = {}, meta) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_DEACTIVATE, 'any')) {
        throw AppError.forbidden();
      }

      const reason = input.reason ?? null;
      const currentTime = now();

      const result = await db.transaction(async (tx) => {
        // Global lock order across all transactions: roles -> staff -> branches -> users.
        // Acquiring the shared admin role lock first prevents deadlocks with role
        // assignment/revocation and serializes last-Admin protection safely.
        await platformUserService.lockAdminRoleForUpdate(tx);

        const [existing] = await tx
          .select()
          .from(staff)
          .where(eq(staff.id, staffId))
          .for('update');

        if (!existing) {
          throw AppError.notFound('Staff member not found');
        }

        // Always enforce hr.staff.deactivate against the DB record's home branch.
        if (!hasPermission(principal, HR_PERMISSIONS.STAFF_DEACTIVATE, existing.branchId)) {
          throw AppError.forbidden();
        }

        if (existing.userId !== null && existing.userId === principal.userId) {
          throw AppError.forbidden('You cannot deactivate your own staff record');
        }

        if (!existing.isActive) {
          throw AppError.conflict('Staff member is already deactivated');
        }

        let userResult = {
          disabledLogin: false,
          deletedSessions: 0,
          voidedAuthLinks: 0,
          deletedChallenges: 0,
        };

        if (existing.userId !== null) {
          userResult = await platformUserService.deactivateLinkedUser(
            {
              userId: existing.userId,
              actor: principal,
              branchId: existing.branchId,
              staffId: existing.id,
              reason,
              now: currentTime,
              meta,
            },
            tx,
          );
        }

        const [saved] = await tx
          .update(staff)
          .set({
            isActive: false,
            deactivatedAt: currentTime,
            updatedAt: currentTime,
          })
          .where(eq(staff.id, existing.id))
          .returning();

        if (!saved) {
          throw new Error('Failed to deactivate staff record');
        }

        await auditService.record(
          {
            actorUserId: principal.userId,
            branchId: saved.branchId,
            action: 'hr.staff.deactivated',
            targetType: 'staff',
            targetId: saved.id,
            outcome: 'success',
            metadata: {
              userId: saved.userId,
              disabledLogin: userResult.disabledLogin,
              deletedSessions: userResult.deletedSessions,
              voidedAuthLinks: userResult.voidedAuthLinks,
              deletedChallenges: userResult.deletedChallenges,
              ...(reason ? { reason } : {}),
            },
            ipAddress: meta?.ipAddress ?? null,
            userAgent: meta?.userAgent ?? null,
            requestId: meta?.requestId ?? null,
          },
          tx,
        );

        return { saved, ...userResult };
      });

      const [summary] = await hydrateStaffRows([result.saved]);
      if (!summary) {
        throw new Error('Failed to hydrate deactivated staff summary');
      }

      return {
        staff: summary,
        disabledLogin: result.disabledLogin,
        deletedSessions: result.deletedSessions,
        voidedAuthLinks: result.voidedAuthLinks,
        deletedChallenges: result.deletedChallenges,
        message: result.disabledLogin
          ? 'Staff member deactivated, login disabled, and active sessions and links revoked.'
          : 'Staff member deactivated.',
      };
    },

    async reactivateStaff(principal, staffId, input = {}, meta) {
      if (!isGlobalAdmin(principal)) {
        throw AppError.forbidden('Only a global Admin can reactivate a deactivated staff member');
      }

      const reason = input.reason ?? null;
      const currentTime = now();

      const result = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(staff)
          .where(eq(staff.id, staffId))
          .for('update');

        if (!existing) {
          throw AppError.notFound('Staff member not found');
        }

        if (existing.isActive) {
          throw AppError.conflict('Staff member is already active');
        }

        // Acquire FOR SHARE on the home branch inside the same transaction so reactivation
        // cannot succeed on an inactive branch or race with branch deactivation.
        await branchService.assertBranchActive(existing.branchId, tx, { forShare: true });

        let reactivatedLogin = false;
        let removedRoleCount = 0;
        let deletedSessions = 0;

        if (existing.userId !== null) {
          const userRes = await platformUserService.reactivateLinkedUserClearingRoles(
            {
              userId: existing.userId,
              actorUserId: principal.userId,
              branchId: existing.branchId,
              staffId: existing.id,
              reason,
              now: currentTime,
              meta,
            },
            tx,
          );
          reactivatedLogin = userRes.reactivatedLogin;
          removedRoleCount = userRes.removedRoleCount;
          deletedSessions = userRes.deletedSessions;
        }

        const [saved] = await tx
          .update(staff)
          .set({
            isActive: true,
            deactivatedAt: null,
            updatedAt: currentTime,
          })
          .where(eq(staff.id, existing.id))
          .returning();

        if (!saved) {
          throw new Error('Failed to reactivate staff record');
        }

        await auditService.record(
          {
            actorUserId: principal.userId,
            branchId: saved.branchId,
            action: 'hr.staff.reactivated',
            targetType: 'staff',
            targetId: saved.id,
            outcome: 'success',
            metadata: {
              userId: saved.userId,
              reactivatedLogin,
              removedRoleCount,
              deletedSessions,
              ...(reason ? { reason } : {}),
            },
            ipAddress: meta?.ipAddress ?? null,
            userAgent: meta?.userAgent ?? null,
            requestId: meta?.requestId ?? null,
          },
          tx,
        );

        return { saved, reactivatedLogin, removedRoleCount };
      });

      const [summary] = await hydrateStaffRows([result.saved]);
      if (!summary) {
        throw new Error('Failed to hydrate reactivated staff summary');
      }

      return {
        staff: summary,
        reactivatedLogin: result.reactivatedLogin,
        removedRoleCount: result.removedRoleCount,
        message: result.reactivatedLogin
          ? `Staff member reactivated and login re-enabled. Removed ${result.removedRoleCount} previous role assignment${result.removedRoleCount === 1 ? '' : 's'} — grant roles again as needed.`
          : 'Staff member reactivated.',
      };
    },

    async resetStaffLogin(principal, staffId, input, meta) {
      if (!isGlobalAdmin(principal)) {
        throw AppError.forbidden('Only a global Admin can reset a staff login');
      }

      const normalizedEmail = input.email.trim().toLowerCase();
      const reason = input.reason ?? null;
      const currentTime = now();

      try {
        const { updated, reset } = await db.transaction(async (tx) => {
          // Global lock order: roles -> staff -> branches -> users -> auth_tokens.
          // Lock the shared admin role row first so last-Admin protection and live actor
          // re-checks serialize cleanly with role revocation and deactivation.
          await platformUserService.lockAdminRoleForUpdate(tx);

          const [existing] = await tx
            .select()
            .from(staff)
            .where(eq(staff.id, staffId))
            .for('update');

          if (!existing) {
            throw AppError.notFound('Staff member not found');
          }

          if (!existing.isActive) {
            throw AppError.conflict('Cannot reset login for a deactivated staff member');
          }

          if (existing.userId === null) {
            throw AppError.conflict('This staff member does not have a login account');
          }

          if (existing.userId === principal.userId) {
            throw AppError.forbidden(
              'You cannot reset your own login through the admin recovery endpoint',
            );
          }

          await branchService.assertBranchActive(existing.branchId, tx, { forShare: true });

          const resetResult = await platformUserService.resetUserLoginForRecovery(
            {
              userId: existing.userId,
              newEmail: normalizedEmail,
              actorUserId: principal.userId,
              branchId: existing.branchId,
              staffId: existing.id,
              reason,
              now: currentTime,
              meta,
            },
            tx,
          );

          const [saved] = await tx
            .update(staff)
            .set({
              email: normalizedEmail,
              updatedAt: currentTime,
            })
            .where(eq(staff.id, existing.id))
            .returning();

          if (!saved) {
            throw new Error('Failed to update staff email during login reset');
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              branchId: saved.branchId,
              action: 'hr.staff.login_reset',
              targetType: 'staff',
              targetId: saved.id,
              outcome: 'success',
              metadata: {
                userId: saved.userId,
                previousEmail: resetResult.previousEmail,
                newEmail: resetResult.newEmail,
                removedTotp: resetResult.removedTotp,
                removedPasskeyCount: resetResult.removedPasskeyCount,
                removedBackupCodeCount: resetResult.removedRecoveryCodeCount,
                deletedSessions: resetResult.deletedSessions,
                voidedAuthLinks: resetResult.voidedAuthLinks,
                deletedChallenges: resetResult.deletedChallenges,
                inviteExpiresAt: resetResult.inviteExpiresAt.toISOString(),
                ...(reason ? { reason } : {}),
              },
              ipAddress: meta?.ipAddress ?? null,
              userAgent: meta?.userAgent ?? null,
              requestId: meta?.requestId ?? null,
            },
            tx,
          );

          return { updated: saved, reset: resetResult };
        });

        const delivery = await platformUserService.deliverInviteEmail({
          userId: reset.user.userId,
          staffId: updated.id,
          branchId: updated.branchId,
          actorUserId: principal.userId,
          to: reset.newEmail,
          staffName: `${updated.firstName} ${updated.lastName}`,
          rawToken: reset.rawInviteToken,
          expiresAt: reset.inviteExpiresAt,
          isResend: true,
          meta,
        });

        const [summary] = await hydrateStaffRows([updated]);
        if (!summary) {
          throw new Error('Failed to hydrate staff summary after login reset');
        }

        return {
          staff: summary,
          previousEmail: reset.previousEmail,
          newEmail: reset.newEmail,
          removedTotp: reset.removedTotp,
          removedPasskeyCount: reset.removedPasskeyCount,
          removedRecoveryCodeCount: reset.removedRecoveryCodeCount,
          deletedSessions: reset.deletedSessions,
          voidedAuthLinks: reset.voidedAuthLinks,
          deletedChallenges: reset.deletedChallenges,
          inviteExpiresAt: reset.inviteExpiresAt.toISOString(),
          inviteEmailSent: delivery.sent,
          warning: delivery.warning,
          message: delivery.sent
            ? `Login reset for ${reset.newEmail}. Previous password, MFA factors, sessions, and links were cleared, and a fresh 72-hour invite was sent.`
            : `Login reset for ${reset.newEmail} and previous credentials, MFA factors, sessions, and links were cleared, but ${delivery.warning}`,
        };
      } catch (error) {
        const constraint = extractPgUniqueConstraint(error);
        if (constraint !== null && constraint.includes('email')) {
          throw AppError.conflict('A staff record with that email address already exists');
        }
        throw error;
      }
    },
  };
}
