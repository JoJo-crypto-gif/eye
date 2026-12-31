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
  type DeleteStaffPhotoResponse,
  type EmploymentType,
  type ReactivateStaffRequest,
  type ReactivateStaffResponse,
  type ResetStaffLoginRequest,
  type ResetStaffLoginResponse,
  type StaffDetail,
  type StaffGender,
  type StaffListQuery,
  type StaffListResponse,
  type StaffLoginInviteResponse,
  type StaffLoginStatus,
  type StaffManagerSummary,
  type StaffPhotoMetadata,
  type StaffSummary,
  type UpdateStaffRequest,
} from '@eye-clinic/shared';
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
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
import type { DbExecutor, PlatformDb } from '../../platform/db/index.js';
import { AppError } from '../../platform/http/errors.js';
import { processStaffPhoto } from './photo-processor.js';
import {
  createPostgresStaffPhotoStore,
  type StaffPhotoStore,
  type StoredStaffPhoto,
} from './photo-store.js';
import { staff, staffPhotos, type StaffRow } from './schema.js';

const managerStaff = alias(staff, 'manager_staff');

/**
 * Dedicated transaction-scoped PostgreSQL advisory lock key serializing reporting-manager
 * edge changes across transactions (global lock order: advisory_lock -> roles -> staff ->
 * branches -> users) so concurrent disjoint updates cannot commit multi-hop (e.g. 4-node)
 * reporting cycles.
 */
export const STAFF_MANAGER_GRAPH_LOCK_NS = 4_544_837;
export const STAFF_MANAGER_GRAPH_LOCK_KEY = 1001;

class RetryWithManagerGraphLockError extends Error {
  constructor() {
    super('Retry transaction with reporting manager graph advisory lock');
    this.name = 'RetryWithManagerGraphLockError';
  }
}

const SENSITIVE_FIELD_KEYS = [
  'dateOfBirth',
  'gender',
  'residentialAddress',
  'personalEmail',
  'nationalIdNumber',
] as const;

type SensitiveFieldKey = (typeof SENSITIVE_FIELD_KEYS)[number];

