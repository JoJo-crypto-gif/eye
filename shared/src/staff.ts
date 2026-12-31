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

const optionalUuidSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  },
  z.string().uuid('Select a valid staff record').nullable().optional(),
);

export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract', 'locum', 'intern'] as const;
export const employmentTypeSchema = z.enum(EMPLOYMENT_TYPES);
export type EmploymentType = z.infer<typeof employmentTypeSchema>;

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  contract: 'Contract',
  locum: 'Locum / Visiting',
  intern: 'Intern',
};

const optionalEmploymentTypeSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  },
  employmentTypeSchema.nullable().optional(),
);

export const STAFF_GENDERS = ['female', 'male', 'other', 'prefer_not_to_say'] as const;
export const staffGenderSchema = z.enum(STAFF_GENDERS);
export type StaffGender = z.infer<typeof staffGenderSchema>;

export const STAFF_GENDER_LABELS: Record<StaffGender, string> = {
  female: 'Female',
  male: 'Male',
  other: 'Other',
  prefer_not_to_say: 'Prefer not to say',
};

const optionalStaffGenderSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return value;
  },
  staffGenderSchema.nullable().optional(),
);

const optionalBirthDateSchema = z.preprocess(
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
    .refine(isValidCalendarDate, 'Date of birth must be a valid calendar date in YYYY-MM-DD format')
    .refine(
      (value) => Number(value.slice(0, 4)) >= 1900,
      'Date of birth must be on or after 1900-01-01',
    )
    .nullable()
    .optional(),
);

export const staffManagerSummarySchema = z.object({
  id: z.string().uuid(),
  employeeCode: z.string().min(1),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  jobTitle: z.string().min(1),
  isActive: z.boolean(),
  canView: z.boolean(),
});
export type StaffManagerSummary = z.infer<typeof staffManagerSummarySchema>;

export const STAFF_PHOTO_MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const STAFF_PHOTO_MAX_STORED_BYTES = 512 * 1024;
export const STAFF_PHOTO_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type StaffPhotoAllowedMimeType = (typeof STAFF_PHOTO_ALLOWED_MIME_TYPES)[number];

export const staffPhotoMetadataSchema = z.object({
  staffId: z.string().uuid(),
  photoVersion: z.string().min(1),
  contentType: z.literal('image/webp'),
  byteSize: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});
export type StaffPhotoMetadata = z.infer<typeof staffPhotoMetadataSchema>;

export const deleteStaffPhotoResponseSchema = z.object({
  staffId: z.string().uuid(),
  photoVersion: z.null(),
  deleted: z.boolean(),
});
export type DeleteStaffPhotoResponse = z.infer<typeof deleteStaffPhotoResponseSchema>;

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
  middleName: z.string().nullable(),
  lastName: z.string().min(1),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  jobTitle: z.string().min(1),
  department: z.string().nullable(),
  employmentType: employmentTypeSchema.nullable(),
  managerStaffId: z.string().uuid().nullable(),
  manager: staffManagerSummarySchema.nullable(),
  hireDate: z.string().nullable(),
  probationEndDate: z.string().nullable(),
  emergencyContactName: z.string().nullable(),
  emergencyContactRelationship: z.string().nullable(),
  emergencyContactPhone: z.string().nullable(),
  photoVersion: z.string().nullable(),
  isActive: z.boolean(),
  deactivatedAt: z.iso.datetime().nullable(),
  loginStatus: staffLoginStatusSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type StaffSummary = z.infer<typeof staffSchema>;

/**
 * Single-record staff profile returned by GET /staff/:id, POST /staff, and PATCH /staff/:id.
 * Sensitive personal fields are populated strictly when the caller holds `hr.staff.sensitive.read`
 * at the staff member's home branch (`canReadSensitive === true`); otherwise they are always null.
 */
