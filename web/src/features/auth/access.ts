import {
  ADMIN_ROLE_SLUG,
  type AuthMeResponse,
  type AuthRoleAssignment,
  type Permission,
} from '@eye-clinic/shared';

/**
 * UI-only helpers derived from `/api/v1/auth/me`.
 * Security rule (AGENTS.md): Hiding a button is never security — the Fastify server
 * enforces every permission and global-Admin check on every request.
 */
export function isGlobalAdminUser(me: AuthMeResponse): boolean {
  return me.assignments.some(
    (assignment) => assignment.roleSlug === ADMIN_ROLE_SLUG && assignment.branchId === null,
  );
}

export function hasAnyPermission(me: AuthMeResponse, permission: Permission): boolean {
  return me.assignments.some((assignment) => assignment.permissions.includes(permission));
}

export function hasPermissionForBranch(
  me: AuthMeResponse,
  permission: Permission,
  branchId: string,
): boolean {
  return me.assignments.some(
    (assignment) =>
      assignment.permissions.includes(permission) &&
      (assignment.branchId === null || assignment.branchId === branchId),
  );
}

export function formatAssignmentBranch(
  assignment: Pick<AuthRoleAssignment, 'branchId' | 'branchName'>,
): string {
  if (assignment.branchId === null) {
    return 'All branches';
  }
  const trimmedName = assignment.branchName?.trim();
  return trimmedName && trimmedName.length > 0 ? trimmedName : 'Assigned branch';
}
