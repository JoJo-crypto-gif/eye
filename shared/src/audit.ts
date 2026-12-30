import { z } from 'zod';
import { paginatedResponseSchema, paginationQuerySchema } from './pagination.js';

export const auditOutcomeSchema = z.enum(['success', 'failure', 'denied']);
export type AuditOutcome = z.infer<typeof auditOutcomeSchema>;

export const MIN_AUDIT_DATE_YEAR = 1970;
export const MAX_AUDIT_DATE_YEAR = 9998;

export function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_AUDIT_DATE_YEAR || year > MAX_AUDIT_DATE_YEAR) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const isoDateTimeWithOffsetSchema = z.iso.datetime({ offset: true });

function isSafeAuditDateTime(value: string): boolean {
  if (!isoDateTimeWithOffsetSchema.safeParse(value).success) {
    return false;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  const utcYear = parsed.getUTCFullYear();
  return utcYear >= MIN_AUDIT_DATE_YEAR && utcYear <= MAX_AUDIT_DATE_YEAR;
}

export type ParsedAuditDateBound = {
  mode: 'gte' | 'lte' | 'lt';
  date: Date;
  isDateOnly: boolean;
};

/**
 * Parses a validated `YYYY-MM-DD` date or ISO-8601 datetime bound.
 * When `to` is a plain `YYYY-MM-DD` calendar date, returns an exclusive upper bound
 * at the start of the following UTC day (`< nextDay 00:00:00.000Z`) so every
 * timestamp on that date is included regardless of sub-millisecond precision.
 */
export function parseAuditDateBound(value: string, bound: 'from' | 'to'): ParsedAuditDateBound {
  const trimmed = value.trim();
  if (isValidCalendarDate(trimmed)) {
    const [yearStr, monthStr, dayStr] = trimmed.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    if (bound === 'from') {
      return {
        mode: 'gte',
        date: new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0)),
        isDateOnly: true,
      };
    }
    return {
      mode: 'lt',
      date: new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0)),
      isDateOnly: true,
    };
  }

  return {
    mode: bound === 'from' ? 'gte' : 'lte',
    date: new Date(trimmed),
    isDateOnly: false,
  };
}

/**
 * Strictly parses boolean query parameters: only `"true"` and `"false"` (or native
 * booleans) are accepted. Never coerces `"false"` to `true` and rejects invalid strings.
 */
export const strictBooleanQueryParam = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return value;
}, z.boolean().optional());

const optionalAuditDateOrDateTimeSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }
    return value;
  },
  z
    .string()
    .refine(
      (value) => isValidCalendarDate(value) || isSafeAuditDateTime(value),
      `Must be a valid YYYY-MM-DD date or ISO-8601 timestamp between ${MIN_AUDIT_DATE_YEAR} and ${MAX_AUDIT_DATE_YEAR}`,
    )
    .optional(),
);

const optionalUuidQueryParam = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }
    return value;
  },
  z.string().uuid().optional(),
);

const optionalOutcomeQueryParam = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') {
      const trimmed = value.trim().toLowerCase();
      return trimmed.length === 0 ? undefined : trimmed;
    }
    return value;
  },
  auditOutcomeSchema.optional(),
);

const optionalTrimmedQueryString = (maxLen: number, lowercase = false) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === null) return undefined;
      if (typeof value === 'string') {
        const trimmed = lowercase ? value.trim().toLowerCase() : value.trim();
        return trimmed.length === 0 ? undefined : trimmed;
      }
      return value;
    },
    z.string().max(maxLen).optional(),
  );

export const auditLogQuerySchema = paginationQuerySchema
  .extend({
    branchId: optionalUuidQueryParam,
    globalOnly: strictBooleanQueryParam,
    action: optionalTrimmedQueryString(100),
    outcome: optionalOutcomeQueryParam,
    targetType: optionalTrimmedQueryString(64, true),
    actorUserId: optionalUuidQueryParam,
    from: optionalAuditDateOrDateTimeSchema,
    to: optionalAuditDateOrDateTimeSchema,
  })
  .superRefine((data, ctx) => {
    if (data.globalOnly === true && data.branchId !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['globalOnly'],
        message: 'globalOnly cannot be combined with branchId',
      });
    }

    if (data.from !== undefined && data.to !== undefined) {
      const fromBound = parseAuditDateBound(data.from, 'from');
      const toBound = parseAuditDateBound(data.to, 'to');
      const isInverted =
        toBound.mode === 'lt'
          ? fromBound.date.getTime() >= toBound.date.getTime()
          : fromBound.date.getTime() > toBound.date.getTime();
      if (isInverted) {
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: 'End date must be on or after the start date',
        });
      }
    }
  });
export type AuditLogQuery = z.output<typeof auditLogQuerySchema>;
export type AuditLogQueryInput = Partial<AuditLogQuery>;

export const auditBranchRefSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
});
export type AuditBranchRef = z.infer<typeof auditBranchRefSchema>;

export const auditLogEntrySchema = z.object({
  id: z.string().uuid(),
  createdAt: z.iso.datetime(),
  action: z.string(),
  outcome: auditOutcomeSchema,
  actorUserId: z.string().uuid().nullable(),
  actorEmail: z.string().nullable(),
  branchId: z.string().uuid().nullable(),
  branchCode: z.string().nullable(),
  branchName: z.string().nullable(),
  targetType: z.string().nullable(),
  targetId: z.string().uuid().nullable(),
  transferFromBranch: auditBranchRefSchema.nullable(),
  transferToBranch: auditBranchRefSchema.nullable(),
  metadata: z.record(z.string(), z.unknown()),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;

export const auditLogListResponseSchema = paginatedResponseSchema(auditLogEntrySchema);
export type AuditLogListResponse = z.infer<typeof auditLogListResponseSchema>;
