import {
  ADMIN_ROLE_SLUG,
  PLATFORM_PERMISSIONS,
  type AssignUserRoleRequest,
  type AuthMeResponse,
  type RoleSummary,
  type StaffSummary,
  type UserRoleAssignmentSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  assignUserRole,
  fetchRoles,
  fetchUserRoles,
  revokeUserRole,
} from '../../api/roles.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { FloatingSelectField } from '../../components/FloatingField.js';
import { Spinner } from '../../components/Spinner.js';
import { useToast } from '../../components/ToastProvider.js';
import { hasAnyPermission, hasPermissionForBranch, isGlobalAdminUser } from '../auth/access.js';
import { ConfirmDialog } from '../auth/components/ConfirmDialog.js';
import { formatAuthError } from '../auth/errors.js';
import type { StaffBranchOption } from '../hr/StaffFormDialog.js';

const ALL_BRANCHES_OPTION = '__ALL_BRANCHES__';

export type StaffRolesCardProps = {
  me: AuthMeResponse;
  staff: StaffSummary;
  branches: readonly StaffBranchOption[];
  /** Optional initial assignments (used by render tests). */
  initialAssignments?: readonly UserRoleAssignmentSummary[];
  /** Optional initial available roles (used by render tests). */
  initialRoles?: readonly RoleSummary[];
  /** Optional initial load error (used by render tests). */
  initialError?: string | null;
  /** Optional initial pending confirmation for an invited user (used by render tests). */
  initialPendingInvitedAssign?: {
    roleId: string;
    roleName: string;
    roleSlug?: string;
    hasRolesManage?: boolean;
    branchId: string | null;
    scopeLabel: string;
    expectedLoginEmail?: string | null;
  } | null;
  /** Optional initial pending role assignment confirmation (used by render tests). */
  initialPendingAssign?: PendingRoleAssign | null;
};

export type PendingRoleAssign = {
  roleId: string;
  roleName: string;
  roleSlug: string;
  hasRolesManage?: boolean;
  branchId: string | null;
  scopeLabel: string;
  /** Confirmed login email sent to the server when assigning to a user who has not set a password yet. */
  expectedLoginEmail?: string | null;
};

