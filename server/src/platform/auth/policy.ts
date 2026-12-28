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
  /** `null` means all-branches assignment */
  targetBranchId: string | null;
};

/**
 * Enforces non-negotiable role-assignment security rules:
 * 1. Nobody can change their own role.
 * 2. Only a global Admin can grant the Admin role.
 * 3. Only a global Admin can create an all-branches assignment (`branchId === null`).
 * 4. Actor must hold `auth.roles.manage` for the target branch (or all branches).
 */
export function assertCanAssignRole(input: RoleAssignmentPolicyInput): void {
  const { actor, targetUserId, targetRoleSlug, targetBranchId } = input;

  if (actor.userId === targetUserId) {
    throw AppError.forbidden('You cannot change your own role');
  }

  if (targetRoleSlug === ADMIN_ROLE_SLUG && !isGlobalAdmin(actor)) {
    throw AppError.forbidden('Only an Admin can grant the Admin role');
  }

  if (targetBranchId === null && !isGlobalAdmin(actor)) {
    throw AppError.forbidden('Only an Admin can create an all-branches role assignment');
  }

  const requiredBranch: TargetBranchRequirement = targetBranchId === null ? 'all' : targetBranchId;
  if (!hasPermission(actor, PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, requiredBranch)) {
    throw AppError.forbidden('You do not have permission to assign roles for this branch');
  }
}
