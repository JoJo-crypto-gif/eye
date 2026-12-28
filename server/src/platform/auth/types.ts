import type { Permission } from '@eye-clinic/shared';

export type RoleAssignment = {
  roleId: string;
  roleSlug: string;
  /**
   * `null` indicates an all-branches assignment (can only be created by an Admin).
   */
  branchId: string | null;
  permissions: readonly Permission[];
};

export type AuthenticatedPrincipal = {
  userId: string;
  email: string;
  sessionId: string;
  assignments: readonly RoleAssignment[];
};

export type BranchAccessScope =
  | { scope: 'all' }
  | { scope: 'branches'; branchIds: readonly string[] };