export function resolveConfirmedLoginEmail(
  staff: Pick<StaffSummary, 'email' | 'loginStatus'>,
): string | null {
  if (!needsInvitedRoleConfirmation(staff)) {
    return null;
  }
  const candidate = staff.loginStatus.loginEmail ?? staff.email ?? null;
  const trimmed = candidate?.trim().toLowerCase() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

export function buildAssignRolePayload(
  pending: Pick<PendingRoleAssign, 'roleId' | 'branchId' | 'expectedLoginEmail'>,
): AssignUserRoleRequest {
  const email = pending.expectedLoginEmail?.trim().toLowerCase();
  return email
    ? {
        roleId: pending.roleId,
        branchId: pending.branchId,
        expectedLoginEmail: email,
      }
    : {
        roleId: pending.roleId,
        branchId: pending.branchId,
      };
}

export function needsInvitedRoleConfirmation(staff: Pick<StaffSummary, 'loginStatus'>): boolean {
  return staff.loginStatus.state === 'invited';
}

export function needsAdminRoleConfirmation(
  role: Pick<RoleSummary, 'slug'> | null | undefined,
): boolean {
  return role?.slug === ADMIN_ROLE_SLUG;
}

export function needsElevatedRoleConfirmation(
  role: Pick<RoleSummary, 'slug' | 'permissions'> | null | undefined,
  branchId: string | null,
): boolean {
  if (!role) return false;
  return (
    role.slug === ADMIN_ROLE_SLUG ||
    branchId === null ||
    role.permissions.includes(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE)
  );
}

export function needsRoleAssignConfirmation(
  staff: Pick<StaffSummary, 'loginStatus'>,
  role: Pick<RoleSummary, 'slug' | 'permissions'> | null | undefined,
  branchId: string | null = null,
): boolean {
  return needsInvitedRoleConfirmation(staff) || needsElevatedRoleConfirmation(role, branchId);
}

export function buildInvitedRoleConfirmation(
  staff: Pick<StaffSummary, 'firstName' | 'lastName' | 'email' | 'loginStatus'>,
  roleName: string,
  scopeLabel: string,
): { title: string; description: string; loginEmail: string } {
  const loginEmail = staff.loginStatus.loginEmail ?? staff.email ?? 'the invited email address';
  return {
    title: `Assign "${roleName}" before password setup?`,
    description: `${staff.firstName} ${staff.lastName} has not set a password yet. Confirm that the login email ${loginEmail} belongs to the right person before assigning "${roleName}" (${scopeLabel}).`,
    loginEmail,
  };
}

export function buildRoleAssignConfirmation(
  staff: Pick<StaffSummary, 'firstName' | 'lastName' | 'email' | 'loginStatus'>,
  pending: Pick<
    PendingRoleAssign,
    'roleName' | 'roleSlug' | 'hasRolesManage' | 'branchId' | 'scopeLabel' | 'expectedLoginEmail'
  >,
): { title: string; description: string; confirmLabel: string; danger: boolean } {
  const isInvited = needsInvitedRoleConfirmation(staff);
  const isAdmin = pending.roleSlug === ADMIN_ROLE_SLUG;
  const hasRolesManage = Boolean(pending.hasRolesManage);
  const isAllBranches = pending.branchId === null;
  const loginEmail =
    pending.expectedLoginEmail ??
    staff.loginStatus.loginEmail ??
    staff.email ??
    'the invited email address';

  if (isAdmin && isInvited) {
    return {
      title: `Grant Administrator to ${staff.firstName} ${staff.lastName} before password setup?`,
      description: `${staff.firstName} ${staff.lastName} has not set a password yet (login email: ${loginEmail}). Granting "${pending.roleName}" (${pending.scopeLabel}) gives full administrative access across branches, roles, and staff logins. Confirm that ${loginEmail} belongs to the right person before granting Administrator.`,
      confirmLabel: 'Confirm & grant Administrator',
      danger: true,
    };
  }

  if (isAdmin) {
    return {
      title: `Grant Administrator to ${staff.firstName} ${staff.lastName}?`,
      description: `Assigning "${pending.roleName}" (${pending.scopeLabel}) gives ${staff.firstName} ${staff.lastName} full administrative access, including managing branches, roles, staff accounts, and security settings. This change takes effect immediately and is audited.`,
      confirmLabel: 'Grant Administrator',
      danger: true,
    };
  }

  if (hasRolesManage || isAllBranches) {
    const titleSuffix = isInvited ? ' before password setup' : '';
    const title =
      hasRolesManage && isAllBranches
        ? `Grant "${pending.roleName}" across all branches with role-management access${titleSuffix}?`
        : hasRolesManage
          ? `Grant "${pending.roleName}" with role-management access${titleSuffix}?`
          : `Grant "${pending.roleName}" across all branches${titleSuffix}?`;

    const reason =
      hasRolesManage && isAllBranches
        ? `Assigning "${pending.roleName}" (${pending.scopeLabel}) grants role-management access (auth.roles.manage) across all clinic branches.`
        : hasRolesManage
          ? `Assigning "${pending.roleName}" (${pending.scopeLabel}) includes role-management access (auth.roles.manage), allowing ${staff.firstName} ${staff.lastName} to assign and revoke roles in this scope.`
          : `Assigning "${pending.roleName}" (${pending.scopeLabel}) grants access across all clinic branches rather than a single branch.`;

    const description = isInvited
      ? `${staff.firstName} ${staff.lastName} has not set a password yet (login email: ${loginEmail}). ${reason} Confirm that ${loginEmail} belongs to the right person before assigning this role.`
      : `${reason} This change takes effect immediately and is audited.`;

    return {
      title,
      description,
      confirmLabel: 'Confirm & assign role',
      danger: true,
    };
  }

  const invitedCopy = buildInvitedRoleConfirmation(staff, pending.roleName, pending.scopeLabel);
  return {
    title: invitedCopy.title,
    description: invitedCopy.description,
    confirmLabel: 'Confirm & assign role',
    danger: false,
  };
}

function canCallerModifyRoleInScope(
  me: AuthMeResponse,
  callerIsAdmin: boolean,
  role: Pick<RoleSummary, 'slug' | 'permissions'>,
  branchId: string | null,
): boolean {
  if (callerIsAdmin) {
    return true;
  }
  if (branchId === null) {
    return false;
  }
  if (role.slug === ADMIN_ROLE_SLUG) {
    return false;
  }
  if (role.permissions.includes(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE)) {
    return false;
  }
  if (!hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, branchId)) {
    return false;
  }
  return role.permissions.every((permission) => hasPermissionForBranch(me, permission, branchId));
}

