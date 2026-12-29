import {
  branchListQuerySchema,
  branchListResponseSchema,
  branchSchema,
  createBranchRequestSchema,
  PLATFORM_PERMISSIONS,
  updateBranchRequestSchema,
} from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireGlobalAdmin, requirePermission } from '../auth/guards.js';
import type { BranchService } from './service.js';

const branchIdParamsSchema = z.object({
  branchId: z.string().uuid(),
});

function getUserAgent(header: string | string[] | undefined): string | null {
  return typeof header === 'string' && header.length > 0 ? header : null;
}

export type BranchRoutesOptions = {
  branchService: BranchService;
};

export const branchRoutesPlugin: FastifyPluginAsync<BranchRoutesOptions> = async (app, options) => {
  const { branchService } = options;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/branches',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.BRANCHES_READ, 'any'),
      schema: {
        querystring: branchListQuerySchema,
        response: {
          200: branchListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await branchService.listBranches(request.principal!, request.query);
      return reply.status(200).send(result);
    },
  );

  typedApp.get(
    '/api/v1/branches/:branchId',
    {
      preHandler: requirePermission(
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        (request) => (request.params as { branchId?: string }).branchId,
      ),
      schema: {
        params: branchIdParamsSchema,
        response: {
          200: branchSchema,
        },
      },
    },
    async (request, reply) => {
      const branch = await branchService.getBranchById(request.principal!, request.params.branchId);
      return reply.status(200).send(branch);
    },
  );

  typedApp.post(
    '/api/v1/branches',
    {
      preHandler: [
        requireGlobalAdmin,
        requirePermission(PLATFORM_PERMISSIONS.BRANCHES_MANAGE, 'all'),
      ],
      schema: {
        body: createBranchRequestSchema,
        response: {
          201: branchSchema,
        },
      },
    },
    async (request, reply) => {
      const created = await branchService.createBranch(request.principal!, request.body, {
        ipAddress: request.ip,
        userAgent: getUserAgent(request.headers['user-agent']),
        requestId: request.id,
      });
      return reply.status(201).send(created);
    },
  );

  typedApp.patch(
    '/api/v1/branches/:branchId',
    {
      preHandler: [
        requireGlobalAdmin,
        requirePermission(PLATFORM_PERMISSIONS.BRANCHES_MANAGE, 'all'),
      ],
      schema: {
        params: branchIdParamsSchema,
        body: updateBranchRequestSchema,
        response: {
          200: branchSchema,
        },
      },
    },
    async (request, reply) => {
      const updated = await branchService.updateBranch(
        request.principal!,
        request.params.branchId,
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
};
