import { z } from 'zod';

/**
 * Permission strings follow dotted lowercase segments:
 * e.g. `hr.staff.read`, `auth.roles.manage`, `audit.logs.read`.
 */
export const PERMISSION_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export const permissionSchema = z
  .string()
  .regex(
    PERMISSION_PATTERN,
    'Permission must be dot-separated lowercase segments (e.g. hr.staff.read)',
  );

export type Permission = string;

export const ADMIN_ROLE_SLUG = 'admin' as const;

export const STARTING_ROLE_SLUGS = {
  ADMIN: ADMIN_ROLE_SLUG,
  HR: 'hr',
  BRANCH_MANAGER: 'branch_manager',
  STAFF: 'staff',
} as const;

export const PLATFORM_PERMISSIONS = {
  AUTH_USERS_READ: 'auth.users.read',
  AUTH_USERS_WRITE: 'auth.users.write',
  AUTH_ROLES_READ: 'auth.roles.read',
  AUTH_ROLES_MANAGE: 'auth.roles.manage',
  AUDIT_LOGS_READ: 'audit.logs.read',
  BRANCHES_READ: 'platform.branches.read',
  BRANCHES_MANAGE: 'platform.branches.manage',
} as const;

export const HR_PERMISSIONS = {
  STAFF_READ: 'hr.staff.read',
  STAFF_WRITE: 'hr.staff.write',
  STAFF_DEACTIVATE: 'hr.staff.deactivate',
  STAFF_SENSITIVE_READ: 'hr.staff.sensitive.read',
} as const;

/**
 * Authoritative tuple of every permission defined in code.
 * Roles may only pick from this list (never free-typed).
 */
export const ALL_PERMISSIONS = [
  PLATFORM_PERMISSIONS.BRANCHES_READ,
  PLATFORM_PERMISSIONS.BRANCHES_MANAGE,
  HR_PERMISSIONS.STAFF_READ,
  HR_PERMISSIONS.STAFF_WRITE,
  HR_PERMISSIONS.STAFF_DEACTIVATE,
  HR_PERMISSIONS.STAFF_SENSITIVE_READ,
  PLATFORM_PERMISSIONS.AUTH_USERS_READ,
  PLATFORM_PERMISSIONS.AUTH_USERS_WRITE,
  PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
  PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
  PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
] as const;

export type KnownPermission = (typeof ALL_PERMISSIONS)[number];

export const knownPermissionSchema = z.enum(ALL_PERMISSIONS);

export const permissionCatalogItemSchema = z.object({
  key: knownPermissionSchema,
  module: z.enum(['platform', 'hr', 'auth', 'audit']),
  label: z.string().min(1),
  description: z.string().min(1),
});
export type PermissionCatalogItem = z.infer<typeof permissionCatalogItemSchema>;

export const PERMISSION_CATALOG: readonly PermissionCatalogItem[] = [
  {
    key: PLATFORM_PERMISSIONS.BRANCHES_READ,
    module: 'platform',
    label: 'Read branches',
    description: 'View branch details for authorized branches.',
  },
  {
    key: PLATFORM_PERMISSIONS.BRANCHES_MANAGE,
    module: 'platform',
    label: 'Manage branches',
    description: 'Create and edit clinic branches (global Admin only).',
  },
  {
    key: HR_PERMISSIONS.STAFF_READ,
    module: 'hr',
    label: 'Read staff',
    description: 'View staff directory and profiles within authorized branches.',
  },
  {
    key: HR_PERMISSIONS.STAFF_WRITE,
    module: 'hr',
    label: 'Create & edit staff',
    description: 'Create and edit staff records in authorized branches.',
  },
  {
    key: HR_PERMISSIONS.STAFF_DEACTIVATE,
    module: 'hr',
    label: 'Deactivate staff',
    description: 'Soft-deactivate staff at their home branch and revoke access.',
  },
  {
    key: HR_PERMISSIONS.STAFF_SENSITIVE_READ,
    module: 'hr',
    label: 'Access sensitive staff details',
    description:
      'View sensitive personal staff details (national ID, date of birth, gender, residential address, personal email); combine with staff write to edit them.',
  },
  {
    key: PLATFORM_PERMISSIONS.AUTH_USERS_READ,
    module: 'auth',
    label: 'Read user accounts',
    description: 'View login status and role assignments within authorized branches.',
  },
  {
    key: PLATFORM_PERMISSIONS.AUTH_USERS_WRITE,
    module: 'auth',
    label: 'Create logins & send invites',
    description: 'Provision staff logins, resend invites, and edit unactivated invite emails.',
  },
  {
    key: PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
    module: 'auth',
    label: 'Read roles',
    description: 'View role definitions and the system permission catalogue.',
  },
  {
    key: PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
    module: 'auth',
    label: 'Assign & revoke roles',
    description:
      'Assign or revoke eligible branch-scoped roles (roles containing this permission can only be granted or revoked by a global Admin).',
  },
  {
    key: PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
    module: 'audit',
    label: 'Read audit log',
    description: 'View append-only audit log entries for authorized branches.',
  },
] as const;

export const permissionsCatalogResponseSchema = z.object({
  permissions: z.array(permissionCatalogItemSchema),
});
export type PermissionsCatalogResponse = z.infer<typeof permissionsCatalogResponseSchema>;

export const STARTING_ROLE_DEFINITIONS = [
  {
    slug: STARTING_ROLE_SLUGS.ADMIN,
    name: 'Administrator',
    description: 'System administrator with full access across all branches',
    isSystem: true,
    requireMfa: false,
    permissions: [...ALL_PERMISSIONS] as readonly KnownPermission[],
  },
  {
    slug: STARTING_ROLE_SLUGS.HR,
    name: 'HR Manager',
    description: 'Manages staff records, optional logins, branch role assignments, and branch audit logs',
    isSystem: false,
    requireMfa: false,
    permissions: [
      PLATFORM_PERMISSIONS.BRANCHES_READ,
      HR_PERMISSIONS.STAFF_READ,
      HR_PERMISSIONS.STAFF_WRITE,
      HR_PERMISSIONS.STAFF_DEACTIVATE,
      HR_PERMISSIONS.STAFF_SENSITIVE_READ,
      PLATFORM_PERMISSIONS.AUTH_USERS_READ,
      PLATFORM_PERMISSIONS.AUTH_USERS_WRITE,
      PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
      PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
      PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
    ] as readonly KnownPermission[],
  },
  {
    slug: STARTING_ROLE_SLUGS.BRANCH_MANAGER,
    name: 'Branch Manager',
    description: 'Read-only access to staff directory and login status within assigned branches',
    isSystem: false,
    requireMfa: false,
    permissions: [
      PLATFORM_PERMISSIONS.BRANCHES_READ,
      HR_PERMISSIONS.STAFF_READ,
      PLATFORM_PERMISSIONS.AUTH_USERS_READ,
      PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
    ] as readonly KnownPermission[],
  },
  {
    slug: STARTING_ROLE_SLUGS.STAFF,
    name: 'Staff Member',
    description: 'Standard clinic staff account with self-service access',
    isSystem: false,
    requireMfa: false,
    permissions: [] as readonly KnownPermission[],
  },
] as const;
