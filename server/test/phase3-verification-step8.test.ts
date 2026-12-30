import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_ROLE_SLUG, HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import {
  createSession,
  CSRF_HEADER_NAME,
  generateCsrfToken,
  getSessionCookieName,
  hashPassword,
} from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';
import {
  assertTestDatabaseUrl,
  auditLogs,
  branches,
  createDatabase,
  rolePermissions,
  roles,
  runMigrations,
  userRoles,
  users,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';
import { createDevCaptureEmailService } from '../src/platform/email/index.js';

const TEST_APP_DATABASE_URL = assertTestDatabaseUrl(
  process.env.TEST_DATABASE_URL ??
    'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
  'TEST_DATABASE_URL',
);
const TEST_MIGRATION_DATABASE_URL = assertTestDatabaseUrl(
  process.env.TEST_MIGRATION_DATABASE_URL ??
    'postgres://eye_clinic:eye_clinic_dev@127.0.0.1:5433/eye_clinic_test',
  'TEST_MIGRATION_DATABASE_URL',
);

const TEST_ORIGIN = 'http://localhost:5173';
const TEST_CSRF_SECRET = 'phase3-step8-verification-csrf-secret-value-at-least-32-chars';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SRC_DIR = path.resolve(TEST_DIR, '../src');
const MIGRATION_0006_PATH = path.resolve(TEST_DIR, '../drizzle/0006_seed_starting_roles.sql');

function makeConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_DATABASE_URL,
    CORS_ORIGIN: TEST_ORIGIN,
    APP_ORIGIN: TEST_ORIGIN,
    COOKIE_SECURE: 'false',
    CSRF_SECRET: TEST_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Expected Set-Cookie header');
  return raw.split(';', 1)[0]!;
}

async function seedStartingRoles(ownerDb: Database<PlatformSchema>): Promise<void> {
  const rawSql = await fs.readFile(MIGRATION_0006_PATH, 'utf8');
  const statements = rawSql
    .split('--> statement-breakpoint')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const stmt of statements) {
    await ownerDb.pool.query(stmt);
  }
}

async function waitForPostgresLockWaiter(
  ownerDb: Database<PlatformSchema>,
  expectedWaiters = 1,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const res = await ownerDb.pool.query<{ waiting_count: number }>(`
      SELECT count(*)::int AS waiting_count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND cardinality(pg_blocking_pids(pid)) > 0
    `);
    if ((res.rows[0]?.waiting_count ?? 0) >= expectedWaiters) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(
    `Expected at least ${expectedWaiters} PostgreSQL lock waiter(s), but none blocked on the lock`,
  );
}

async function collectTsFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTsFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Instruments a pg.Pool once so we can count exact PostgreSQL queries executed during
 * any async callback (including both `pool.query(...)` and `client.query(...)` in tx)
 * without double-counting reused pooled clients.
 */
function createPoolQueryCounter(pool: Pool) {
  let activeCounter: { count: number; queries: string[] } | null = null;
  const wrappedClients = new WeakSet<object>();
  const origConnect = pool.connect.bind(pool);

  const wrapClient = (client: { query: (...args: unknown[]) => unknown }) => {
    if (wrappedClients.has(client)) return;
    wrappedClients.add(client);
    const origQuery = client.query.bind(client);
    client.query = (...args: unknown[]) => {
      if (activeCounter) {
        const first = args[0];
        const sqlText =
          typeof first === 'string'
            ? first
            : typeof first === 'object' && first !== null && 'text' in first
              ? String((first as { text: unknown }).text)
              : 'unknown';
        activeCounter.count += 1;
        activeCounter.queries.push(sqlText);
      }
      return origQuery(...args);
    };
  };

  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect = (
    ...args: unknown[]
  ) => {
    if (typeof args[0] === 'function') {
      const cb = args[0] as (err: unknown, client: unknown, done: unknown) => void;
      return (origConnect as (cb: typeof cb) => unknown)((err, client, done) => {
        if (!err && client && typeof client === 'object') {
          wrapClient(client as { query: (...a: unknown[]) => unknown });
        }
        cb(err, client, done);
      });
    }
    const promise = (origConnect as () => Promise<unknown>)();
    return promise.then((client) => {
      if (client && typeof client === 'object') {
        wrapClient(client as { query: (...a: unknown[]) => unknown });
      }
      return client;
    });
  };

  return {
    async measure<T>(fn: () => Promise<T>): Promise<{ result: T; count: number; queries: string[] }> {
      const bucket = { count: 0, queries: [] as string[] };
      activeCounter = bucket;
      try {
        const result = await fn();
        return { result, count: bucket.count, queries: bucket.queries };
      } finally {
        activeCounter = null;
      }
    },
    restore() {
      activeCounter = null;
      (pool as unknown as { connect: typeof origConnect }).connect = origConnect;
    },
  };
}

