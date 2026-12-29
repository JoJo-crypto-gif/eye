import { z } from 'zod';
import { paginatedResponseSchema, paginationQuerySchema } from './pagination.js';

const optionalTrimmedText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .transform((value) => (value.length === 0 ? null : value))
    .nullable()
    .optional();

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

export const branchCodeSchema = z
  .string()
  .trim()
  .min(2, 'Branch code must be at least 2 characters')
  .max(24, 'Branch code must be 24 characters or fewer')
  .regex(
    /^[A-Za-z0-9_-]+$/,
    'Branch code may only contain letters, numbers, hyphens, and underscores',
  )
  .transform((value) => value.toUpperCase());

export const branchSchema = z.object({
  id: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type BranchSummary = z.infer<typeof branchSchema>;

export const branchListQuerySchema = paginationQuerySchema.extend({
  isActive: booleanQueryParam,
  search: z
    .string()
    .trim()
    .max(120)
    .transform((value) => (value.length === 0 ? undefined : value))
    .optional(),
});
export type BranchListQuery = z.infer<typeof branchListQuerySchema>;

export const branchListResponseSchema = paginatedResponseSchema(branchSchema);
export type BranchListResponse = z.infer<typeof branchListResponseSchema>;

export const createBranchRequestSchema = z.object({
  code: branchCodeSchema,
  name: z.string().trim().min(2, 'Branch name must be at least 2 characters').max(120),
  address: optionalTrimmedText(300),
  phone: optionalTrimmedText(40),
});
export type CreateBranchRequest = z.infer<typeof createBranchRequestSchema>;

export const updateBranchRequestSchema = z
  .object({
    code: branchCodeSchema.optional(),
    name: z.string().trim().min(2, 'Branch name must be at least 2 characters').max(120).optional(),
    address: optionalTrimmedText(300),
    phone: optionalTrimmedText(40),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.code !== undefined ||
      data.name !== undefined ||
      data.address !== undefined ||
      data.phone !== undefined ||
      data.isActive !== undefined,
    { message: 'At least one field must be provided to update a branch' },
  );
export type UpdateBranchRequest = z.infer<typeof updateBranchRequestSchema>;
