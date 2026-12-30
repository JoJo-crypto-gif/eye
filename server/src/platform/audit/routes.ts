import {
  auditLogListResponseSchema,
  auditLogQuerySchema,
  PLATFORM_PERMISSIONS,
} from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { requirePermission } from '../auth/guards.js';
import type { AuditLogQueryService } from './query-service.js';

export type AuditRoutesPluginOptions = {
  auditLogQueryService: AuditLogQueryService;
};

/**
 * Read-only audit log query routes under `/api/v1/audit-logs`.
 * Audit logs are strictly append-only; no write or delete routes are exposed.
 */
export const auditRoutesPlugin: FastifyPluginAsync<AuditRoutesPluginOptions> = async (
  app,
  options,
) => {
  const { auditLogQueryService } = options;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/audit-logs',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUDIT_LOGS_READ, 'any'),
      schema: {
        querystring: auditLogQuerySchema,
        response: {
          200: auditLogListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await auditLogQueryService.listAuditLogs(request.principal!, request.query);
      reply.header('Cache-Control', 'no-store');
      return reply.status(200).send(result);
    },
  );
};
