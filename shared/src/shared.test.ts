import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  apiErrorEnvelopeSchema,
  buildPaginationMeta,
  getPaginationOffset,
  healthResponseSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
  permissionSchema,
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
});
