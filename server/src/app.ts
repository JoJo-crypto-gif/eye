import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { createHrBranchStaffService, hrModulePlugin } from './modules/hr/index.js';
import {
  auditRoutesPlugin,
  createAuditLogQueryService,
  createAuditService,
} from './platform/audit/index.js';
import {
  authRoutesPlugin,
  createCsrfPreHandler,
  createPlatformUserService,
  createRateLimiter,
  createRoleService,
  mfaRoutesPlugin,
  registerAuthContext,
  registerSessionResolver,
  roleRoutesPlugin,
  type AuthTransactionTestHooks,
} from './platform/auth/index.js';
import { branchRoutesPlugin, createBranchService } from './platform/branches/index.js';
import type { AppConfig, TrustProxyConfig } from './platform/config/index.js';
import type { PlatformDb } from './platform/db/index.js';
import { createEmailService, type EmailService } from './platform/email/index.js';
import {
  buildLoggerOptions,
  createNullBytePreHandler,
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
  db?: PlatformDb;
  emailService?: EmailService;
  now?: () => Date;
  authTestHooks?: AuthTransactionTestHooks;
};

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config, checkDatabaseHealth, db, emailService, now, authTestHooks } = options;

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
  registerAuthContext(app);

  // 3. PostgreSQL session resolution (onRequest — runs before preValidation CSRF guard)
  if (db) {
    registerSessionResolver(app, { db, config, now });
  }

  const allowedOrigins = buildCsrfAllowedOrigins(config);

  // 4. Central CSRF enforcement (preValidation — runs after onRequest session resolution
  //    and body parsing, before Zod validation and route preHandlers, inherited by all
  //    subsequently registered child feature plugins).
  app.addHook(
    'preValidation',
    createCsrfPreHandler({
      allowedOrigins,
      csrfSecret: config.CSRF_SECRET,
    }),
  );

  // 5. Central NUL-character rejection (preValidation — runs on all routes after CSRF
  //    and before Zod validation or database queries so PostgreSQL UTF-8 0x00 errors
  //    never surface as 500s).
  app.addHook('preValidation', createNullBytePreHandler());

  // 6. Central no-store caching policy for all /api/v1/* endpoints other than /api/v1/health
  //    so staff PII, role assignments, passkey lists, and CSRF tokens are never cached on
  //    shared clinic workstations or intermediate proxies.
  app.addHook('onSend', async (request, reply, payload) => {
    const pathname = request.url.split('?', 1)[0] ?? '';
    if (pathname.startsWith('/api/v1/') && pathname !== '/api/v1/health') {
      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');
    }
    return payload;
  });

  registerErrorHandlers(app);

  await app.register(healthPlugin, { checkDatabaseHealth });

  if (db) {
    const auditService = createAuditService(db);
    const rateLimiter = createRateLimiter(db);
    const resolvedEmailService = emailService ?? createEmailService(config);

    await app.register(authRoutesPlugin, {
      db,
      config,
      auditService,
      rateLimiter,
      emailService: resolvedEmailService,
      now,
      testHooks: authTestHooks,
    });

    await app.register(mfaRoutesPlugin, {
      db,
      config,
      auditService,
      rateLimiter,
      allowedOrigins,
      now,
      testHooks: authTestHooks,
    });

    const hrBranchStaffService = createHrBranchStaffService(db);
    const branchService = createBranchService(db, auditService, hrBranchStaffService, now);
    await app.register(branchRoutesPlugin, { branchService });

    const auditLogQueryService = createAuditLogQueryService({ db, branchService });
    await app.register(auditRoutesPlugin, { auditLogQueryService });

    const roleService = createRoleService({
      db,
      auditService,
      branchService,
      targetStaffLookup: hrBranchStaffService,
      now,
    });
    await app.register(roleRoutesPlugin, { roleService });

    const platformUserService = createPlatformUserService(db, auditService, {
      emailService: resolvedEmailService,
      appOrigin: config.APP_ORIGIN,
    });
    await app.register(hrModulePlugin, {
      db,
      auditService,
      branchService,
      platformUserService,
      rateLimiter,
      reauthWindowMs: config.REAUTH_WINDOW_MS,
      now,
    });
  }

  return app;
}
