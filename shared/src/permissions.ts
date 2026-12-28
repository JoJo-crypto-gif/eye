import { z } from 'zod';

/**
 * Permission strings follow dotted lowercase segments:
 * e.g. `hr.staff.read`, `auth.roles.manage`, `audit.logs.read`.
 */
export const PERMISSION_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export const permissionSchema = z
  .string()
  .regex(PERMISSION_PATTERN, 'Permission must be dot-separated lowercase segments (e.g. hr.staff.read)');

export type Permission = string;

export const ADMIN_ROLE_SLUG = 'admin' as const;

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
} as const;
