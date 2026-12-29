import { ADMIN_ROLE_SLUG, PLATFORM_PERMISSIONS, type Permission } from '@eye-clinic/shared';
import { AppError } from '../http/errors.js';
import type { AuthenticatedPrincipal, BranchAccessScope } from './types.js';

export type TargetBranchRequirement = 'all' | 'any' | string;

export function isGlobalAdmin(principal: AuthenticatedPrincipal | null | undefined): boolean {
  if (!principal) return false;
  return principal.assignments.some(
    (assignment) => assignment.roleSlug === ADMIN_ROLE_SLUG && assignment.branchId === null,
  );
}

/**
 * Deny-by-default authorization check combining permission and branch scope.
 * Each role assignment carries its own branch scope (`branchId` or `null` for all branches).
 */
export function hasPermission(
  principal: AuthenticatedPrincipal | null | undefined,
  permission: Permission,
  targetBranch: TargetBranchRequirement,
): boolean {
  if (!principal) return false;

  for (const assignment of principal.assignments) {
    if (!assignment.permissions.includes(permission)) {
      continue;
    }

    if (targetBranch === 'any') {
      return true;
    }

    if (targetBranch === 'all') {
      if (assignment.branchId === null) {
        return true;
      }
      continue;
    }

    if (assignment.branchId === null || assignment.branchId === targetBranch) {
      return true;
    }
  }

  return false;
}

/**
 * Derives the branches a principal can access for a specific permission.
 */
export function getAuthorizedBranchScope(
  principal: AuthenticatedPrincipal | null | undefined,
  permission: Permission,
): BranchAccessScope {
  if (!principal) {
    return { scope: 'branches', branchIds: [] };
  }

  const branchIds = new Set<string>();
  for (const assignment of principal.assignments) {
    if (!assignment.permissions.includes(permission)) {
      continue;
    }
    if (assignment.branchId === null) {
      return { scope: 'all' };
    }
    branchIds.add(assignment.branchId);
  }

  return { scope: 'branches', branchIds: [...branchIds] };
}

export type RoleAssignmentPolicyInput = {
  actor: AuthenticatedPrincipal;
  targetUserId: string;
  targetRoleSlug: string;
  /** Every permission granted by the target role */
  targetRolePermissions: readonly Permission[];
  /** `null` means all-branches assignment */
  targetBranchId: string | null;
};

/**
 * Enforces non-negotiable role-assignment/revocation security rules:
 * 1. Nobody can change their own role.
 * 2. Only a global Admin can assign or revoke the Admin role.
 * 3. Only a global Admin can assign or revoke an all-branches assignment (`branchId === null`).
 * 4. Only a global Admin can assign or revoke any role containing `auth.roles.manage`.
 * 5. Actor must hold `auth.roles.manage` for the target branch (or all branches).
 * 6. Actor must hold every permission of the target role in that same target branch
 *    (prevents privilege escalation or stripping higher-privileged roles).
 */
export function assertCanModifyRoleAssignment(
  action: 'assign' | 'revoke',
  input: RoleAssignmentPolicyInput,
): void {
  const { actor, targetUserId, targetRoleSlug, targetRolePermissions, targetBranchId } = input;

  if (actor.userId === targetUserId) {
    throw AppError.forbidden('You cannot change your own role');
  }

  if (targetRoleSlug === ADMIN_ROLE_SLUG && !isGlobalAdmin(actor)) {
    throw AppError.forbidden(`Only an Admin can ${action} the Admin role`);
  }

  if (targetBranchId === null && !isGlobalAdmin(actor)) {
    throw AppError.forbidden(`Only an Admin can ${action} an all-branches role assignment`);
  }

  if (
    targetRolePermissions.includes(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE) &&
    !isGlobalAdmin(actor)
  ) {
    throw AppError.forbidden(
      `Only an Admin can ${action} a role that includes ${PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE}`,
    );
  }

  const requiredBranch: TargetBranchRequirement = targetBranchId === null ? 'all' : targetBranchId;
  if (!hasPermission(actor, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, requiredBranch)) {
    throw AppError.forbidden(`You do not have permission to ${action} roles for this branch`);
  }

  for (const permission of targetRolePermissions) {
    if (!hasPermission(actor, permission, requiredBranch)) {
      throw AppError.forbidden(
        `You cannot ${action} a role with permission "${permission}" that you do not hold in this branch`,
      );
    }
  }
}

export function assertCanAssignRole(input: RoleAssignmentPolicyInput): void {
  assertCanModifyRoleAssignment('assign', input);
}

export function assertCanRevokeRole(input: RoleAssignmentPolicyInput): void {
  assertCanModifyRoleAssignment('revoke', input);
}