type SignedInActor = {
  userId: string;
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Phase 3 Step 8: cross-endpoint security, no-store, live-actor, no-N+1, and boundary verification', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let passwordHash: string;

  async function setupApp(): Promise<FastifyInstance> {
    const config = makeConfig();
    const app = await buildApp({
      config,
      checkDatabaseHealth: async () => true,
      db: appDb.db,
      emailService: createDevCaptureEmailService({
        nodeEnv: 'test',
        from: config.EMAIL_FROM,
      }),
    });
    appToClose = app;
    return app;
  }

  async function getRoleBySlug(slug: string) {
    const [row] = await appDb.db.select().from(roles).where(eq(roles.slug, slug)).limit(1);
    if (!row) throw new Error(`Missing role ${slug}`);
    return row;
  }

  async function createAndSignIn(
    app: FastifyInstance,
    email: string,
    assignments: Array<{ roleSlug: string; branchId: string | null }>,
  ): Promise<SignedInActor> {
    const [user] = await appDb.db
      .insert(users)
      .values({ email, passwordHash, isActive: true })
      .returning();

    for (const assignment of assignments) {
      const role = await getRoleBySlug(assignment.roleSlug);
      await appDb.db.insert(userRoles).values({
        userId: user!.id,
        roleId: role.id,
        branchId: assignment.branchId,
      });
    }

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email, password: STRONG_PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = extractCookiePair(loginRes.headers['set-cookie']);
    const csrfToken = loginRes.json().csrfToken as string;

    return {
      userId: user!.id,
      cookie,
      csrfToken,
      writeHeaders: {
        origin: TEST_ORIGIN,
        cookie,
        [CSRF_HEADER_NAME]: csrfToken,
      },
    };
  }

  beforeAll(async () => {
    await runMigrations(TEST_MIGRATION_DATABASE_URL);
    passwordHash = await hashPassword(STRONG_PASSWORD);
    appDb = createDatabase(
      {
        DATABASE_URL: TEST_APP_DATABASE_URL,
        DB_POOL_MAX: 8,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
    ownerDb = createDatabase(
      {
        DATABASE_URL: TEST_MIGRATION_DATABASE_URL,
        DB_POOL_MAX: 4,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
  }, 30_000);

  afterAll(async () => {
    await appDb.close();
    await ownerDb.close();
  });

  beforeEach(async () => {
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, webauthn_challenges, user_passkeys, user_recovery_codes, user_totp, auth_tokens, rate_limit_buckets, audit_logs, sessions, user_roles, role_permissions, roles, users, branches RESTART IDENTITY CASCADE`,
    );
    await seedStartingRoles(ownerDb);
  });

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  it('sets Cache-Control: no-store and Pragma: no-cache centrally on all /api/v1/* endpoints except /api/v1/health', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const [staffRow] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'EMP-CACHE',
        firstName: 'Cache',
        lastName: 'Check',
        jobTitle: 'Optometrist',
        isActive: true,
      })
      .returning();
    const hrRole = await getRoleBySlug('hr');

    // /api/v1/health is intentionally excluded from forced no-store
    const healthRes = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.headers['cache-control']).not.toBe('no-store');

    // Login response carries CSRF token and MUST be no-store
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'admin@clinic.example', password: STRONG_PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.headers['cache-control']).toBe('no-store');
    expect(loginRes.headers['pragma']).toBe('no-cache');

    // Every sensitive Phase 2 & Phase 3 GET endpoint returns no-store + no-cache
    const sensitiveGets = [
      '/api/v1/auth/me',
      '/api/v1/auth/passkeys',
      '/api/v1/auth/mfa/recovery-codes/status',
      '/api/v1/permissions',
      '/api/v1/branches',
      `/api/v1/branches/${branchA!.id}`,
      '/api/v1/staff',
      `/api/v1/staff/${staffRow!.id}`,
      '/api/v1/roles',
      `/api/v1/roles/${hrRole.id}`,
      `/api/v1/users/${admin.userId}/roles`,
      '/api/v1/audit-logs',
    ];

    for (const url of sensitiveGets) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { cookie: admin.cookie },
      });
      expect(res.statusCode, `Expected 200 for ${url}`).toBe(200);
      expect(res.headers['cache-control'], `Missing no-store on ${url}`).toBe('no-store');
      expect(res.headers['pragma'], `Missing no-cache on ${url}`).toBe('no-cache');
    }

    // Even error responses (401) under /api/v1/* receive no-store
    const unauthRes = await app.inject({ method: 'GET', url: '/api/v1/staff' });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.headers['cache-control']).toBe('no-store');
  });

  it('enforces deny-by-default, MFA-pending 401, wrong-role 403, central CSRF 403, NUL-byte 400, and pagination caps across all 23 Phase 3 endpoints', async () => {
    const app = await setupApp();
    const [branchA, branchB] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
      ])
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const bmA = await createAndSignIn(app, 'bm-a@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const staffOnly = await createAndSignIn(app, 'staff-only@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);

    const [targetStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: staffOnly.userId,
        employeeCode: 'EMP-M1',
        firstName: 'Matrix',
        lastName: 'Target',
        email: 'staff-only@clinic.example',
        jobTitle: 'Receptionist',
        isActive: true,
      })
      .returning();

    const staffRole = await getRoleBySlug('staff');
    const [staffAssignment] = await appDb.db
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(eq(userRoles.userId, staffOnly.userId))
      .limit(1);

    // Create MFA-pending sessions (pending_challenge & pending_setup) for Admin
    const now = new Date();
    const pendingChallenge = await createSession(appDb.db, {
      userId: admin.userId,
      mfaStatus: 'pending_challenge',
      mfaVerifiedAt: null,
      ipAddress: '127.0.0.1',
      userAgent: 'pending-challenge-agent',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now,
    });
    const pendingSetup = await createSession(appDb.db, {
      userId: admin.userId,
      mfaStatus: 'pending_setup',
      mfaVerifiedAt: null,
      ipAddress: '127.0.0.1',
      userAgent: 'pending-setup-agent',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now,
    });

    const makeSessionHeaders = (rawToken: string, sessionId: string) => ({
      origin: TEST_ORIGIN,
      cookie: `${getSessionCookieName({ COOKIE_SECURE: false })}=${rawToken}`,
      [CSRF_HEADER_NAME]: generateCsrfToken(sessionId, TEST_CSRF_SECRET),
    });

    const pendingChallengeHeaders = makeSessionHeaders(
      pendingChallenge.rawToken,
      pendingChallenge.session.id,
    );
    const pendingSetupHeaders = makeSessionHeaders(pendingSetup.rawToken, pendingSetup.session.id);

    type Phase3RouteCase = {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      url: string;
      payload?: Record<string, unknown>;
      mutating: boolean;
      bmAllowed: boolean;
    };

    const allPhase3Routes: Phase3RouteCase[] = [
      // Branches (4)
      { method: 'GET', url: '/api/v1/branches', mutating: false, bmAllowed: true },
      { method: 'GET', url: `/api/v1/branches/${branchA!.id}`, mutating: false, bmAllowed: true },
      {
        method: 'POST',
        url: '/api/v1/branches',
        payload: { code: 'WEST', name: 'West Clinic' },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'PATCH',
        url: `/api/v1/branches/${branchA!.id}`,
        payload: { name: 'Main Clinic Renamed' },
        mutating: true,
        bmAllowed: false,
      },
      // Staff & Lifecycle (9)
      { method: 'GET', url: '/api/v1/staff', mutating: false, bmAllowed: true },
      { method: 'GET', url: `/api/v1/staff/${targetStaff!.id}`, mutating: false, bmAllowed: true },
      {
        method: 'POST',
        url: '/api/v1/staff',
        payload: {
          branchId: branchA!.id,
          employeeCode: 'EMP-NEW',
          firstName: 'New',
          lastName: 'Staff',
          jobTitle: 'Nurse',
        },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'PATCH',
        url: `/api/v1/staff/${targetStaff!.id}`,
        payload: { jobTitle: 'Updated' },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'POST',
        url: `/api/v1/staff/${targetStaff!.id}/login`,
        payload: { email: 'newlogin@clinic.example' },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'POST',
        url: `/api/v1/staff/${targetStaff!.id}/login/resend-invite`,
        payload: {},
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'POST',
        url: `/api/v1/staff/${targetStaff!.id}/deactivate`,
        payload: {},
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'POST',
        url: `/api/v1/staff/${targetStaff!.id}/reactivate`,
        payload: {},
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'POST',
        url: `/api/v1/staff/${targetStaff!.id}/login/reset`,
        payload: { email: 'reset@clinic.example' },
        mutating: true,
        bmAllowed: false,
      },
      // Permissions & Roles (9)
      { method: 'GET', url: '/api/v1/permissions', mutating: false, bmAllowed: true },
      { method: 'GET', url: '/api/v1/roles', mutating: false, bmAllowed: true },
      { method: 'GET', url: `/api/v1/roles/${staffRole.id}`, mutating: false, bmAllowed: true },
      {
        method: 'POST',
        url: '/api/v1/roles',
        payload: { slug: 'temp_role', name: 'Temp Role', permissions: [] },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'PATCH',
        url: `/api/v1/roles/${staffRole.id}`,
        payload: { name: 'Edited Staff' },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'DELETE',
        url: `/api/v1/roles/${staffRole.id}`,
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'GET',
        url: `/api/v1/users/${staffOnly.userId}/roles`,
        mutating: false,
        bmAllowed: true,
      },
      {
        method: 'POST',
        url: `/api/v1/users/${staffOnly.userId}/roles`,
        payload: { roleId: staffRole.id, branchId: branchA!.id },
        mutating: true,
        bmAllowed: false,
      },
      {
        method: 'DELETE',
        url: `/api/v1/users/${staffOnly.userId}/roles/${staffAssignment!.id}`,
        mutating: true,
        bmAllowed: false,
      },
      // Audit Log (1)
      { method: 'GET', url: '/api/v1/audit-logs', mutating: false, bmAllowed: false },
    ];

    expect(allPhase3Routes).toHaveLength(23);

    for (const route of allPhase3Routes) {
      // 1. Anonymous caller -> 401 (with trusted origin for mutating so CSRF passes and auth refuses)
      const anonRes = await app.inject({
        method: route.method,
        url: route.url,
        headers: route.mutating ? { origin: TEST_ORIGIN } : {},
        payload: route.payload,
      });
      expect(anonRes.statusCode, `Anonymous ${route.method} ${route.url}`).toBe(401);

      // 2. pending_challenge and pending_setup sessions -> 401
      const challRes = await app.inject({
        method: route.method,
        url: route.url,
        headers: pendingChallengeHeaders,
        payload: route.payload,
      });
      expect(challRes.statusCode, `pending_challenge ${route.method} ${route.url}`).toBe(401);

      const setupRes = await app.inject({
        method: route.method,
        url: route.url,
        headers: pendingSetupHeaders,
        payload: route.payload,
      });
      expect(setupRes.statusCode, `pending_setup ${route.method} ${route.url}`).toBe(401);

      // 3. Plain `staff` role -> 403 on ALL 23 Phase 3 endpoints
      const staffRes = await app.inject({
        method: route.method,
        url: route.url,
        headers: route.mutating ? staffOnly.writeHeaders : { cookie: staffOnly.cookie },
        payload: route.payload,
      });
      expect(staffRes.statusCode, `staff ${route.method} ${route.url}`).toBe(403);

      // 4. `branch_manager` -> 403 on all writes and on /audit-logs
      if (!route.bmAllowed) {
        const bmRes = await app.inject({
          method: route.method,
          url: route.url,
          headers: route.mutating ? bmA.writeHeaders : { cookie: bmA.cookie },
          payload: route.payload,
        });
        expect(bmRes.statusCode, `branch_manager ${route.method} ${route.url}`).toBe(403);
      }

      // 5. Central CSRF checks on all 14 mutating endpoints:
      //    missing Origin/Referer (403), untrusted Origin (403), and missing CSRF token (403)
      if (route.mutating) {
        const noOriginRes = await app.inject({
          method: route.method,
          url: route.url,
          headers: { cookie: admin.cookie, [CSRF_HEADER_NAME]: admin.csrfToken },
          payload: route.payload,
        });
        expect(noOriginRes.statusCode, `No Origin ${route.method} ${route.url}`).toBe(403);

        const badOriginRes = await app.inject({
          method: route.method,
          url: route.url,
          headers: {
            origin: 'https://evil.example',
            cookie: admin.cookie,
            [CSRF_HEADER_NAME]: admin.csrfToken,
          },
          payload: route.payload,
        });
        expect(badOriginRes.statusCode, `Bad Origin ${route.method} ${route.url}`).toBe(403);

        const noCsrfRes = await app.inject({
          method: route.method,
          url: route.url,
          headers: { origin: TEST_ORIGIN, cookie: admin.cookie },
          payload: route.payload,
        });
        expect(noCsrfRes.statusCode, `Missing CSRF ${route.method} ${route.url}`).toBe(403);
      }
    }

    // 6. Cross-branch HR-A refused (403) reading Branch B resources
    for (const crossUrl of [
      `/api/v1/branches/${branchB!.id}`,
      `/api/v1/staff?branchId=${branchB!.id}`,
      `/api/v1/audit-logs?branchId=${branchB!.id}`,
    ]) {
      expect(
        (
          await app.inject({
            method: 'GET',
            url: crossUrl,
            headers: { cookie: hrA.cookie },
          })
        ).statusCode,
        `Cross-branch HR-A ${crossUrl}`,
      ).toBe(403);
    }

    // 7. Pagination caps (pageSize > 100 and page = 0) rejected 400 across all paginated lists
    for (const listPath of ['/api/v1/branches', '/api/v1/staff', '/api/v1/roles', '/api/v1/audit-logs']) {
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `${listPath}?pageSize=101`,
            headers: { cookie: admin.cookie },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `${listPath}?page=0`,
            headers: { cookie: admin.cookie },
          })
        ).statusCode,
      ).toBe(400);
    }

    // 8. NUL-byte rejection (400) on query and JSON body across Phase 3 endpoints
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?action=hr%00staff',
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/roles',
          headers: admin.writeHeaders,
          payload: { slug: 'bad_role', name: 'Bad\u0000Role', permissions: [] },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('re-verifies live actor active status and permissions inside transactions for createRole, updateRole, deleteRole, and assignUserRole', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const adminActor = await createAndSignIn(app, 'demoted.admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrActor = await createAndSignIn(app, 'disabled.hr@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const targetUser = await createAndSignIn(app, 'target.live@clinic.example', []);
    await appDb.db.insert(staff).values({
      branchId: branchA!.id,
      userId: targetUser.userId,
      employeeCode: 'EMP-LIVE',
      firstName: 'Live',
      lastName: 'Target',
      email: 'target.live@clinic.example',
      jobTitle: 'Receptionist',
      isActive: true,
    });

    const [customRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'live_custom', name: 'Live Custom', requireMfa: false })
      .returning();
    const staffRole = await getRoleBySlug('staff');

    // Part 1: Hold FOR UPDATE on admin role, strip adminActor's global admin role,
    // fire createRole, updateRole, deleteRole, and assignUserRole concurrently ->
    // ALL 4 block on roles(admin) FOR SHARE and return 403 once committed!
    const lockClient1 = await appDb.pool.connect();
    let adminOpsFinishedEarly = false;
    try {
      await lockClient1.query('BEGIN');
      await lockClient1.query("SELECT id FROM roles WHERE slug = 'admin' FOR UPDATE");
      await lockClient1.query('DELETE FROM user_roles WHERE user_id = $1', [adminActor.userId]);

      const pendingCreate = app
        .inject({
          method: 'POST',
          url: '/api/v1/roles',
          headers: adminActor.writeHeaders,
          payload: { slug: 'sneaky_role', name: 'Sneaky Role', permissions: [] },
        })
        .then((res) => {
          adminOpsFinishedEarly = true;
          return res;
        });

      const pendingUpdate = app
        .inject({
          method: 'PATCH',
          url: `/api/v1/roles/${customRole!.id}`,
          headers: adminActor.writeHeaders,
          payload: { name: 'Hijacked Role Name' },
        })
        .then((res) => {
          adminOpsFinishedEarly = true;
          return res;
        });

      const pendingDelete = app
        .inject({
          method: 'DELETE',
          url: `/api/v1/roles/${customRole!.id}`,
          headers: adminActor.writeHeaders,
        })
        .then((res) => {
          adminOpsFinishedEarly = true;
          return res;
        });

      const pendingAssign = app
        .inject({
          method: 'POST',
          url: `/api/v1/users/${targetUser.userId}/roles`,
          headers: adminActor.writeHeaders,
          payload: { roleId: staffRole.id, branchId: branchA!.id },
        })
        .then((res) => {
          adminOpsFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb, 4);
      expect(adminOpsFinishedEarly).toBe(false);

      await lockClient1.query('COMMIT');
      const [createRes, updateRes, deleteRes, assignRes] = await Promise.all([
        pendingCreate,
        pendingUpdate,
        pendingDelete,
        pendingAssign,
      ]);

      expect(createRes.statusCode).toBe(403);
      expect(updateRes.statusCode).toBe(403);
      expect(deleteRes.statusCode).toBe(403);
      expect(assignRes.statusCode).toBe(403);
    } finally {
      await lockClient1.query('ROLLBACK').catch(() => {});
      lockClient1.release();
    }

    // Verify ZERO mutations persisted
    const [untouchedRole] = await appDb.db
      .select()
      .from(roles)
      .where(eq(roles.id, customRole!.id));
    expect(untouchedRole?.name).toBe('Live Custom');
    expect(
      await appDb.db.select().from(roles).where(eq(roles.slug, 'sneaky_role')),
    ).toHaveLength(0);
    expect(
      await appDb.db.select().from(userRoles).where(eq(userRoles.userId, targetUser.userId)),
    ).toHaveLength(0);

    // Part 2: Non-Admin HR Manager disabled concurrently while calling assignUserRole ->
    // blocks on roles(admin) FOR SHARE, wakes up after commit, and returns 403!
    const lockClient2 = await appDb.pool.connect();
    let hrAssignFinishedEarly = false;
    try {
      await lockClient2.query('BEGIN');
      await lockClient2.query("SELECT id FROM roles WHERE slug = 'admin' FOR UPDATE");
      await lockClient2.query(
        'UPDATE users SET is_active = false, disabled_at = NOW() WHERE id = $1',
        [hrActor.userId],
      );

      const pendingHrAssign = app
        .inject({
          method: 'POST',
          url: `/api/v1/users/${targetUser.userId}/roles`,
          headers: hrActor.writeHeaders,
          payload: { roleId: staffRole.id, branchId: branchA!.id },
        })
        .then((res) => {
          hrAssignFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb, 1);
      expect(hrAssignFinishedEarly).toBe(false);

      await lockClient2.query('COMMIT');
      const hrAssignRes = await pendingHrAssign;
      expect(hrAssignRes.statusCode).toBe(403);
    } finally {
      await lockClient2.query('ROLLBACK').catch(() => {});
      lockClient2.release();
    }

    expect(
      await appDb.db.select().from(userRoles).where(eq(userRoles.userId, targetUser.userId)),
    ).toHaveLength(0);
  });

  it('executes O(1) constant SQL queries (no N+1) on /branches, /staff, /roles, /users/:userId/roles, and /audit-logs as row count grows', async () => {
    const app = await setupApp();
    const counter = createPoolQueryCounter(appDb.pool);

    try {
      const admin = await createAndSignIn(app, 'admin@clinic.example', [
        { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
      ]);
      const [targetUser] = await appDb.db
        .insert(users)
        .values({ email: 'multi-role-user@clinic.example', passwordHash, isActive: true })
        .returning();

      const seedBatch = async (startIndex: number, count: number) => {
        const createdBranches = await appDb.db
          .insert(branches)
          .values(
            Array.from({ length: count }, (_, idx) => ({
              code: `BR${startIndex + idx}`,
              name: `Clinic Branch ${startIndex + idx}`,
              isActive: true,
            })),
          )
          .returning();

        const createdUsers = await appDb.db
          .insert(users)
          .values(
            Array.from({ length: count }, (_, idx) => ({
              email: `staff-n1-${startIndex + idx}@clinic.example`,
              passwordHash: idx % 2 === 0 ? passwordHash : null,
              isActive: true,
            })),
          )
          .returning();

        await appDb.db.insert(staff).values(
          createdBranches.map((branch, idx) => ({
            branchId: branch.id,
            userId: createdUsers[idx]!.id,
            employeeCode: `EMP-N1-${startIndex + idx}`,
            firstName: 'Staff',
            lastName: `Member${startIndex + idx}`,
            email: `staff-n1-${startIndex + idx}@clinic.example`,
            jobTitle: 'Optometrist',
            isActive: true,
          })),
        );

        const createdRoles = await appDb.db
          .insert(roles)
          .values(
            Array.from({ length: count }, (_, idx) => ({
              slug: `custom_n1_${startIndex + idx}`,
              name: `Custom Role ${startIndex + idx}`,
              requireMfa: false,
            })),
          )
          .returning();

        await appDb.db.insert(rolePermissions).values(
          createdRoles.flatMap((role) => [
            { roleId: role.id, permission: PLATFORM_PERMISSIONS.BRANCHES_READ },
            { roleId: role.id, permission: HR_PERMISSIONS.STAFF_READ },
          ]),
        );

        await appDb.db.insert(userRoles).values(
          createdRoles.map((role, idx) => ({
            userId: targetUser!.id,
            roleId: role.id,
            branchId: createdBranches[idx]!.id,
          })),
        );

        // Seed branch transfer audit rows so batched transfer branch hydration runs on /audit-logs
        await appDb.db.insert(auditLogs).values(
          createdBranches.map((branch, idx) => {
            const nextBranch = createdBranches[(idx + 1) % createdBranches.length]!;
            return {
              actorUserId: admin.userId,
              branchId: nextBranch.id,
              action: 'hr.staff.updated',
              targetType: 'staff',
              outcome: 'success',
              metadata: {
                transferred: true,
                fromBranchId: branch.id,
                toBranchId: nextBranch.id,
              },
            };
          }),
        );
      };

      // Phase A: small dataset (N = 2)
      await seedBatch(1, 2);

      const endpoints = [
        { name: 'GET /branches', url: '/api/v1/branches?page=1&pageSize=20', listKey: 'items' as const },
        { name: 'GET /staff', url: '/api/v1/staff?page=1&pageSize=20', listKey: 'items' as const },
        { name: 'GET /roles', url: '/api/v1/roles?page=1&pageSize=20', listKey: 'items' as const },
        {
          name: 'GET /users/:userId/roles',
          url: `/api/v1/users/${targetUser!.id}/roles`,
          listKey: 'assignments' as const,
        },
        {
          name: 'GET /audit-logs',
          url: '/api/v1/audit-logs?action=hr.staff.updated&page=1&pageSize=20',
          listKey: 'items' as const,
        },
      ];

      const smallCounts = new Map<string, number>();
      for (const ep of endpoints) {
        const { result, count } = await counter.measure(() =>
          app.inject({ method: 'GET', url: ep.url, headers: { cookie: admin.cookie } }),
        );
        expect(result.statusCode, ep.name).toBe(200);
        const list = result.json()[ep.listKey] as unknown[];
        expect(list.length, `${ep.name} small dataset`).toBeGreaterThanOrEqual(2);
        smallCounts.set(ep.name, count);
      }

      // Phase B: grow dataset by +10 rows (N >= 12) and assert IDENTICAL O(1) SQL query count!
      await seedBatch(3, 10);

      for (const ep of endpoints) {
        const { result, count } = await counter.measure(() =>
          app.inject({ method: 'GET', url: ep.url, headers: { cookie: admin.cookie } }),
        );
        expect(result.statusCode, ep.name).toBe(200);
        const list = result.json()[ep.listKey] as unknown[];
        expect(list.length, `${ep.name} large dataset`).toBeGreaterThanOrEqual(12);
        expect(count, `N+1 detected on ${ep.name}`).toBe(smallCounts.get(ep.name));
        // Tight upper bound covering session resolution + COUNT + SELECT + optional single batch hydration
        expect(count, `Excessive SQL count on ${ep.name}`).toBeLessThanOrEqual(9);
      }
    } finally {
      counter.restore();
    }
  });

  it('enforces module table boundaries statically and confirms eye_clinic_app DB grants across all migrations 0000-0009', async () => {
    // 1. Static module-boundary check:
    //    - Runtime HR files (`server/src/modules/hr/*` excluding DDL `schema.ts`) MUST NEVER
    //      import platform DB table schemas or table symbols (they call platform service interfaces only)
    //    - `server/src/modules/hr/schema.ts` is purely DDL (FK references only, zero DB queries)
    //    - `server/src/platform/*` MUST NEVER import `modules/hr/schema` or query `staff`
    //    (`server/src/app.ts` is the composition root wiring module service interfaces)
    const hrFiles = await collectTsFiles(path.join(SERVER_SRC_DIR, 'modules/hr'));
    expect(hrFiles.length).toBeGreaterThan(0);

    const platformTableSymbols =
      /\b(users|sessions|roles|rolePermissions|userRoles|branches|auditLogs|authTokens|userTotp|userPasskeys|userRecoveryCodes|webauthnChallenges|rateLimitBuckets)\b/;

    for (const file of hrFiles) {
      const rel = path.relative(SERVER_SRC_DIR, file).replace(/\\/g, '/');
      const content = await fs.readFile(file, 'utf8');

      if (rel === 'modules/hr/schema.ts') {
        expect(/\.(select|insert|update|delete|execute)\s*\(/.test(content)).toBe(false);
        continue;
      }

      // Extract full `import ... from '...'` statements (including multi-line imports)
      const importMatches = [...content.matchAll(/import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)];
      for (const match of importMatches) {
        const specifiers = match[1] ?? '';
        const modulePath = match[2] ?? '';
        expect(
          /platform\/db\/schema/.test(modulePath),
          `HR runtime file ${rel} must not import platform/db/schema`,
        ).toBe(false);
        expect(
          platformTableSymbols.test(specifiers),
          `HR runtime file ${rel} must not import platform table symbols (${specifiers.trim()})`,
        ).toBe(false);
      }
    }

    const platformFiles = await collectTsFiles(path.join(SERVER_SRC_DIR, 'platform'));
    expect(platformFiles.length).toBeGreaterThan(0);
    for (const file of platformFiles) {
      const rel = path.relative(SERVER_SRC_DIR, file).replace(/\\/g, '/');
      const content = await fs.readFile(file, 'utf8');
      expect(
        /modules\/hr\/schema/.test(content),
        `Platform file ${rel} must not import modules/hr/schema`,
      ).toBe(false);
    }

    // 2. Verify PostgreSQL table privileges for eye_clinic_app across all 14 tables
    const tablesRes = await ownerDb.pool.query<{ tablename: string }>(
      `SELECT tablename
       FROM pg_tables
       WHERE schemaname = 'public'
       ORDER BY tablename`,
    );
    const tableNames = tablesRes.rows.map((row) => row.tablename);
    expect(tableNames).toEqual(
      expect.arrayContaining([
        'audit_logs',
        'auth_tokens',
        'branches',
        'rate_limit_buckets',
        'role_permissions',
        'roles',
        'sessions',
        'staff',
        'user_passkeys',
        'user_recovery_codes',
        'user_roles',
        'user_totp',
        'users',
        'webauthn_challenges',
      ]),
    );

    const privRes = await ownerDb.pool.query<{
      table_name: string;
      privilege_type: string;
    }>(
      `SELECT table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = 'eye_clinic_app' AND table_schema = 'public'`,
    );

    const privsByTable = new Map<string, Set<string>>();
    for (const row of privRes.rows) {
      let set = privsByTable.get(row.table_name);
      if (!set) {
        set = new Set();
        privsByTable.set(row.table_name, set);
      }
      set.add(row.privilege_type);
    }

    for (const table of tableNames) {
      const privs = privsByTable.get(table) ?? new Set<string>();
      expect(privs.has('SELECT'), `eye_clinic_app missing SELECT on ${table}`).toBe(true);
      expect(privs.has('INSERT'), `eye_clinic_app missing INSERT on ${table}`).toBe(true);
    }

    // audit_logs MUST be strictly append-only (SELECT + INSERT only; ZERO UPDATE/DELETE/TRUNCATE)
    const auditPrivs = privsByTable.get('audit_logs') ?? new Set<string>();
    expect(auditPrivs.has('UPDATE')).toBe(false);
    expect(auditPrivs.has('DELETE')).toBe(false);
    expect(auditPrivs.has('TRUNCATE')).toBe(false);
  });
});
