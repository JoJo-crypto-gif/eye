import { z } from 'zod';
import { paginatedResponseSchema, paginationQuerySchema } from './pagination.js';
import { knownPermissionSchema, type KnownPermission } from './permissions.js';

const optionalTrimmedText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .transform((value) => (value.length === 0 ? null : value))
    .nullable()
    .optional();

export const roleSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Role slug must be at least 2 characters')
  .max(48, 'Role slug must be 48 characters or fewer')
  .regex(
    /^[a-z][a-z0-9_-]*$/,
    'Role slug must start with a lowercase letter and use only lowercase letters, numbers, hyphens, or underscores',
  );

export const rolePermissionsListSchema = z
  .array(knownPermissionSchema)
  .transform((permissions): KnownPermission[] => [...new Set(permissions)].sort());

export const roleSummarySchema = z.object({
  id: z.string().uuid(),
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable(),
  isSystem: z.boolean(),
  requireMfa: z.boolean(),
  permissions: z.array(knownPermissionSchema),
  assignedUserCount: z.number().int().min(0),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type RoleSummary = z.infer<typeof roleSummarySchema>;

export const roleListQuerySchema = paginationQuerySchema.extend({
  search: z
    .string()
    .trim()
    .max(120)
    .transform((value) => (value.length === 0 ? undefined : value))
    .optional(),
});
export type RoleListQuery = z.infer<typeof roleListQuerySchema>;

export const roleListResponseSchema = paginatedResponseSchema(roleSummarySchema);
export type RoleListResponse = z.infer<typeof roleListResponseSchema>;

export const createRoleRequestSchema = z.object({
  slug: roleSlugSchema,
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(80),
  description: optionalTrimmedText(300),
  requireMfa: z.boolean().default(false),
  permissions: rolePermissionsListSchema,
});
export type ParsedCreateRoleRequest = z.output<typeof createRoleRequestSchema>;
export type CreateRoleRequest = Omit<ParsedCreateRoleRequest, 'requireMfa'> & {
  requireMfa?: boolean;
};

export const updateRoleRequestSchema = z
  .object({
    slug: roleSlugSchema.optional(),
    name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(80).optional(),
    description: optionalTrimmedText(300),
    requireMfa: z.boolean().optional(),
    permissions: rolePermissionsListSchema.optional(),
  })
  .refine(
    (data) =>
      data.slug !== undefined ||
      data.name !== undefined ||
      data.description !== undefined ||
      data.requireMfa !== undefined ||
      data.permissions !== undefined,
    { message: 'At least one field must be provided to update a role' },
  );
export type UpdateRoleRequest = z.output<typeof updateRoleRequestSchema>;

export const updateRoleResponseSchema = roleSummarySchema.extend({
  terminatedSessions: z.number().int().min(0),
});
export type UpdateRoleResponse = z.infer<typeof updateRoleResponseSchema>;

export const deleteRoleResponseSchema = z.object({
  deleted: z.literal(true),
  roleId: z.string().uuid(),
});
export type DeleteRoleResponse = z.infer<typeof deleteRoleResponseSchema>;

export const userRoleAssignmentSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  roleId: z.string().uuid(),
  roleSlug: z.string().min(1),
  roleName: z.string().min(1),
  requireMfa: z.boolean(),
  permissions: z.array(knownPermissionSchema),
  branchId: z.string().uuid().nullable(),
  branchCode: z.string().nullable(),
  branchName: z.string().nullable(),
  assignedBy: z.string().uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type UserRoleAssignmentSummary = z.infer<typeof userRoleAssignmentSchema>;

export const userRoleListResponseSchema = z.object({
  userId: z.string().uuid(),
  assignments: z.array(userRoleAssignmentSchema),
});
export type UserRoleListResponse = z.infer<typeof userRoleListResponseSchema>;

export const assignUserRoleRequestSchema = z.object({
  roleId: z.string().uuid(),
  branchId: z.string().uuid().nullable(),
  expectedLoginEmail: z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address')
    .max(254)
    .optional(),
});
export type AssignUserRoleRequest = z.infer<typeof assignUserRoleRequestSchema>;

export const assignUserRoleResponseSchema = z.object({
  assignment: userRoleAssignmentSchema,
  terminatedSessions: z.number().int().min(0),
});
export type AssignUserRoleResponse = z.infer<typeof assignUserRoleResponseSchema>;

export const revokeUserRoleResponseSchema = z.object({
  revoked: z.literal(true),
  assignmentId: z.string().uuid(),
  userId: z.string().uuid(),
  roleId: z.string().uuid(),
  branchId: z.string().uuid().nullable(),
});
export type RevokeUserRoleResponse = z.infer<typeof revokeUserRoleResponseSchema>;
