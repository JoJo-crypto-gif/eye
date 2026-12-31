import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  apiErrorEnvelopeSchema,
  auditLogQuerySchema,
  buildPaginationMeta,
  getPaginationOffset,
  healthResponseSchema,
  HR_PERMISSIONS,
  knownPermissionSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
  parseAuditDateBound,
  PERMISSION_CATALOG,
  permissionSchema,
  PLATFORM_PERMISSIONS,
  STARTING_ROLE_DEFINITIONS,
  STARTING_ROLE_SLUGS,
} from './index.js';

describe('@eye-clinic/shared', () => {
  it('validates the standard error envelope', () => {
    const parsed = apiErrorEnvelopeSchema.parse({
      error: {
        code: 'FORBIDDEN',
        message: 'Access denied',
        requestId: 'req-123',
      },
    });
    expect(parsed.error.code).toBe('FORBIDDEN');
  });

  it('parses pagination query defaults and rejects invalid values', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(paginationQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({
      page: 3,
      pageSize: 50,
    });
    expect(() => paginationQuerySchema.parse({ page: 0 })).toThrow();
    expect(() => paginationQuerySchema.parse({ pageSize: 101 })).toThrow();
  });

  it('computes pagination offset and metadata accurately', () => {
    expect(getPaginationOffset(1, 20)).toBe(0);
    expect(getPaginationOffset(3, 25)).toBe(50);
    expect(buildPaginationMeta(1, 20, 0)).toEqual({
      page: 1,
      pageSize: 20,
      total: 0,
      totalPages: 0,
    });
    expect(buildPaginationMeta(2, 20, 41)).toEqual({
      page: 2,
      pageSize: 20,
      total: 41,
      totalPages: 3,
    });
  });

  it('validates paginated responses with arbitrary item schemas', () => {
    const schema = paginatedResponseSchema(z.object({ id: z.string() }));
    const result = schema.parse({
      items: [{ id: 'a' }],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
    });
    expect(result.items).toHaveLength(1);
  });

  it('validates permission string format', () => {
    expect(permissionSchema.safeParse('hr.staff.read').success).toBe(true);
    expect(permissionSchema.safeParse('auth.roles.manage').success).toBe(true);
    expect(permissionSchema.safeParse('HR.STAFF.READ').success).toBe(false);
    expect(permissionSchema.safeParse('singleword').success).toBe(false);
    expect(permissionSchema.safeParse('hr..read').success).toBe(false);
  });

  it('validates health responses', () => {
    const result = healthResponseSchema.parse({
      status: 'ok',
      timestamp: '2026-12-28T20:00:00.000Z',
      database: 'up',
    });
    expect(result.status).toBe('ok');
  });

  it('defines a closed permission catalogue and consistent starting role subsets', () => {
    expect(PERMISSION_CATALOG.map((item) => item.key)).toEqual([...ALL_PERMISSIONS]);
    for (const perm of ALL_PERMISSIONS) {
      expect(knownPermissionSchema.safeParse(perm).success).toBe(true);
    }
    expect(knownPermissionSchema.safeParse('custom.typed.permission').success).toBe(false);

    const bySlug = new Map(STARTING_ROLE_DEFINITIONS.map((role) => [role.slug, role]));
    const admin = bySlug.get(STARTING_ROLE_SLUGS.ADMIN)!;
    const hr = bySlug.get(STARTING_ROLE_SLUGS.HR)!;
    const branchManager = bySlug.get(STARTING_ROLE_SLUGS.BRANCH_MANAGER)!;
    const staff = bySlug.get(STARTING_ROLE_SLUGS.STAFF)!;

    expect(admin.permissions).toEqual([...ALL_PERMISSIONS]);
    expect(hr.permissions).toContain(HR_PERMISSIONS.STAFF_SENSITIVE_READ);
    expect(hr.permissions).not.toContain(PLATFORM_PERMISSIONS.BRANCHES_MANAGE);
    expect(branchManager.permissions).not.toContain(PLATFORM_PERMISSIONS.AUDIT_LOGS_READ);
    expect(branchManager.permissions).not.toContain(HR_PERMISSIONS.STAFF_WRITE);
    expect(branchManager.permissions).not.toContain(HR_PERMISSIONS.STAFF_SENSITIVE_READ);
    expect(staff.permissions).toEqual([]);

    // HR must hold every permission of Branch Manager and Staff Member
    for (const perm of [...branchManager.permissions, ...staff.permissions]) {
      expect(hr.permissions).toContain(perm);
    }
  });

  it('parses auditLogQuerySchema strictly for globalOnly and whole-day to dates', () => {
    expect(auditLogQuerySchema.parse({ globalOnly: 'true' }).globalOnly).toBe(true);
    expect(auditLogQuerySchema.parse({ globalOnly: 'false' }).globalOnly).toBe(false);
    expect(auditLogQuerySchema.parse({ globalOnly: ' FALSE ' }).globalOnly).toBe(false);
    expect(auditLogQuerySchema.parse({ globalOnly: '' }).globalOnly).toBeUndefined();
    expect(auditLogQuerySchema.safeParse({ globalOnly: 'yes' }).success).toBe(false);
    expect(auditLogQuerySchema.safeParse({ globalOnly: '1' }).success).toBe(false);
    expect(auditLogQuerySchema.safeParse({ globalOnly: '0' }).success).toBe(false);

    // Whole-day `to` date converts to `< nextDay 00:00:00.000Z` (including month/year rollover)
    const toEndOfYear = parseAuditDateBound('2026-12-31', 'to');
    expect(toEndOfYear.mode).toBe('lt');
    expect(toEndOfYear.date.toISOString()).toBe('2027-01-01T00:00:00.000Z');

    // Same-day range is valid; inverted range is rejected
    expect(
      auditLogQuerySchema.safeParse({ from: '2026-06-15', to: '2026-06-15' }).success,
    ).toBe(true);
    expect(
      auditLogQuerySchema.safeParse({ from: '2026-06-16', to: '2026-06-15' }).success,
    ).toBe(false);

    // Combining globalOnly=true with branchId is rejected, while globalOnly=false + branchId is allowed
    const branchId = '01950000-0000-7000-8000-000000000101';
    expect(
      auditLogQuerySchema.safeParse({ globalOnly: 'true', branchId }).success,
    ).toBe(false);
    expect(
      auditLogQuerySchema.safeParse({ globalOnly: 'false', branchId }).success,
    ).toBe(true);

    // Extreme date bounds outside PostgreSQL-safe year range (1970..9998) are rejected
    expect(auditLogQuerySchema.safeParse({ to: '9999-12-31' }).success).toBe(false);
    expect(auditLogQuerySchema.safeParse({ from: '0000-01-01T00:00:00Z' }).success).toBe(false);
    expect(auditLogQuerySchema.safeParse({ from: '1969-12-31' }).success).toBe(false);
    expect(auditLogQuerySchema.safeParse({ to: '9999-01-01T00:00:00Z' }).success).toBe(false);
    expect(
      auditLogQuerySchema.safeParse({ from: '1970-01-01', to: '9998-12-31' }).success,
    ).toBe(true);
  });
});
