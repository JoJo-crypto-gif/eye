import { z } from 'zod';
import { paginatedResponseSchema, paginationQuerySchema } from './pagination.js';

function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const optionalTrimmedText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .transform((value) => (value.length === 0 ? null : value))
    .nullable()
    .optional();

const optionalEmailSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim().toLowerCase();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  },
  z.string().email('Enter a valid email address').max(254).nullable().optional(),
);

const optionalIsoDateSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  },
  z
    .string()
    .refine(isValidCalendarDate, 'Date must be a valid calendar date in YYYY-MM-DD format')
    .nullable()
    .optional(),
);

const booleanQueryParam = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return value;
}, z.boolean().optional());

export const employeeCodeSchema = z
  .string()
  .trim()
  .min(2, 'Employee code must be at least 2 characters')
  .max(32, 'Employee code must be 32 characters or fewer')
  .regex(
    /^[A-Za-z0-9_-]+$/,
    'Employee code may only contain letters, numbers, hyphens, and underscores',
  )
  .transform((value) => value.toUpperCase());

export const staffLoginStateSchema = z.enum(['none', 'invited', 'active', 'disabled']);
export type StaffLoginState = z.infer<typeof staffLoginStateSchema>;

export const staffLoginStatusSchema = z.object({
  state: staffLoginStateSchema,
  userId: z.string().uuid().nullable(),
  loginEmail: z.string().email().nullable(),
});
export type StaffLoginStatus = z.infer<typeof staffLoginStatusSchema>;

export const staffSchema = z.object({
  id: z.string().uuid(),
  branchId: z.string().uuid(),
  branchCode: z.string().min(1),
  branchName: z.string().min(1),
  userId: z.string().uuid().nullable(),
  employeeCode: z.string().min(1),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  jobTitle: z.string().min(1),
  department: z.string().nullable(),
  hireDate: z.string().nullable(),
  isActive: z.boolean(),
  deactivatedAt: z.iso.datetime().nullable(),
  loginStatus: staffLoginStatusSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type StaffSummary = z.infer<typeof staffSchema>;

export const staffListQuerySchema = paginationQuerySchema.extend({
  branchId: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z.string().uuid().optional(),
  ),
  isActive: booleanQueryParam,
  search: z
    .string()
    .trim()
    .max(120)
    .transform((value) => (value.length === 0 ? undefined : value))
    .optional(),
});
export type StaffListQuery = z.infer<typeof staffListQuerySchema>;

export const staffListResponseSchema = paginatedResponseSchema(staffSchema);
export type StaffListResponse = z.infer<typeof staffListResponseSchema>;

export const createStaffRequestSchema = z
  .object({
    branchId: z.string().uuid(),
    employeeCode: employeeCodeSchema,
    firstName: z.string().trim().min(1, 'First name is required').max(100),
    lastName: z.string().trim().min(1, 'Last name is required').max(100),
    email: optionalEmailSchema,
    phone: optionalTrimmedText(40),
    jobTitle: z.string().trim().min(1, 'Job title is required').max(120),
    department: optionalTrimmedText(120),
    hireDate: optionalIsoDateSchema,
    createLogin: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.createLogin && !data.email) {
      ctx.addIssue({
        code: 'custom',
        path: ['email'],
        message: 'Work email is required when creating a login',
      });
    }
  });
export type ParsedCreateStaffRequest = z.output<typeof createStaffRequestSchema>;
export type CreateStaffRequest = Omit<ParsedCreateStaffRequest, 'createLogin'> & {
  createLogin?: boolean;
};

export const createStaffResponseSchema = staffSchema.extend({
  inviteEmailSent: z.boolean().optional(),
  warning: z.string().nullable().optional(),
});
export type CreateStaffResponse = z.infer<typeof createStaffResponseSchema>;

export const createStaffLoginRequestSchema = z
  .object({
    email: optionalEmailSchema,
  })
  .default({});
export type CreateStaffLoginRequest = z.output<typeof createStaffLoginRequestSchema>;

export const staffLoginInviteResponseSchema = z.object({
  staff: staffSchema,
  inviteExpiresAt: z.iso.datetime(),
  inviteEmailSent: z.boolean(),
  warning: z.string().nullable(),
  message: z.string(),
});
export type StaffLoginInviteResponse = z.infer<typeof staffLoginInviteResponseSchema>;

export const updateStaffRequestSchema = z
  .object({
    branchId: z.string().uuid().optional(),
    employeeCode: employeeCodeSchema.optional(),
    firstName: z.string().trim().min(1, 'First name is required').max(100).optional(),
    lastName: z.string().trim().min(1, 'Last name is required').max(100).optional(),
    email: optionalEmailSchema,
    phone: optionalTrimmedText(40),
    jobTitle: z.string().trim().min(1, 'Job title is required').max(120).optional(),
    department: optionalTrimmedText(120),
    hireDate: optionalIsoDateSchema,
  })
  .refine(
    (data) =>
      data.branchId !== undefined ||
      data.employeeCode !== undefined ||
      data.firstName !== undefined ||
      data.lastName !== undefined ||
      data.email !== undefined ||
      data.phone !== undefined ||
      data.jobTitle !== undefined ||
      data.department !== undefined ||
      data.hireDate !== undefined,
    { message: 'At least one field must be provided to update a staff record' },
  );
export type UpdateStaffRequest = z.infer<typeof updateStaffRequestSchema>;

export const deactivateStaffRequestSchema = z
  .object({
    reason: optionalTrimmedText(500),
  })
  .default({});
export type DeactivateStaffRequest = z.output<typeof deactivateStaffRequestSchema>;

export const deactivateStaffResponseSchema = z.object({
  staff: staffSchema,
  disabledLogin: z.boolean(),
  deletedSessions: z.number().int().min(0),
  voidedAuthLinks: z.number().int().min(0),
  deletedChallenges: z.number().int().min(0),
  message: z.string(),
});
export type DeactivateStaffResponse = z.infer<typeof deactivateStaffResponseSchema>;

export const reactivateStaffRequestSchema = z
  .object({
    reason: optionalTrimmedText(500),
  })
  .default({});
export type ReactivateStaffRequest = z.output<typeof reactivateStaffRequestSchema>;

export const reactivateStaffResponseSchema = z.object({
  staff: staffSchema,
  reactivatedLogin: z.boolean(),
  removedRoleCount: z.number().int().min(0),
  message: z.string(),
});
export type ReactivateStaffResponse = z.infer<typeof reactivateStaffResponseSchema>;

export const resetStaffLoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  reason: optionalTrimmedText(500),
});
export type ResetStaffLoginRequest = z.output<typeof resetStaffLoginRequestSchema>;

export const resetStaffLoginResponseSchema = z.object({
  staff: staffSchema,
  previousEmail: z.string().email(),
  newEmail: z.string().email(),
  removedTotp: z.boolean(),
  removedPasskeyCount: z.number().int().min(0),
  removedRecoveryCodeCount: z.number().int().min(0),
  deletedSessions: z.number().int().min(0),
  voidedAuthLinks: z.number().int().min(0),
  deletedChallenges: z.number().int().min(0),
  inviteExpiresAt: z.iso.datetime(),
  inviteEmailSent: z.boolean(),
  warning: z.string().nullable(),
  message: z.string(),
});
export type ResetStaffLoginResponse = z.infer<typeof resetStaffLoginResponseSchema>;
