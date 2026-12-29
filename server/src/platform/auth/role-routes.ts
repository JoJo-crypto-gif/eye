import {
  PERMISSION_CATALOG,
  permissionsCatalogResponseSchema,
  PLATFORM_PERMISSIONS,
} from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { requirePermission } from './guards.js';

export const roleRoutesPlugin: FastifyPluginAsync = async (app) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // Code-defined permission catalogue (roles may only pick from this list).
  typedApp.get(
    '/api/v1/permissions',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUTH_ROLES_READ, 'any'),
      schema: {
        response: {
          200: permissionsCatalogResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      return reply.status(200).send({
        permissions: [...PERMISSION_CATALOG],
      });
    },
  );
};