export type StaffRequestMeta = {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

export interface StaffService {
  listStaff(principal: AuthenticatedPrincipal, query: StaffListQuery): Promise<StaffListResponse>;
  getStaffById(principal: AuthenticatedPrincipal, staffId: string): Promise<StaffDetail>;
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
  ): Promise<StaffDetail>;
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
  getStaffPhoto(
    principal: AuthenticatedPrincipal,
    staffId: string,
  ): Promise<StoredStaffPhoto>;
  uploadStaffPhoto(
    principal: AuthenticatedPrincipal,
    staffId: string,
    rawBuffer: Buffer,
    meta?: StaffRequestMeta,
  ): Promise<StaffPhotoMetadata>;
  deleteStaffPhoto(
    principal: AuthenticatedPrincipal,
    staffId: string,
    meta?: StaffRequestMeta,
  ): Promise<DeleteStaffPhotoResponse>;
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

function toManagerSummary(
  principal: AuthenticatedPrincipal,
  row:
    | {
        id: string;
        branchId: string;
        employeeCode: string;
        firstName: string;
        lastName: string;
        jobTitle: string;
        isActive: boolean;
      }
    | null
    | undefined,
): StaffManagerSummary | null {
  if (!row || !row.id) {
    return null;
  }
  return {
    id: row.id,
    employeeCode: row.employeeCode,
    firstName: row.firstName,
    lastName: row.lastName,
    jobTitle: row.jobTitle,
    isActive: row.isActive,
    canView: hasPermission(principal, HR_PERMISSIONS.STAFF_READ, row.branchId),
  };
}

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function hasAnyNonNullSensitiveField(input: CreateStaffRequest): boolean {
  return SENSITIVE_FIELD_KEYS.some((key) => input[key] !== undefined && input[key] !== null);
}

function hasAnyProvidedSensitiveField(input: UpdateStaffRequest): boolean {
  return SENSITIVE_FIELD_KEYS.some((key) => input[key] !== undefined);
}

function listChangedSensitiveFields(before: StaffRow, after: StaffRow): SensitiveFieldKey[] {
  return SENSITIVE_FIELD_KEYS.filter((key) => before[key] !== after[key]);
}

function validateStaffDatesAndEmergencyContact(values: {
  hireDate: string | null;
  probationEndDate: string | null;
  dateOfBirth: string | null;
  emergencyContactName: string | null;
  emergencyContactRelationship: string | null;
  emergencyContactPhone: string | null;
  todayUtc: string;
}): void {
  if (values.dateOfBirth && values.dateOfBirth > values.todayUtc) {
    throw AppError.validation('Date of birth cannot be in the future');
  }
  if (
    values.hireDate &&
    values.probationEndDate &&
    values.probationEndDate < values.hireDate
  ) {
    throw AppError.validation('Probation end date cannot be earlier than hire date');
  }
  const hasAnyEmergency =
    Boolean(values.emergencyContactName) ||
    Boolean(values.emergencyContactRelationship) ||
    Boolean(values.emergencyContactPhone);
  if (hasAnyEmergency && (!values.emergencyContactName || !values.emergencyContactPhone)) {
    throw AppError.validation(
      'Emergency contact name and phone number are both required when setting an emergency contact',
    );
  }
}

function toPhotoVersion(sha256: string | null | undefined): string | null {
  if (!sha256 || sha256.length === 0) return null;
  return sha256.slice(0, 16);
}

function toStaffSummary(
  row: StaffRow,
  branchMap: Map<string, BranchLookupInfo>,
  loginMap: Map<string, PlatformUserLoginStatus>,
  manager: StaffManagerSummary | null,
  photoVersion: string | null,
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
    middleName: row.middleName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    jobTitle: row.jobTitle,
    department: row.department,
    employmentType: (row.employmentType as EmploymentType | null) ?? null,
    managerStaffId: row.managerStaffId,
    manager,
    hireDate: row.hireDate,
    probationEndDate: row.probationEndDate,
    emergencyContactName: row.emergencyContactName,
    emergencyContactRelationship: row.emergencyContactRelationship,
    emergencyContactPhone: row.emergencyContactPhone,
    photoVersion,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    loginStatus: mapLoginStatus(row.userId, loginMap),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStaffDetail(
  row: StaffRow,
  branchMap: Map<string, BranchLookupInfo>,
  loginMap: Map<string, PlatformUserLoginStatus>,
  manager: StaffManagerSummary | null,
  photoVersion: string | null,
  canReadSensitive: boolean,
): StaffDetail {
  return {
    ...toStaffSummary(row, branchMap, loginMap, manager, photoVersion),
    canReadSensitive,
    dateOfBirth: canReadSensitive ? row.dateOfBirth : null,
    gender: canReadSensitive ? ((row.gender as StaffGender | null) ?? null) : null,
    residentialAddress: canReadSensitive ? row.residentialAddress : null,
    personalEmail: canReadSensitive ? row.personalEmail : null,
    nationalIdNumber: canReadSensitive ? row.nationalIdNumber : null,
  };
}

/**
 * Audit snapshots intentionally omit raw sensitive personal fields (`nationalIdNumber`,
 * `dateOfBirth`, `gender`, `residentialAddress`, `personalEmail`) so `audit.logs.read`
 * can never bypass `hr.staff.sensitive.read`. Presence/masked indicators preserve full
 * auditability without exposing raw PII.
 */
function toStaffAuditSnapshot(row: StaffRow): Record<string, unknown> {
  return {
    branchId: row.branchId,
    employeeCode: row.employeeCode,
    firstName: row.firstName,
    middleName: row.middleName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    jobTitle: row.jobTitle,
    department: row.department,
    employmentType: row.employmentType,
    managerStaffId: row.managerStaffId,
    hireDate: row.hireDate,
    probationEndDate: row.probationEndDate,
    emergencyContactName: row.emergencyContactName,
    emergencyContactRelationship: row.emergencyContactRelationship,
    emergencyContactPhone: row.emergencyContactPhone,
    hasDateOfBirth: row.dateOfBirth !== null,
    hasGender: row.gender !== null,
    hasResidentialAddress: row.residentialAddress !== null,
    hasPersonalEmail: row.personalEmail !== null,
    hasNationalId: row.nationalIdNumber !== null,
    isActive: row.isActive,
    hasLinkedUser: row.userId !== null,
  };
}

type StaffRowWithManager = {
  staff: StaffRow;
  manager: StaffManagerSummary | null;
  photoVersion: string | null;
};

async function assertNoManagerCycle(
  executor: DbExecutor,
  staffId: string,
  nextManagerStaffId: string,
): Promise<void> {
  const result = await executor.execute<{ found: number }>(sql`
    WITH RECURSIVE manager_chain AS (
      SELECT id, manager_staff_id, 1 AS depth
      FROM staff
      WHERE id = ${nextManagerStaffId}::uuid
      UNION ALL
      SELECT s.id, s.manager_staff_id, c.depth + 1
      FROM staff s
      INNER JOIN manager_chain c ON s.id = c.manager_staff_id
      WHERE c.manager_staff_id IS NOT NULL
        AND c.depth < 64
        AND c.id <> ${staffId}::uuid
    )
    SELECT 1 AS found
    FROM manager_chain
    WHERE id = ${staffId}::uuid
       OR manager_staff_id = ${staffId}::uuid
       OR depth >= 64
    LIMIT 1
  `);

  if (result.rows.length > 0) {
    throw AppError.validation('Reporting manager cannot create a circular reporting chain');
  }
}

export type CreateStaffServiceDeps = {
  db: PlatformDb;
  auditService: AuditService;
  branchService: BranchService;
  platformUserService: PlatformUserService;
  rateLimiter: RateLimiter;
  photoStore?: StaffPhotoStore;
  now?: () => Date;
};

export function createStaffService(deps: CreateStaffServiceDeps): StaffService {
  const { db, auditService, branchService, platformUserService, rateLimiter } = deps;
  const photoStore = deps.photoStore ?? createPostgresStaffPhotoStore(db);
  const now = deps.now ?? (() => new Date());

  async function hydrateStaffListRows(rows: StaffRowWithManager[]): Promise<StaffSummary[]> {
    if (rows.length === 0) return [];
    const branchIds = rows.map((entry) => entry.staff.branchId);
    const userIds = rows
      .map((entry) => entry.staff.userId)
      .filter((userId): userId is string => userId !== null);

    const [branchMap, loginMap] = await Promise.all([
      branchService.getBranchesByIds(branchIds),
      platformUserService.getLoginStatusesByUserIds(userIds),
    ]);

    return rows.map((entry) =>
      toStaffSummary(entry.staff, branchMap, loginMap, entry.manager, entry.photoVersion),
    );
  }

  async function hydrateSingleStaffDetail(
    principal: AuthenticatedPrincipal,
    row: StaffRow,
    knownManager?: StaffManagerSummary | null,
    knownPhotoVersion?: string | null,
  ): Promise<StaffDetail> {
    let manager: StaffManagerSummary | null = knownManager ?? null;
    if (knownManager === undefined && row.managerStaffId !== null) {
      const [managerRow] = await db
        .select({
          id: staff.id,
          branchId: staff.branchId,
          employeeCode: staff.employeeCode,
          firstName: staff.firstName,
          lastName: staff.lastName,
          jobTitle: staff.jobTitle,
          isActive: staff.isActive,
        })
        .from(staff)
        .where(eq(staff.id, row.managerStaffId))
        .limit(1);
      manager = toManagerSummary(principal, managerRow);
    }

    const [branchMap, loginMap, photoSha256] = await Promise.all([
      branchService.getBranchesByIds([row.branchId]),
      platformUserService.getLoginStatusesByUserIds(row.userId ? [row.userId] : []),
      knownPhotoVersion === undefined
        ? photoStore.getPhotoSha256(row.id)
        : Promise.resolve(knownPhotoVersion),
    ]);

    const photoVersion =
      knownPhotoVersion === undefined ? toPhotoVersion(photoSha256) : knownPhotoVersion;

    const canReadSensitive = hasPermission(
      principal,
      HR_PERMISSIONS.STAFF_SENSITIVE_READ,
      row.branchId,
    );
    return toStaffDetail(row, branchMap, loginMap, manager, photoVersion, canReadSensitive);
  }

  function assertManagerSelectableByCaller(
    principal: AuthenticatedPrincipal,
    managerRow: StaffRow | undefined,
  ): StaffRow {
    if (!managerRow) {
      throw AppError.validation('Selected reporting manager was not found');
    }
    if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, managerRow.branchId)) {
      throw AppError.forbidden(
        'You do not have permission to assign a reporting manager from that branch',
      );
    }
    if (!managerRow.isActive) {
      throw AppError.conflict('Cannot assign a deactivated staff member as reporting manager');
    }
    return managerRow;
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
        // Intentionally never searches sensitive personal fields (nationalIdNumber,
        // personalEmail, residentialAddress, dateOfBirth) to prevent probing via ?search=.
        const searchCondition = or(
          ilike(staff.employeeCode, pattern),
          ilike(staff.firstName, pattern),
          ilike(staff.middleName, pattern),
          ilike(staff.lastName, pattern),
          sql`(${staff.firstName} || ' ' || ${staff.lastName}) ILIKE ${pattern}`,
          sql`(${staff.firstName} || ' ' || COALESCE(${staff.middleName}, '') || ' ' || ${staff.lastName}) ILIKE ${pattern}`,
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
              .select({
                staff,
                manager: {
                  id: managerStaff.id,
                  branchId: managerStaff.branchId,
                  employeeCode: managerStaff.employeeCode,
                  firstName: managerStaff.firstName,
                  lastName: managerStaff.lastName,
                  jobTitle: managerStaff.jobTitle,
                  isActive: managerStaff.isActive,
                },
                photoSha256: staffPhotos.sha256,
              })
              .from(staff)
              .leftJoin(managerStaff, eq(staff.managerStaffId, managerStaff.id))
              .leftJoin(staffPhotos, eq(staff.id, staffPhotos.staffId))
              .where(whereClause)
              .orderBy(asc(staff.lastName), asc(staff.firstName), asc(staff.id))
              .limit(query.pageSize)
              .offset(getPaginationOffset(query.page, query.pageSize));

      const items = await hydrateStaffListRows(
        rows.map((entry) => ({
          staff: entry.staff,
          manager: toManagerSummary(principal, entry.manager),
          photoVersion: toPhotoVersion(entry.photoSha256),
        })),
      );

      return {
        items,
        pagination: buildPaginationMeta(query.page, query.pageSize, total),
      };
    },

    async getStaffById(principal, staffId) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, 'any')) {
        throw AppError.forbidden();
      }

      const [row] = await db
        .select({
          staff,
          manager: {
            id: managerStaff.id,
            branchId: managerStaff.branchId,
            employeeCode: managerStaff.employeeCode,
            firstName: managerStaff.firstName,
            lastName: managerStaff.lastName,
            jobTitle: managerStaff.jobTitle,
            isActive: managerStaff.isActive,
          },
          photoSha256: staffPhotos.sha256,
        })
        .from(staff)
        .leftJoin(managerStaff, eq(staff.managerStaffId, managerStaff.id))
        .leftJoin(staffPhotos, eq(staff.id, staffPhotos.staffId))
        .where(eq(staff.id, staffId))
        .limit(1);
      if (!row) {
        throw AppError.notFound('Staff member not found');
      }

      // Derive branch authorization strictly from the database record's home branch.
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, row.staff.branchId)) {
        throw AppError.forbidden();
      }

      return hydrateSingleStaffDetail(
        principal,
        row.staff,
        toManagerSummary(principal, row.manager),
        toPhotoVersion(row.photoSha256),
      );
    },

    async createStaff(principal, input, meta) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, input.branchId)) {
        throw AppError.forbidden();
      }

      const wantsLogin = input.createLogin === true;
      if (wantsLogin && !hasPermission(principal, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, input.branchId)) {
        throw AppError.forbidden('Creating a staff login requires auth.users.write permission');
      }

      if (
        hasAnyNonNullSensitiveField(input) &&
        !hasPermission(principal, HR_PERMISSIONS.STAFF_SENSITIVE_READ, input.branchId)
      ) {
        throw AppError.forbidden(
          'Setting sensitive staff details requires hr.staff.sensitive.read permission',
        );
      }

      const normalizedEmployeeCode = input.employeeCode.trim().toUpperCase();
      const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
      const normalizedPersonalEmail = input.personalEmail
        ? input.personalEmail.trim().toLowerCase()
        : null;
      if (wantsLogin && !normalizedEmail) {
        throw AppError.validation('Work email is required when creating a login');
      }

      const currentTime = now();
      validateStaffDatesAndEmergencyContact({
        hireDate: input.hireDate ?? null,
        probationEndDate: input.probationEndDate ?? null,
        dateOfBirth: input.dateOfBirth ?? null,
        emergencyContactName: input.emergencyContactName ?? null,
        emergencyContactRelationship: input.emergencyContactRelationship ?? null,
        emergencyContactPhone: input.emergencyContactPhone ?? null,
        todayUtc: formatUtcDate(currentTime),
      });

      try {
        const { created, branch, invited, managerSummary } = await db.transaction(async (tx) => {
          // Global lock order: roles -> staff -> branches -> users.
          // Lock the chosen reporting manager (FOR SHARE) before locking the branch so
          // concurrent manager deactivation cannot race with staff creation.
          let selectedManager: StaffManagerSummary | null = null;
          if (input.managerStaffId) {
            const [managerRow] = await tx
              .select()
              .from(staff)
              .where(eq(staff.id, input.managerStaffId))
              .for('share');
            const verifiedManager = assertManagerSelectableByCaller(principal, managerRow);
            selectedManager = toManagerSummary(principal, verifiedManager);
          }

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
              middleName: input.middleName ?? null,
              lastName: input.lastName.trim(),
              email: normalizedEmail,
              phone: input.phone ?? null,
              jobTitle: input.jobTitle.trim(),
              department: input.department ?? null,
              employmentType: input.employmentType ?? null,
              managerStaffId: input.managerStaffId ?? null,
              hireDate: input.hireDate ?? null,
              probationEndDate: input.probationEndDate ?? null,
              emergencyContactName: input.emergencyContactName ?? null,
              emergencyContactRelationship: input.emergencyContactRelationship ?? null,
              emergencyContactPhone: input.emergencyContactPhone ?? null,
              dateOfBirth: input.dateOfBirth ?? null,
              gender: input.gender ?? null,
              residentialAddress: input.residentialAddress ?? null,
              personalEmail: normalizedPersonalEmail,
              nationalIdNumber: input.nationalIdNumber ?? null,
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

          return {
            created: finalStaff,
            branch: activeBranch,
            invited: invitedResult,
            managerSummary: selectedManager,
          };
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
        const canReadSensitive = hasPermission(
          principal,
          HR_PERMISSIONS.STAFF_SENSITIVE_READ,
          created.branchId,
        );
        const detail = toStaffDetail(
          created,
          branchMap,
          loginMap,
          managerSummary,
          null,
          canReadSensitive,
        );
        return invited ? { ...detail, inviteEmailSent, warning } : detail;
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

      if (input.managerStaffId === staffId) {
        throw AppError.validation('A staff member cannot be their own reporting manager');
      }

      const nextEmployeeCode =
        input.employeeCode !== undefined ? input.employeeCode.trim().toUpperCase() : undefined;
      const nextEmail =
        input.email !== undefined
          ? input.email
            ? input.email.trim().toLowerCase()
            : null
          : undefined;
      const nextPersonalEmail =
        input.personalEmail !== undefined
          ? input.personalEmail
            ? input.personalEmail.trim().toLowerCase()
            : null
          : undefined;
      const wantsSensitiveWrite = hasAnyProvidedSensitiveField(input);
      const currentTime = now();
      const todayUtc = formatUtcDate(currentTime);

      try {
        const requestedManagerId =
          typeof input.managerStaffId === 'string' ? input.managerStaffId : null;

        // Lock-free preflight so we acquire the reporting-manager graph advisory lock
        // ONLY when `managerStaffId` is changing to a non-null UUID — while still always
        // acquiring it BEFORE any `staff` row lock (advisory_lock -> roles -> staff ->
        // branches -> users). If another transaction mutates `manager_staff_id` between
        // preflight and `FOR UPDATE`, we roll back and retry once with the advisory lock.
        let needManagerGraphLock = false;
        if (requestedManagerId !== null && requestedManagerId !== staffId) {
          const [preflight] = await db
            .select({ managerStaffId: staff.managerStaffId })
            .from(staff)
            .where(eq(staff.id, staffId))
            .limit(1);
          if (preflight && preflight.managerStaffId !== requestedManagerId) {
            needManagerGraphLock = true;
          }
        }

        const runUpdateTx = async (acquireManagerGraphLock: boolean) =>
          db.transaction(async (tx) => {
            if (acquireManagerGraphLock) {
              await tx.execute(
                sql`SELECT pg_advisory_xact_lock(${STAFF_MANAGER_GRAPH_LOCK_NS}::int4, ${STAFF_MANAGER_GRAPH_LOCK_KEY}::int4)`,
              );
            }

            // Lock involved staff rows in deterministic ascending UUID order to eliminate
            // deadlocks, while only locking the target manager when changing to it.
            let existing: StaffRow | undefined;
            let lockedManagerRow: StaffRow | undefined;

            if (acquireManagerGraphLock && requestedManagerId !== null && requestedManagerId !== staffId) {
              if (staffId < requestedManagerId) {
                [existing] = await tx
                  .select()
                  .from(staff)
                  .where(eq(staff.id, staffId))
                  .for('update');
                [lockedManagerRow] = await tx
                  .select()
                  .from(staff)
                  .where(eq(staff.id, requestedManagerId))
                  .for('share');
              } else {
                [lockedManagerRow] = await tx
                  .select()
                  .from(staff)
                  .where(eq(staff.id, requestedManagerId))
                  .for('share');
                [existing] = await tx
                  .select()
                  .from(staff)
                  .where(eq(staff.id, staffId))
                  .for('update');
              }
            } else {
              [existing] = await tx
                .select()
                .from(staff)
                .where(eq(staff.id, staffId))
                .for('update');
            }

            if (!existing) {
              throw AppError.notFound('Staff member not found');
            }

            // If another concurrent transaction changed `manager_staff_id` away from
            // `requestedManagerId` after our lock-free preflight, roll back and retry
            // with the advisory lock acquired BEFORE any staff row locks.
            const isChangingToNonNullManager =
              requestedManagerId !== null && requestedManagerId !== existing.managerStaffId;
            if (isChangingToNonNullManager && !acquireManagerGraphLock) {
              throw new RetryWithManagerGraphLockError();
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
            }

            if (wantsSensitiveWrite) {
              const canEditSensitive =
                hasPermission(principal, HR_PERMISSIONS.STAFF_SENSITIVE_READ, existing.branchId) &&
                (!isBranchTransfer ||
                  hasPermission(principal, HR_PERMISSIONS.STAFF_SENSITIVE_READ, nextBranchId));
              if (!canEditSensitive) {
                throw AppError.forbidden(
                  'Modifying sensitive staff details requires hr.staff.sensitive.read permission',
                );
              }
            }

            const mergedHireDate = input.hireDate !== undefined ? input.hireDate : existing.hireDate;
            const mergedProbationEndDate =
              input.probationEndDate !== undefined
                ? input.probationEndDate
                : existing.probationEndDate;
            const mergedDateOfBirth =
              input.dateOfBirth !== undefined ? input.dateOfBirth : existing.dateOfBirth;
            const mergedEmergencyName =
              input.emergencyContactName !== undefined
                ? input.emergencyContactName
                : existing.emergencyContactName;
            const mergedEmergencyRelationship =
              input.emergencyContactRelationship !== undefined
                ? input.emergencyContactRelationship
                : existing.emergencyContactRelationship;
            const mergedEmergencyPhone =
              input.emergencyContactPhone !== undefined
                ? input.emergencyContactPhone
                : existing.emergencyContactPhone;

            validateStaffDatesAndEmergencyContact({
              hireDate: mergedHireDate,
              probationEndDate: mergedProbationEndDate,
              dateOfBirth: mergedDateOfBirth,
              emergencyContactName: mergedEmergencyName,
              emergencyContactRelationship: mergedEmergencyRelationship,
              emergencyContactPhone: mergedEmergencyPhone,
              todayUtc,
            });

            let nextManagerStaffId = existing.managerStaffId;
            let selectedManagerSummary: StaffManagerSummary | null | undefined = undefined;

            // Only validate selectability and cycles when `managerStaffId` actually changes
            // so editing unrelated fields on staff whose existing manager is deactivated or
            // in another branch continues to succeed.
            if (input.managerStaffId !== undefined && input.managerStaffId !== existing.managerStaffId) {
              if (input.managerStaffId === null) {
                nextManagerStaffId = null;
                selectedManagerSummary = null;
              } else {
                const verifiedManager = assertManagerSelectableByCaller(principal, lockedManagerRow);
                await assertNoManagerCycle(tx, staffId, input.managerStaffId);
                nextManagerStaffId = verifiedManager.id;
                selectedManagerSummary = toManagerSummary(principal, verifiedManager);
              }
            }

            if (isBranchTransfer) {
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
                middleName:
                  input.middleName !== undefined ? input.middleName : existing.middleName,
                lastName: input.lastName !== undefined ? input.lastName.trim() : existing.lastName,
                email: nextEmail !== undefined ? nextEmail : existing.email,
                phone: input.phone !== undefined ? input.phone : existing.phone,
                jobTitle: input.jobTitle !== undefined ? input.jobTitle.trim() : existing.jobTitle,
                department:
                  input.department !== undefined ? input.department : existing.department,
                employmentType:
                  input.employmentType !== undefined
                    ? input.employmentType
                    : existing.employmentType,
                managerStaffId: nextManagerStaffId,
                hireDate: mergedHireDate,
                probationEndDate: mergedProbationEndDate,
                emergencyContactName: mergedEmergencyName,
                emergencyContactRelationship: mergedEmergencyRelationship,
                emergencyContactPhone: mergedEmergencyPhone,
                dateOfBirth: mergedDateOfBirth,
                gender: input.gender !== undefined ? input.gender : existing.gender,
                residentialAddress:
                  input.residentialAddress !== undefined
                    ? input.residentialAddress
                    : existing.residentialAddress,
                personalEmail:
                  nextPersonalEmail !== undefined ? nextPersonalEmail : existing.personalEmail,
                nationalIdNumber:
                  input.nationalIdNumber !== undefined
                    ? input.nationalIdNumber
                    : existing.nationalIdNumber,
                updatedAt: currentTime,
              })
              .where(eq(staff.id, staffId))
              .returning();

            if (!saved) {
              throw new Error('Failed to update staff record');
            }

            const sensitiveFieldsChanged = listChangedSensitiveFields(existing, saved);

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
                  ...(sensitiveFieldsChanged.length > 0 ? { sensitiveFieldsChanged } : {}),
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

            return { updated: saved, managerSummary: selectedManagerSummary };
          });

        let result: { updated: StaffRow; managerSummary: StaffManagerSummary | null | undefined };
        try {
          result = await runUpdateTx(needManagerGraphLock);
        } catch (err) {
          if (err instanceof RetryWithManagerGraphLockError) {
            result = await runUpdateTx(true);
          } else {
            throw err;
          }
        }

        return hydrateSingleStaffDetail(principal, result.updated, result.managerSummary);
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

        const summary = await hydrateSingleStaffDetail(principal, updated);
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

      const summary = await hydrateSingleStaffDetail(principal, updated);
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

      const summary = await hydrateSingleStaffDetail(principal, result.saved);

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

      const summary = await hydrateSingleStaffDetail(principal, result.saved);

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

        const summary = await hydrateSingleStaffDetail(principal, updated);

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

    async getStaffPhoto(principal, staffId) {
      const [row] = await db
        .select({
          id: staff.id,
          branchId: staff.branchId,
          userId: staff.userId,
        })
        .from(staff)
        .where(eq(staff.id, staffId))
        .limit(1);

      if (!row) {
        // Deny callers without any staff read permission before disclosing existence.
        if (!hasPermission(principal, HR_PERMISSIONS.STAFF_READ, 'any')) {
          throw AppError.forbidden();
        }
        throw AppError.notFound('Staff member not found');
      }

      const isOwnRecord = row.userId !== null && row.userId === principal.userId;
      const canReadBranch = hasPermission(principal, HR_PERMISSIONS.STAFF_READ, row.branchId);
      if (!isOwnRecord && !canReadBranch) {
        throw AppError.forbidden();
      }

      const photo = await photoStore.getPhoto(row.id);
      if (!photo) {
        throw AppError.notFound('Staff profile photo not found');
      }
      return photo;
    },

    async uploadStaffPhoto(principal, staffId, rawBuffer, meta) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, 'any')) {
        throw AppError.forbidden();
      }

      // Preflight authorization and active check BEFORE consuming upload quota or CPU on sharp.
      const [preflight] = await db
        .select({
          id: staff.id,
          branchId: staff.branchId,
          isActive: staff.isActive,
        })
        .from(staff)
        .where(eq(staff.id, staffId))
        .limit(1);

      if (!preflight) {
        throw AppError.notFound('Staff member not found');
      }
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, preflight.branchId)) {
        throw AppError.forbidden();
      }
      if (!preflight.isActive) {
        throw AppError.conflict('Cannot upload a profile photo for a deactivated staff member');
      }

      const currentTime = now();
      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.staffPhotoUpload,
        { ip: meta?.ipAddress ?? 'unknown', accountKey: principal.userId },
        currentTime,
      );

      // Validate magic bytes, decode, strip EXIF/GPS, crop/resize 512x512, re-encode WebP.
      const processed = await processStaffPhoto(rawBuffer);

      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({
            id: staff.id,
            branchId: staff.branchId,
            isActive: staff.isActive,
          })
          .from(staff)
          .where(eq(staff.id, staffId))
          .for('update');

        if (!locked) {
          throw AppError.notFound('Staff member not found');
        }
        if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, locked.branchId)) {
          throw AppError.forbidden();
        }
        if (!locked.isActive) {
          throw AppError.conflict('Cannot upload a profile photo for a deactivated staff member');
        }

        const { previousSha256 } = await photoStore.upsertPhoto(
          {
            staffId: locked.id,
            contentType: processed.contentType,
            byteSize: processed.byteSize,
            sha256: processed.sha256,
            data: processed.data,
            now: currentTime,
          },
          tx,
        );

        await tx
          .update(staff)
          .set({ updatedAt: currentTime })
          .where(eq(staff.id, locked.id));

        await auditService.record(
          {
            actorUserId: principal.userId,
            branchId: locked.branchId,
            action: 'hr.staff.photo_updated',
            targetType: 'staff',
            targetId: locked.id,
            outcome: 'success',
            metadata: {
              contentType: processed.contentType,
              byteSize: processed.byteSize,
              sha256: processed.sha256,
              previousSha256,
              replaced: previousSha256 !== null,
            },
            ipAddress: meta?.ipAddress ?? null,
            userAgent: meta?.userAgent ?? null,
            requestId: meta?.requestId ?? null,
          },
          tx,
        );

        return {
          staffId: locked.id,
          photoVersion: processed.photoVersion,
          contentType: processed.contentType,
          byteSize: processed.byteSize,
          updatedAt: currentTime.toISOString(),
        };
      });
    },

    async deleteStaffPhoto(principal, staffId, meta) {
      if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, 'any')) {
        throw AppError.forbidden();
      }

      const currentTime = now();

      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({
            id: staff.id,
            branchId: staff.branchId,
            isActive: staff.isActive,
          })
          .from(staff)
          .where(eq(staff.id, staffId))
          .for('update');

        if (!locked) {
          throw AppError.notFound('Staff member not found');
        }
        if (!hasPermission(principal, HR_PERMISSIONS.STAFF_WRITE, locked.branchId)) {
          throw AppError.forbidden();
        }
        if (!locked.isActive) {
          throw AppError.conflict('Cannot remove a profile photo for a deactivated staff member');
        }

        const { previousSha256 } = await photoStore.deletePhoto(locked.id, tx);
        if (previousSha256 === null) {
          throw AppError.notFound('Staff profile photo not found');
        }

        await tx
          .update(staff)
          .set({ updatedAt: currentTime })
          .where(eq(staff.id, locked.id));

        await auditService.record(
          {
            actorUserId: principal.userId,
            branchId: locked.branchId,
            action: 'hr.staff.photo_removed',
            targetType: 'staff',
            targetId: locked.id,
            outcome: 'success',
            metadata: {
              previousSha256,
            },
            ipAddress: meta?.ipAddress ?? null,
            userAgent: meta?.userAgent ?? null,
            requestId: meta?.requestId ?? null,
          },
          tx,
        );

        return {
          staffId: locked.id,
          photoVersion: null,
          deleted: true,
        };
      });
    },
  };
}
