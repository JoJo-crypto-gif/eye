import { healthResponseSchema } from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';

export type HealthPluginOptions = {
  checkDatabaseHealth: () => Promise<boolean>;
};

export const healthPlugin: FastifyPluginAsync<HealthPluginOptions> = async (app, options) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/health',
    {
      schema: {
        response: {
          200: healthResponseSchema,
          503: healthResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      const dbUp = await options.checkDatabaseHealth();
      const payload = {
        status: dbUp ? ('ok' as const) : ('degraded' as const),
        timestamp: new Date().toISOString(),
        database: dbUp ? ('up' as const) : ('down' as const),
      };
      return reply.status(dbUp ? 200 : 503).send(payload);
    },
  );
};
