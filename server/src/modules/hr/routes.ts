import {
  createStaffLoginRequestSchema,
  createStaffRequestSchema,
  createStaffResponseSchema,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  staffListQuerySchema,
  staffListResponseSchema,
  staffLoginInviteResponseSchema,
  staffSchema,
  updateStaffRequestSchema,
} from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../../platform/auth/guards.js';
import type { StaffService } from './staff-service.js';

const staffIdParamsSchema = z.object({
  staffId: z.string().uuid(),
});

function getUserAgent(header: string | string[] | undefined): string | null {
  return typeof header === 'string' && header.length > 0 ? header : null;
}

export type HrRoutesOptions = {
  staffService: StaffService;
};

export const hrRoutesPlugin: FastifyPluginAsync<HrRoutesOptions> = async (app, options) => {
  const { staffService } = options;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/staff',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_READ, 'any'),
      schema: {
        querystring: staffListQuerySchema,
        response: {
          200: staffListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.listStaff(request.principal!, request.query);
      return reply.status(200).send(result);
    },
  );

  typedApp.get(
    '/api/v1/staff/:staffId',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_READ, 'any'),
      schema: {
        params: staffIdParamsSchema,
        response: {
          200: staffSchema,
        },
      },
    },
    async (request, reply) => {
      const record = await staffService.getStaffById(request.principal!, request.params.staffId);
      return reply.status(200).send(record);
    },
  );

  typedApp.post(
    '/api/v1/staff',
    {
      preHandler: requirePermission(
        HR_PERMISSIONS.STAFF_WRITE,
        (request) => (request.body as { branchId?: string } | undefined)?.branchId,
      ),
      schema: {
        body: createStaffRequestSchema,
        response: {
          201: createStaffResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const created = await staffService.createStaff(request.principal!, request.body, {
        ipAddress: request.ip,
        userAgent: getUserAgent(request.headers['user-agent']),
        requestId: request.id,
      });
      return reply.status(201).send(created);
    },
  );

  typedApp.patch(
    '/api/v1/staff/:staffId',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
      schema: {
        params: staffIdParamsSchema,
        body: updateStaffRequestSchema,
        response: {
          200: staffSchema,
        },
      },
    },
    async (request, reply) => {
      const updated = await staffService.updateStaff(
        request.principal!,
        request.params.staffId,
        request.body,
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(updated);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/login',
    {
      preHandler: [
        requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
        requirePermission(PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, 'any'),
      ],
      schema: {
        params: staffIdParamsSchema,
        body: createStaffLoginRequestSchema.optional(),
        response: {
          201: staffLoginInviteResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.createStaffLogin(
        request.principal!,
        request.params.staffId,
        request.body ?? {},
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(201).send(result);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/login/resend-invite',
    {
      preHandler: [
        requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
        requirePermission(PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, 'any'),
      ],
      schema: {
        params: staffIdParamsSchema,
        response: {
          200: staffLoginInviteResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.resendStaffInvite(
        request.principal!,
        request.params.staffId,
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(result);
    },
  );
};