function formatAssignmentScope(assignment: UserRoleAssignmentSummary): string {
  if (assignment.branchId === null) {
    return 'All branches';
  }
  if (assignment.branchName) {
    return assignment.branchCode
      ? `${assignment.branchName} (${assignment.branchCode})`
      : assignment.branchName;
  }
  return 'Assigned branch';
}

export function StaffRolesCard({
  me,
  staff,
  branches,
  initialAssignments,
  initialRoles,
  initialError = null,
  initialPendingInvitedAssign = null,
  initialPendingAssign = null,
}: StaffRolesCardProps) {
  const userId = staff.userId;
  const callerIsAdmin = isGlobalAdminUser(me);
  const canReadUserRoles =
    callerIsAdmin || hasAnyPermission(me, PLATFORM_PERMISSIONS.AUTH_USERS_READ);
  const isSelf = userId !== null && userId === me.user.id;
  const canManageForHomeBranch =
    !isSelf &&
    staff.isActive &&
    staff.loginStatus.state !== 'disabled' &&
    (callerIsAdmin ||
      hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, staff.branchId));

  const toast = useToast();
  const roleSelectId = useId();
  const branchSelectId = useId();

  const [assignments, setAssignments] = useState<UserRoleAssignmentSummary[]>(() =>
    initialAssignments ? [...initialAssignments] : [],
  );
  const [hasLoadedAssignments, setHasLoadedAssignments] = useState(
    initialAssignments !== undefined,
  );
  const [availableRoles, setAvailableRoles] = useState<RoleSummary[]>(() =>
    initialRoles ? [...initialRoles] : [],
  );
  const [loading, setLoading] = useState(
    userId !== null &&
      canReadUserRoles &&
      initialAssignments === undefined &&
      initialError === null,
  );
  const [error, setError] = useState<string | null>(initialError);

  const manageableBranches = useMemo(() => {
    const activeBranches = branches.filter((branch) => branch.isActive);
    const hasHomeInList = activeBranches.some((branch) => branch.id === staff.branchId);
    const list =
      !hasHomeInList && staff.isActive
        ? [
            ...activeBranches,
            { id: staff.branchId, code: staff.branchCode, name: staff.branchName, isActive: true },
          ]
        : activeBranches;

    if (callerIsAdmin) {
      return list;
    }
    return list.filter((branch) =>
      hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, branch.id),
    );
  }, [branches, callerIsAdmin, me, staff.branchCode, staff.branchId, staff.branchName, staff.isActive]);

  const [selectedBranchValue, setSelectedBranchValue] = useState<string>(() => {
    if (manageableBranches.some((b) => b.id === staff.branchId)) {
      return staff.branchId;
    }
    if (manageableBranches[0]) {
      return manageableBranches[0].id;
    }
    return callerIsAdmin ? ALL_BRANCHES_OPTION : '';
  });

  const targetBranchId =
    selectedBranchValue === ALL_BRANCHES_OPTION ? null : selectedBranchValue || null;

  const eligibleRoles = useMemo(
    () =>
      availableRoles.filter((role) =>
        canCallerModifyRoleInScope(me, callerIsAdmin, role, targetBranchId),
      ),
    [availableRoles, callerIsAdmin, me, targetBranchId],
  );

  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [pendingAssign, setPendingAssign] = useState<PendingRoleAssign | null>(() => {
    if (initialPendingAssign) return initialPendingAssign;
    if (initialPendingInvitedAssign) {
      return {
        roleId: initialPendingInvitedAssign.roleId,
        roleName: initialPendingInvitedAssign.roleName,
        roleSlug: initialPendingInvitedAssign.roleSlug ?? '',
        hasRolesManage: initialPendingInvitedAssign.hasRolesManage ?? false,
        branchId: initialPendingInvitedAssign.branchId,
        scopeLabel: initialPendingInvitedAssign.scopeLabel,
        expectedLoginEmail:
          initialPendingInvitedAssign.expectedLoginEmail ?? resolveConfirmedLoginEmail(staff),
      };
    }
    return null;
  });

  const [revokingAssignment, setRevokingAssignment] =
    useState<UserRoleAssignmentSummary | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);

  const selectedRole = useMemo(
    () => eligibleRoles.find((role) => role.id === selectedRoleId) ?? null,
    [eligibleRoles, selectedRoleId],
  );

  // Never auto-select a role on load or scope change; only clear an invalid selection.
  useEffect(() => {
    if (selectedRoleId && !eligibleRoles.some((role) => role.id === selectedRoleId)) {
      setSelectedRoleId('');
    }
  }, [eligibleRoles, selectedRoleId]);

  const loadAssignments = useCallback(
    async (signal?: AbortSignal) => {
      if (!userId || !canReadUserRoles) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchUserRoles(userId, { signal });
        if (signal?.aborted) return;
        setAssignments(res.assignments);
        setHasLoadedAssignments(true);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(formatAuthError(err, 'Could not load role assignments.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [userId, canReadUserRoles],
  );

  useEffect(() => {
    if (!userId || !canReadUserRoles || initialAssignments !== undefined) return;
    const controller = new AbortController();
    void loadAssignments(controller.signal);
    return () => controller.abort();
  }, [userId, canReadUserRoles, initialAssignments, loadAssignments]);

  useEffect(() => {
    if (
      !userId ||
      !canManageForHomeBranch ||
      initialRoles !== undefined ||
      !hasAnyPermission(me, PLATFORM_PERMISSIONS.AUTH_ROLES_READ)
    ) {
      return;
    }
    const controller = new AbortController();
    fetchRoles({ page: 1, pageSize: 100 }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setAvailableRoles(res.items);
        }
      })
      .catch(() => {
        // Error surfaces cleanly if assignment cannot proceed.
      });
    return () => controller.abort();
  }, [userId, canManageForHomeBranch, initialRoles, me]);

  if (!userId || (!canReadUserRoles && !canManageForHomeBranch)) {
    return null;
  }

  async function executeAssign(
    roleId: string,
    branchId: string | null,
    expectedLoginEmail?: string | null,
  ) {
    if (!userId) return;
    setError(null);
    setAssignBusy(true);
    try {
      const result = await assignUserRole(
        userId,
        buildAssignRolePayload({ roleId, branchId, expectedLoginEmail }),
      );
      const scopeLabel = formatAssignmentScope(result.assignment);
      const sessionNote =
        result.terminatedSessions > 0
          ? ` Ended ${result.terminatedSessions} active session${result.terminatedSessions === 1 ? '' : 's'} that had not verified MFA.`
          : '';
      setPendingAssign(null);
      setSelectedRoleId('');
      toast.success(
        `Assigned "${result.assignment.roleName}" (${scopeLabel}).${sessionNote}`,
        result.terminatedSessions > 0 ? 6500 : undefined,
      );
      await loadAssignments();
    } catch (err: unknown) {
      setPendingAssign(null);
      setError(formatAuthError(err, 'Could not assign role.'));
    } finally {
      setAssignBusy(false);
    }
  }

  async function handleAssignSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!userId || !selectedRoleId) return;
    if (!callerIsAdmin && !targetBranchId) {
      setError('Select an active branch within your role management scope.');
      return;
    }

    const role = eligibleRoles.find((item) => item.id === selectedRoleId);
    if (needsRoleAssignConfirmation(staff, role, targetBranchId)) {
      const matchedBranch = targetBranchId
        ? manageableBranches.find((b) => b.id === targetBranchId)
        : null;
      const scopeLabel =
        targetBranchId === null
          ? 'All branches'
          : matchedBranch
            ? `${matchedBranch.name} (${matchedBranch.code})`
            : 'Selected branch';
      setPendingAssign({
        roleId: selectedRoleId,
        roleName: role?.name ?? 'selected role',
        roleSlug: role?.slug ?? '',
        hasRolesManage: Boolean(
          role?.permissions.includes(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE),
        ),
        branchId: targetBranchId,
        scopeLabel,
        expectedLoginEmail: resolveConfirmedLoginEmail(staff),
      });
      return;
    }

    await executeAssign(selectedRoleId, targetBranchId);
  }

  async function handleConfirmRevoke() {
    if (!userId || !revokingAssignment) return;
    setRevokeBusy(true);
    setError(null);
    try {
      await revokeUserRole(userId, revokingAssignment.id);
      const label = `${revokingAssignment.roleName} (${formatAssignmentScope(revokingAssignment)})`;
      setRevokingAssignment(null);
      toast.success(`Revoked "${label}".`);
      await loadAssignments();
    } catch (err: unknown) {
      setRevokingAssignment(null);
      setError(formatAuthError(err, 'Could not revoke role assignment.'));
    } finally {
      setRevokeBusy(false);
    }
  }

  return (
    <section className="security-card" aria-labelledby="staff-roles-heading">
      <div className="security-card-header">
        <div className="security-card-title-group">
          <h2 id="staff-roles-heading">Role assignments</h2>
          <p className="security-card-sub">
            {callerIsAdmin
              ? 'All roles and branch scopes currently assigned to this login account.'
              : 'Showing role assignments within your authorized branches.'}
          </p>
        </div>
        <span className="status-badge" data-state={assignments.length > 0 ? 'info' : 'neutral'}>
          {assignments.length} assigned
        </span>
      </div>

      {error ? (
        <AlertBanner kind="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      ) : null}

      {loading ? (
        <div
          className="skel-list"
          role="status"
          aria-live="polite"
          aria-label="Loading role assignments"
        >
          <div className="t-skel-skeleton is-pulsing skel-card-row">
            <span className="t-skel-bar" style={{ width: '44%' }} />
            <span className="t-skel-bar" style={{ width: '32%', height: '0.75rem' }} />
          </div>
        </div>
      ) : error && (!hasLoadedAssignments || assignments.length === 0) ? (
        <div className="empty-state" style={{ padding: '1.25rem' }}>
          <p className="empty-state-title">Could not load role assignments.</p>
          <p className="empty-state-desc">
            Review the error above and try loading role assignments again.
          </p>
          <button
            type="button"
            className="btn btn--secondary btn--sm t-press t-focus-ring"
            onClick={() => void loadAssignments()}
            disabled={loading}
          >
            Retry
          </button>
        </div>
      ) : assignments.length === 0 ? (
        <div className="status-inset">
          No roles assigned{callerIsAdmin ? ' to this account yet.' : ' in your authorized branches.'}
        </div>
      ) : (
        <ul className="role-assignments-list" aria-label="Current role assignments">
          {assignments.map((assignment) => {
            const canRevoke =
              !isSelf &&
              canCallerModifyRoleInScope(
                me,
                callerIsAdmin,
                { slug: assignment.roleSlug, permissions: assignment.permissions },
                assignment.branchId,
              );
            return (
              <li key={assignment.id} className="role-assignment-row">
                <div className="role-assignment-info">
                  <div className="role-name-head">
                    <strong>{assignment.roleName}</strong>
                    <span className="code-pill">{assignment.roleSlug}</span>
                    {assignment.requireMfa ? (
                      <span className="status-badge" data-state="info">
                        MFA required
                      </span>
                    ) : null}
                  </div>
                  <span className="field-hint">
                    {formatAssignmentScope(assignment)} ·{' '}
                    {assignment.permissions.length === 0
                      ? 'No elevated permissions'
                      : `${assignment.permissions.length} permission${assignment.permissions.length === 1 ? '' : 's'}`}
                  </span>
                </div>
                {canRevoke ? (
                  <button
                    type="button"
                    className="btn btn--danger btn--sm t-press t-focus-ring"
                    onClick={() => setRevokingAssignment(assignment)}
                  >
                    Revoke
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {isSelf ? (
        <p className="field-hint" style={{ marginBlockStart: '0.875rem' }}>
          You cannot assign or revoke your own roles. Ask another authorized Administrator if your
          access needs to change.
        </p>
      ) : canManageForHomeBranch ? (
        <form className="role-assign-form" onSubmit={handleAssignSubmit}>
          <div className="form-row-2">
            <FloatingSelectField
              id={branchSelectId}
              name="branchId"
              label="Branch scope"
              value={selectedBranchValue}
              onChange={setSelectedBranchValue}
              required
              options={[
                ...(callerIsAdmin
                  ? [{ value: ALL_BRANCHES_OPTION, label: 'All branches (global)' }]
                  : []),
                ...manageableBranches.map((branch) => ({
                  value: branch.id,
                  label: `${branch.name} (${branch.code})`,
                })),
              ]}
            />

            <FloatingSelectField
              id={roleSelectId}
              name="roleId"
              label="Role to assign"
              value={selectedRoleId}
              onChange={setSelectedRoleId}
              placeholder={
                eligibleRoles.length === 0
                  ? 'No assignable roles for this scope'
                  : 'Choose a role'
              }
              required
              disabled={eligibleRoles.length === 0}
              options={eligibleRoles.map((role) => ({
                value: role.id,
                label: `${role.name} (${role.slug})${role.requireMfa ? ' · MFA required' : ''}`,
              }))}
            />
          </div>

          {needsElevatedRoleConfirmation(selectedRole, targetBranchId) ? (
            <p className="field-hint">
              {selectedRole?.slug === ADMIN_ROLE_SLUG
                ? 'Administrator grants full clinic-wide administrative access. You will be asked to confirm before assigning it.'
                : targetBranchId === null &&
                    selectedRole?.permissions.includes(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE)
                  ? 'This grants role-management access (auth.roles.manage) across all branches. You will be asked to confirm before assigning it.'
                  : selectedRole?.permissions.includes(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE)
                    ? 'This role includes auth.roles.manage (assigning and revoking roles). You will be asked to confirm before assigning it.'
                    : 'This grants access across all clinic branches. You will be asked to confirm before assigning it.'}
            </p>
          ) : null}

          {needsInvitedRoleConfirmation(staff) ? (
            <p className="field-hint">
              Password not set yet (invite sent to{' '}
              <strong>{staff.loginStatus.loginEmail ?? staff.email ?? 'pending email'}</strong>).
              You will be asked to confirm this login email before the role is assigned.
            </p>
          ) : null}

          <div className="btn-row">
            <button
              type="submit"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              disabled={assignBusy || !selectedRoleId}
              aria-busy={assignBusy || undefined}
            >
              {assignBusy ? (
                <>
                  <Spinner size={14} decorative />
                  <span>Assigning…</span>
                </>
              ) : (
                'Assign role'
              )}
            </button>
          </div>
        </form>
      ) : null}

      {!isSelf && canManageForHomeBranch ? (() => {
        const confirmCopy = pendingAssign
          ? buildRoleAssignConfirmation(staff, pendingAssign)
          : null;
        return (
          <ConfirmDialog
            open={pendingAssign !== null}
            title={confirmCopy?.title ?? 'Confirm role assignment?'}
            description={confirmCopy?.description ?? ''}
            confirmLabel={confirmCopy?.confirmLabel ?? 'Confirm & assign role'}
            danger={confirmCopy?.danger ?? false}
            busy={assignBusy}
            onConfirm={() => {
              if (pendingAssign) {
                void executeAssign(
                  pendingAssign.roleId,
                  pendingAssign.branchId,
                  pendingAssign.expectedLoginEmail,
                );
              }
            }}
            onCancel={() => setPendingAssign(null)}
          />
        );
      })() : null}

      {!isSelf && (canManageForHomeBranch || assignments.length > 0) ? (
        <ConfirmDialog
          open={revokingAssignment !== null}
          title={
            revokingAssignment
              ? `Revoke "${revokingAssignment.roleName}"?`
              : 'Revoke role assignment?'
          }
          description={
            revokingAssignment
              ? `Remove ${revokingAssignment.roleName} for ${formatAssignmentScope(revokingAssignment)} from ${staff.firstName} ${staff.lastName}. This change takes effect immediately and is audited.`
              : 'Remove this role assignment.'
          }
          confirmLabel="Revoke role"
          danger
          busy={revokeBusy}
          onConfirm={() => void handleConfirmRevoke()}
          onCancel={() => setRevokingAssignment(null)}
        />
      ) : null}
    </section>
  );
}
