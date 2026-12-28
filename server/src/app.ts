import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { AppConfig } from './platform/config/index.js';
import { registerAuthContext } from './platform/auth/index.js';
import {
  buildLoggerOptions,
  healthPlugin,
  registerErrorHandlers,
} from './platform/http/index.js';

export type BuildAppOptions = {
  config: AppConfig;
  checkDatabaseHealth: () => Promise<boolean>;
};

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config, checkDatabaseHealth } = options;

  const app = Fastify({
    logger: buildLoggerOptions(config),
    requestTimeout: config.REQUEST_TIMEOUT_MS,
    connectionTimeout: config.CONNECTION_TIMEOUT_MS,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, {
    contentSecurityPolicy: config.NODE_ENV === 'production',
  });

  await app.register(cors, {
    origin: config.CORS_ORIGIN,
    credentials: true,
  });

  await app.register(cookie);

  registerAuthContext(app);
  registerErrorHandlers(app);

  await app.register(healthPlugin, { checkDatabaseHealth });

  return app;
}
