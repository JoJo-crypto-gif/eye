import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { createCsrfPreHandler, registerAuthContext } from './platform/auth/index.js';
import type { AppConfig, TrustProxyConfig } from './platform/config/index.js';
import {
  buildLoggerOptions,
  healthPlugin,
  registerErrorHandlers,
} from './platform/http/index.js';

function toFastifyTrustProxy(
  config: TrustProxyConfig,
): boolean | string[] | ((address: string, hop: number) => boolean) {
  if (typeof config === 'number') {
    return (_address: string, hop: number) => hop < config;
  }
  return config;
}

function buildCsrfAllowedOrigins(config: AppConfig): string[] {
  const origins = [config.CORS_ORIGIN];
  if (config.CSRF_TRUST_APP_ORIGIN && !origins.includes(config.APP_ORIGIN)) {
    origins.push(config.APP_ORIGIN);
  }
  return origins;
}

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
    trustProxy: toFastifyTrustProxy(config.TRUST_PROXY),
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, {
    contentSecurityPolicy: config.NODE_ENV === 'production',
  });

  // CORS remains strictly configured to CORS_ORIGIN.
  await app.register(cors, {
    origin: config.CORS_ORIGIN,
    credentials: true,
  });

  // 1. Cookie parsing (onRequest)
  await app.register(cookie);

  // 2. Auth context decoration/reset (onRequest)
  //    Phase 2 Step 3 session resolution will register in onRequest directly after this,
  //    populating authSession only after PostgreSQL validation.
  registerAuthContext(app);

  // 3. Central CSRF enforcement (preValidation — runs after onRequest session resolution
  //    and body parsing, before Zod validation and route preHandlers, inherited by all
  //    subsequently registered child feature plugins).
  app.addHook(
    'preValidation',
    createCsrfPreHandler({
      allowedOrigins: buildCsrfAllowedOrigins(config),
      csrfSecret: config.CSRF_SECRET,
    }),
  );

  registerErrorHandlers(app);

  await app.register(healthPlugin, { checkDatabaseHealth });

  return app;
}