export const staffDetailSchema = staffSchema.extend({
  canReadSensitive: z.boolean(),
  dateOfBirth: z.string().nullable(),
  gender: staffGenderSchema.nullable(),
  residentialAddress: z.string().nullable(),
  personalEmail: z.string().email().nullable(),
  nationalIdNumber: z.string().nullable(),
});
export type StaffDetail = z.infer<typeof staffDetailSchema>;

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
    middleName: optionalTrimmedText(100),
    lastName: z.string().trim().min(1, 'Last name is required').max(100),
    email: optionalEmailSchema,
    phone: optionalTrimmedText(40),
    jobTitle: z.string().trim().min(1, 'Job title is required').max(120),
    department: optionalTrimmedText(120),
    employmentType: optionalEmploymentTypeSchema,
    managerStaffId: optionalUuidSchema,
    hireDate: optionalIsoDateSchema,
    probationEndDate: optionalIsoDateSchema,
    emergencyContactName: optionalTrimmedText(120),
    emergencyContactRelationship: optionalTrimmedText(80),
    emergencyContactPhone: optionalTrimmedText(40),
    dateOfBirth: optionalBirthDateSchema,
    gender: optionalStaffGenderSchema,
    residentialAddress: optionalTrimmedText(500),
    personalEmail: optionalEmailSchema,
    nationalIdNumber: optionalTrimmedText(64),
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
    if (data.hireDate && data.probationEndDate && data.probationEndDate < data.hireDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['probationEndDate'],
        message: 'Probation end date cannot be earlier than hire date',
      });
    }
    const hasAnyEmergency =
      Boolean(data.emergencyContactName) ||
      Boolean(data.emergencyContactRelationship) ||
      Boolean(data.emergencyContactPhone);
    if (hasAnyEmergency) {
      if (!data.emergencyContactName) {
        ctx.addIssue({
          code: 'custom',
          path: ['emergencyContactName'],
          message: 'Emergency contact name is required when setting an emergency contact',
        });
      }
      if (!data.emergencyContactPhone) {
        ctx.addIssue({
          code: 'custom',
          path: ['emergencyContactPhone'],
          message: 'Emergency contact phone is required when setting an emergency contact',
        });
      }
    }
  });
export type ParsedCreateStaffRequest = z.output<typeof createStaffRequestSchema>;
export type CreateStaffRequest = Omit<ParsedCreateStaffRequest, 'createLogin'> & {
  createLogin?: boolean;
};

export const createStaffResponseSchema = staffDetailSchema.extend({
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
  staff: staffDetailSchema,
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
    middleName: optionalTrimmedText(100),
    lastName: z.string().trim().min(1, 'Last name is required').max(100).optional(),
    email: optionalEmailSchema,
    phone: optionalTrimmedText(40),
    jobTitle: z.string().trim().min(1, 'Job title is required').max(120).optional(),
    department: optionalTrimmedText(120),
    employmentType: optionalEmploymentTypeSchema,
    managerStaffId: optionalUuidSchema,
    hireDate: optionalIsoDateSchema,
    probationEndDate: optionalIsoDateSchema,
    emergencyContactName: optionalTrimmedText(120),
    emergencyContactRelationship: optionalTrimmedText(80),
    emergencyContactPhone: optionalTrimmedText(40),
    dateOfBirth: optionalBirthDateSchema,
    gender: optionalStaffGenderSchema,
    residentialAddress: optionalTrimmedText(500),
    personalEmail: optionalEmailSchema,
    nationalIdNumber: optionalTrimmedText(64),
  })
  .refine(
    (data) =>
      data.branchId !== undefined ||
      data.employeeCode !== undefined ||
      data.firstName !== undefined ||
      data.middleName !== undefined ||
      data.lastName !== undefined ||
      data.email !== undefined ||
      data.phone !== undefined ||
      data.jobTitle !== undefined ||
      data.department !== undefined ||
      data.employmentType !== undefined ||
      data.managerStaffId !== undefined ||
      data.hireDate !== undefined ||
      data.probationEndDate !== undefined ||
      data.emergencyContactName !== undefined ||
      data.emergencyContactRelationship !== undefined ||
      data.emergencyContactPhone !== undefined ||
      data.dateOfBirth !== undefined ||
      data.gender !== undefined ||
      data.residentialAddress !== undefined ||
      data.personalEmail !== undefined ||
      data.nationalIdNumber !== undefined,
    { message: 'At least one field must be provided to update a staff record' },
  )
  .superRefine((data, ctx) => {
    if (data.hireDate && data.probationEndDate && data.probationEndDate < data.hireDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['probationEndDate'],
        message: 'Probation end date cannot be earlier than hire date',
      });
    }
  });
export type UpdateStaffRequest = z.infer<typeof updateStaffRequestSchema>;

export const deactivateStaffRequestSchema = z
  .object({
    reason: optionalTrimmedText(500),
  })
  .default({});
export type DeactivateStaffRequest = z.output<typeof deactivateStaffRequestSchema>;

export const deactivateStaffResponseSchema = z.object({
  staff: staffDetailSchema,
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
  staff: staffDetailSchema,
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
  staff: staffDetailSchema,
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
