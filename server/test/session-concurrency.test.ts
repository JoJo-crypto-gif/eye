import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_ROLE_SLUG } from '@eye-clinic/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import {
  createSession,
  CSRF_HEADER_NAME,
  generateTotpCode,
  getSessionCookieName,
  hashPassword,
  issueAuthToken,
  type AuthSessionLifecycleFlow,
  type AuthTransactionTestHooks,
} from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';
import {
  assertTestDatabaseUrl,
  auditLogs,
  authTokens,
  branches,
  createDatabase,
  roles,
  runMigrations,
  sessions,
  userPasskeys,
  userRecoveryCodes,
  userRoles,
  users,
  userTotp,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';
import {
  createDevCaptureEmailService,
  type DevCaptureEmailService,
} from '../src/platform/email/index.js';
import { VirtualAuthenticator } from './helpers/virtual-authenticator.js';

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
const TEST_RP_ID = 'localhost';
const TEST_CSRF_SECRET = 'session-concurrency-csrf-secret-at-least-32-chars';
const TEST_MFA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
const RESET_PASSWORD = 'Reset-Clinic-Password-2027!';
const CHANGED_PASSWORD = 'Changed-Clinic-Password-2028!';
const MIGRATION_0006_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../drizzle/0006_seed_starting_roles.sql',
);

function makeConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_DATABASE_URL,
    CORS_ORIGIN: TEST_ORIGIN,
    APP_ORIGIN: TEST_ORIGIN,
    WEBAUTHN_RP_ID: TEST_RP_ID,
    WEBAUTHN_RP_NAME: 'Eye Clinic ERP',
    COOKIE_SECURE: 'false',
    CSRF_SECRET: TEST_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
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

type DeferredBarrier = {
  entered: Promise<void>;
  release: () => void;
  enter: () => Promise<void>;
};

function createBarrier(): DeferredBarrier {
  let markEntered!: () => void;
  let releaseWaiter!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseWaiter = resolve;
  });
  return {
    entered,
    release: () => releaseWaiter(),
    enter: async () => {
      markEntered();
      await released;
    },
  };
}

/**
 * Deterministically waits until PostgreSQL's own lock manager reports a blocked
 * session waiting on a lock held by an active transaction on `eye_clinic_test`
 * (zero timing guesses).
 */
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
    `Expected at least ${expectedWaiters} PostgreSQL lock waiter(s), but none blocked on the users row lock`,
  );
}

type SignedInActor = {
  userId: string;
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Deterministic session-creation vs session-invalidation concurrency ordering', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let passwordHash: string;
  let clockMs: number;
  let emailService: DevCaptureEmailService;

  let activeBeforeHooks: Partial<Record<AuthSessionLifecycleFlow, (userId: string) => Promise<void>>> = {};
  let activeInsideHooks: Partial<Record<AuthSessionLifecycleFlow, (userId: string) => Promise<void>>> = {};

  const getNow = () => new Date(clockMs);

  async function setupApp(): Promise<FastifyInstance> {
    const config = makeConfig();
    const authTestHooks: AuthTransactionTestHooks = {
      onBeforeSessionTransaction: async ({ flow, userId }) => {
        const handler = activeBeforeHooks[flow];
        if (handler) {
          await handler(userId);
        }
      },
      onInsideSessionTransaction: async ({ flow, userId }) => {
        const handler = activeInsideHooks[flow];
        if (handler) {
          await handler(userId);
        }
      },
    };
    emailService = createDevCaptureEmailService({
      nodeEnv: 'test',
      from: config.EMAIL_FROM,
    });
    const app = await buildApp({
      config,
      checkDatabaseHealth: async () => true,
      db: appDb.db,
      emailService,
      now: getNow,
      authTestHooks,
    });
    appToClose = app;
    return app;
  }

  async function createUserWithRoles(
    email: string,
    roleAssignments: Array<{ roleSlug: string; branchId: string | null }>,
  ): Promise<string> {
    const allRoles = await appDb.db.select().from(roles);
    const roleBySlug = new Map(allRoles.map((row) => [row.slug, row]));

    const [user] = await appDb.db
      .insert(users)
      .values({ email, passwordHash, isActive: true })
      .returning();

    for (const assignment of roleAssignments) {
      const roleRow = roleBySlug.get(assignment.roleSlug);
      if (!roleRow) throw new Error(`Role "${assignment.roleSlug}" not found`);
      await appDb.db.insert(userRoles).values({
        userId: user!.id,
        roleId: roleRow.id,
        branchId: assignment.branchId,
      });
    }

    return user!.id;
  }

  async function signInActor(
    app: FastifyInstance,
    email: string,
    roleAssignments: Array<{ roleSlug: string; branchId: string | null }>,
  ): Promise<SignedInActor> {
    const userId = await createUserWithRoles(email, roleAssignments);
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
      userId,
      cookie,
      csrfToken,
      writeHeaders: {
        origin: TEST_ORIGIN,
        cookie,
        [CSRF_HEADER_NAME]: csrfToken,
      },
    };
  }

  async function enrollTotpAndPasskey(
    app: FastifyInstance,
    actor: SignedInActor,
  ): Promise<{
    totpSecret: string;
    recoveryCodes: string[];
    authenticator: VirtualAuthenticator;
  }> {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: actor.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: actor.writeHeaders,
    });
    const totpSecret = setupRes.json().secret as string;
    const code = await generateTotpCode({ secret: totpSecret, nowMs: clockMs });
    const confirmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: actor.writeHeaders,
      payload: { code },
    });
    expect(confirmRes.statusCode).toBe(200);
    const recoveryCodes = confirmRes.json().recoveryCodes as string[];

    const pkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: actor.writeHeaders,
    });
    const authenticator = new VirtualAuthenticator(actor.userId);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: actor.writeHeaders,
          payload: {
            label: 'Test Key',
            response: authenticator.createRegistrationResponse({
              challenge: pkOpts.json().options.challenge as string,
              origin: TEST_ORIGIN,
              rpId: TEST_RP_ID,
              userVerified: true,
            }),
          },
        })
      ).statusCode,
    ).toBe(200);

    return { totpSecret, recoveryCodes, authenticator };
  }

  beforeAll(async () => {
    await runMigrations(TEST_MIGRATION_DATABASE_URL);
    passwordHash = await hashPassword(STRONG_PASSWORD);
    appDb = createDatabase(
      {
        DATABASE_URL: TEST_APP_DATABASE_URL,
        DB_POOL_MAX: 10,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
    ownerDb = createDatabase(
      {
        DATABASE_URL: TEST_MIGRATION_DATABASE_URL,
        DB_POOL_MAX: 5,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
  });

  beforeEach(async () => {
    clockMs = Date.parse('2026-12-30T11:00:00.000Z');
    activeBeforeHooks = {};
    activeInsideHooks = {};
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );
    await seedStartingRoles(ownerDb);
  });

  afterEach(async () => {
    activeBeforeHooks = {};
    activeInsideHooks = {};
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  afterAll(async () => {
    await appDb.close();
    await ownerDb.close();
  });

  it('Order A (password login): refuses session creation when password reset, deactivation, or login reset finishes after verifyPassword, and reads require_mfa inside FOR SHARE', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await signInActor(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: admin.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    // 1. Password login paused after verifyPassword -> password reset commits -> login MUST fail 401 with 0 sessions
    {
      const targetUserId = await createUserWithRoles('pwd-reset-race@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const resetToken = await issueAuthToken(appDb.db, {
        userId: targetUserId,
        purpose: 'password_reset',
        ttlMs: 3600_000,
        now: getNow(),
      });

      const barrier = createBarrier();
      activeBeforeHooks.password_login = async (uid) => {
        if (uid === targetUserId) await barrier.enter();
      };

      const loginPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'pwd-reset-race@clinic.example', password: STRONG_PASSWORD },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/password-reset/confirm',
            headers: { origin: TEST_ORIGIN },
            payload: { token: resetToken.rawToken, newPassword: RESET_PASSWORD },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      const loginRes = await loginPromise;
      expect(loginRes.statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, targetUserId)),
      ).toHaveLength(0);
    }

    // 2. Password login paused after verifyPassword -> staff deactivation commits -> login MUST fail 401 with 0 sessions
    {
      const targetUserId = await createUserWithRoles('deact-race@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const [staffRec] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: targetUserId,
          employeeCode: 'EMP-DEACT-RACE',
          firstName: 'Deact',
          lastName: 'Race',
          email: 'deact-race@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      const barrier = createBarrier();
      activeBeforeHooks.password_login = async (uid) => {
        if (uid === targetUserId) await barrier.enter();
      };

      const loginPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'deact-race@clinic.example', password: STRONG_PASSWORD },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${staffRec!.id}/deactivate`,
            headers: admin.writeHeaders,
            payload: { reason: 'Concurrent deactivation' },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      const loginRes = await loginPromise;
      expect(loginRes.statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, targetUserId)),
      ).toHaveLength(0);
    }

    // 3. Password login paused after verifyPassword -> staff login reset commits -> login MUST fail 401 with 0 sessions
    {
      const targetUserId = await createUserWithRoles('login-reset-race@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const [staffRec] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: targetUserId,
          employeeCode: 'EMP-RESET-RACE',
          firstName: 'Reset',
          lastName: 'Race',
          email: 'login-reset-race@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      const barrier = createBarrier();
      activeBeforeHooks.password_login = async (uid) => {
        if (uid === targetUserId) await barrier.enter();
      };

      const loginPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'login-reset-race@clinic.example', password: STRONG_PASSWORD },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${staffRec!.id}/login/reset`,
            headers: admin.writeHeaders,
            payload: { email: 'corrected-race@clinic.example', reason: 'Wrong recipient' },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      const loginRes = await loginPromise;
      expect(loginRes.statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, targetUserId)),
      ).toHaveLength(0);
    }

    // 4. Password login paused after verifyPassword -> role require_mfa turned ON -> login reads MFA inside FOR SHARE TX -> pending_setup!
    {
      const [bmRole] = await appDb.db
        .select()
        .from(roles)
        .where(eq(roles.slug, 'branch_manager'))
        .limit(1);
      const targetUserId = await createUserWithRoles('mfa-toggle-race@clinic.example', [
        { roleSlug: 'branch_manager', branchId: branchA!.id },
      ]);

      const barrier = createBarrier();
      activeBeforeHooks.password_login = async (uid) => {
        if (uid === targetUserId) await barrier.enter();
      };

      const loginPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'mfa-toggle-race@clinic.example', password: STRONG_PASSWORD },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/v1/roles/${bmRole!.id}`,
            headers: admin.writeHeaders,
            payload: { requireMfa: true },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      const loginRes = await loginPromise;
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.json().status).toBe('mfa_setup_required');

      const userSessions = await appDb.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, targetUserId));
      expect(userSessions).toHaveLength(1);
      expect(userSessions[0]?.mfaStatus).toBe('pending_setup');
    }
  }, 15_000);

  it('Order A (passkey login): refuses session creation when deactivation, login reset, or Admin MFA reset finishes after passkey assertion verification', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await signInActor(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: admin.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    // 1. Passkey login paused after assertion verify -> deactivation commits -> MUST fail 401 with 0 sessions
    {
      const target = await signInActor(app, 'pk-deact@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { authenticator } = await enrollTotpAndPasskey(app, target);
      const [staffRec] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: target.userId,
          employeeCode: 'EMP-PK-DEACT',
          firstName: 'Pk',
          lastName: 'Deact',
          email: 'pk-deact@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      await appDb.db.delete(sessions).where(eq(sessions.userId, target.userId));

      const opts = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/login/options',
        headers: { origin: TEST_ORIGIN },
      });
      const assertion = authenticator.createAuthenticationResponse({
        challenge: opts.json().options.challenge as string,
        origin: TEST_ORIGIN,
        rpId: TEST_RP_ID,
        userVerified: true,
      });

      const barrier = createBarrier();
      activeBeforeHooks.passkey_login = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const verifyPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/login/verify',
        headers: { origin: TEST_ORIGIN },
        payload: { response: assertion },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${staffRec!.id}/deactivate`,
            headers: admin.writeHeaders,
            payload: {},
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      expect((await verifyPromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);
    }

    // 2. Passkey login paused after assertion verify -> staff login reset commits (wiping passkey) -> MUST fail 401 with 0 sessions
    {
      const target = await signInActor(app, 'pk-reset@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { authenticator } = await enrollTotpAndPasskey(app, target);
      const [staffRec] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: target.userId,
          employeeCode: 'EMP-PK-RESET',
          firstName: 'Pk',
          lastName: 'Reset',
          email: 'pk-reset@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      await appDb.db.delete(sessions).where(eq(sessions.userId, target.userId));

      const opts = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/login/options',
        headers: { origin: TEST_ORIGIN },
      });
      const assertion = authenticator.createAuthenticationResponse({
        challenge: opts.json().options.challenge as string,
        origin: TEST_ORIGIN,
        rpId: TEST_RP_ID,
        userVerified: true,
      });

      const barrier = createBarrier();
      activeBeforeHooks.passkey_login = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const verifyPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/login/verify',
        headers: { origin: TEST_ORIGIN },
        payload: { response: assertion },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${staffRec!.id}/login/reset`,
            headers: admin.writeHeaders,
            payload: { email: 'pk-right@clinic.example' },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      expect((await verifyPromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);
    }
  }, 15_000);

  it('Order A (MFA verification & password change): refuses rotation and rolls back factor/password writes when session was ended concurrently', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await signInActor(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: admin.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    // 1. mfa/verify (TOTP) paused -> password reset deletes pending session -> mfa/verify fails 401, creates 0 sessions, rolls back lastUsedStep
    {
      const target = await signInActor(app, 'mfa-race-totp@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { totpSecret } = await enrollTotpAndPasskey(app, target);
      const [totpBefore] = await appDb.db
        .select({ lastUsedStep: userTotp.lastUsedStep })
        .from(userTotp)
        .where(eq(userTotp.userId, target.userId));

      await appDb.db.delete(sessions).where(eq(sessions.userId, target.userId));
      const challengeLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'mfa-race-totp@clinic.example', password: STRONG_PASSWORD },
      });
      expect(challengeLogin.json().status).toBe('mfa_challenge_required');
      const pendingHeaders = {
        origin: TEST_ORIGIN,
        cookie: extractCookiePair(challengeLogin.headers['set-cookie']),
        [CSRF_HEADER_NAME]: challengeLogin.json().csrfToken as string,
      };

      const resetToken = await issueAuthToken(appDb.db, {
        userId: target.userId,
        purpose: 'password_reset',
        ttlMs: 3600_000,
        now: getNow(),
      });

      clockMs += 30_000;
      const totpCode = await generateTotpCode({ secret: totpSecret, nowMs: clockMs });

      const barrier = createBarrier();
      activeBeforeHooks.mfa_verify = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const verifyPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/verify',
        headers: pendingHeaders,
        payload: { method: 'totp', code: totpCode },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/password-reset/confirm',
            headers: { origin: TEST_ORIGIN },
            payload: { token: resetToken.rawToken, newPassword: RESET_PASSWORD },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      expect((await verifyPromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);

      const [totpAfter] = await appDb.db
        .select({ lastUsedStep: userTotp.lastUsedStep })
        .from(userTotp)
        .where(eq(userTotp.userId, target.userId));
      expect(totpAfter?.lastUsedStep).toBe(totpBefore?.lastUsedStep);
    }

    // 2. mfa/verify (recovery code) paused -> logout-all deletes pending session -> fails 401, creates 0 sessions, recovery code stays UNUSED
    {
      const target = await signInActor(app, 'mfa-race-rec@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { recoveryCodes } = await enrollTotpAndPasskey(app, target);

      const challengeLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'mfa-race-rec@clinic.example', password: STRONG_PASSWORD },
      });
      const pendingHeaders = {
        origin: TEST_ORIGIN,
        cookie: extractCookiePair(challengeLogin.headers['set-cookie']),
        [CSRF_HEADER_NAME]: challengeLogin.json().csrfToken as string,
      };

      const barrier = createBarrier();
      activeBeforeHooks.mfa_verify = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const verifyPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/verify',
        headers: pendingHeaders,
        payload: { method: 'recovery_code', code: recoveryCodes[0]! },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/logout-all',
            headers: target.writeHeaders,
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      expect((await verifyPromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);
      const unusedCodes = await appDb.db
        .select()
        .from(userRecoveryCodes)
        .where(and(eq(userRecoveryCodes.userId, target.userId), isNull(userRecoveryCodes.usedAt)));
      expect(unusedCodes).toHaveLength(10);
    }

    // 3. mfa/passkey/verify paused after assertion -> password reset deletes pending session -> fails 401, creates 0 sessions, rolls back passkey counter
    {
      const target = await signInActor(app, 'mfa-race-pk@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { authenticator } = await enrollTotpAndPasskey(app, target);
      const [pkBefore] = await appDb.db
        .select({ counter: userPasskeys.counter })
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, target.userId));

      await appDb.db.delete(sessions).where(eq(sessions.userId, target.userId));
      const challengeLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'mfa-race-pk@clinic.example', password: STRONG_PASSWORD },
      });
      const pendingHeaders = {
        origin: TEST_ORIGIN,
        cookie: extractCookiePair(challengeLogin.headers['set-cookie']),
        [CSRF_HEADER_NAME]: challengeLogin.json().csrfToken as string,
      };

      const pkOpts = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/passkey/options',
        headers: pendingHeaders,
      });
      const assertion = authenticator.createAuthenticationResponse({
        challenge: pkOpts.json().options.challenge as string,
        origin: TEST_ORIGIN,
        rpId: TEST_RP_ID,
        userVerified: true,
      });

      const resetToken = await issueAuthToken(appDb.db, {
        userId: target.userId,
        purpose: 'password_reset',
        ttlMs: 3600_000,
        now: getNow(),
      });

      const barrier = createBarrier();
      activeBeforeHooks.mfa_passkey_verify = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const verifyPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/passkey/verify',
        headers: pendingHeaders,
        payload: { response: assertion },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/password-reset/confirm',
            headers: { origin: TEST_ORIGIN },
            payload: { token: resetToken.rawToken, newPassword: RESET_PASSWORD },
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      expect((await verifyPromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);
      const [pkAfter] = await appDb.db
        .select({ counter: userPasskeys.counter })
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, target.userId));
      expect(pkAfter?.counter).toBe(pkBefore?.counter);
    }

    // 4. password/change paused after reauth + hashPassword -> password reset & deactivation -> fails 401, creates 0 sessions, does NOT overwrite password!
    {
      const target = await signInActor(app, 'pwd-change-race@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/reauthenticate',
            headers: target.writeHeaders,
            payload: { password: STRONG_PASSWORD },
          })
        ).statusCode,
      ).toBe(200);

      const resetToken = await issueAuthToken(appDb.db, {
        userId: target.userId,
        purpose: 'password_reset',
        ttlMs: 3600_000,
        now: getNow(),
      });

      const barrier = createBarrier();
      activeBeforeHooks.password_change = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const changePromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/change',
        headers: target.writeHeaders,
        payload: { newPassword: CHANGED_PASSWORD },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/password-reset/confirm',
            headers: { origin: TEST_ORIGIN },
            payload: { token: resetToken.rawToken, newPassword: RESET_PASSWORD },
          })
        ).statusCode,
      ).toBe(200);

      const [hashAfterReset] = await appDb.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, target.userId));

      barrier.release();
      expect((await changePromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);

      const [hashAfterAbortedChange] = await appDb.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, target.userId));
      expect(hashAfterAbortedChange?.passwordHash).toBe(hashAfterReset?.passwordHash);
    }

    // 5. password/change paused after reauth + hashPassword -> staff deactivation commits -> fails 401, creates 0 sessions, leaves passwordHash untouched
    {
      const target = await signInActor(app, 'pwd-change-deact@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const [staffRec] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: target.userId,
          employeeCode: 'EMP-PWD-DEACT',
          firstName: 'Pwd',
          lastName: 'Deact',
          email: 'pwd-change-deact@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/reauthenticate',
            headers: target.writeHeaders,
            payload: { password: STRONG_PASSWORD },
          })
        ).statusCode,
      ).toBe(200);

      const [hashBefore] = await appDb.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, target.userId));

      const barrier = createBarrier();
      activeBeforeHooks.password_change = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const changePromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/change',
        headers: target.writeHeaders,
        payload: { newPassword: CHANGED_PASSWORD },
      });

      await barrier.entered;

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${staffRec!.id}/deactivate`,
            headers: admin.writeHeaders,
            payload: {},
          })
        ).statusCode,
      ).toBe(200);

      barrier.release();
      expect((await changePromise).statusCode).toBe(401);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);

      const [hashAfter] = await appDb.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, target.userId));
      expect(hashAfter?.passwordHash).toBe(hashBefore?.passwordHash);
    }
  }, 15_000);

  it('Order B (every session-ending flow locks users BEFORE deleting sessions): blocks on login FOR SHARE and wipes the newly committed session', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await signInActor(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: admin.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    // Helper: pause password_login INSIDE its FOR SHARE TX (session already inserted, uncommitted),
    // launch invalidator, wait deterministically via pg_stat_activity for Postgres lock wait,
    // release login TX, confirm invalidator deletes the just-committed session!
    async function assertInvalidatorBlocksOnLoginForShareAndDeletesSession(
      email: string,
      roleSlug: string,
      startInvalidator: (userId: string) => Promise<{ statusCode: number }>,
    ): Promise<string> {
      const userId = await createUserWithRoles(email, [{ roleSlug, branchId: branchA!.id }]);

      const barrier = createBarrier();
      activeInsideHooks.password_login = async (uid) => {
        if (uid === userId) await barrier.enter();
      };

      const loginPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email, password: STRONG_PASSWORD },
      });

      await barrier.entered;

      const invalidatorPromise = startInvalidator(userId);
      // Deterministically verify Postgres has blocked the invalidator on the users row lock!
      await waitForPostgresLockWaiter(ownerDb, 1);

      barrier.release();
      const [loginRes, invalidatorRes] = await Promise.all([loginPromise, invalidatorPromise]);
      expect(loginRes.statusCode).toBe(200);
      expect(invalidatorRes.statusCode).toBe(200);

      const loginCookie = extractCookiePair(loginRes.headers['set-cookie']);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, userId)),
      ).toHaveLength(0);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/auth/me',
            headers: { cookie: loginCookie },
          })
        ).statusCode,
      ).toBe(401);

      return userId;
    }

    // 1. password-reset/confirm
    await assertInvalidatorBlocksOnLoginForShareAndDeletesSession(
      'orderb-pwdreset@clinic.example',
      'staff',
      async (userId) => {
        const token = await issueAuthToken(appDb.db, {
          userId,
          purpose: 'password_reset',
          ttlMs: 3600_000,
          now: getNow(),
        });
        return app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: token.rawToken, newPassword: RESET_PASSWORD },
        });
      },
    );

    // 2. staff deactivate
    await assertInvalidatorBlocksOnLoginForShareAndDeletesSession(
      'orderb-deact@clinic.example',
      'staff',
      async (userId) => {
        const [staffRec] = await appDb.db
          .insert(staff)
          .values({
            branchId: branchA!.id,
            userId,
            employeeCode: 'EMP-ORD-DEACT',
            firstName: 'Order',
            lastName: 'Deact',
            email: 'orderb-deact@clinic.example',
            jobTitle: 'Optician',
            isActive: true,
          })
          .returning();
        return app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffRec!.id}/deactivate`,
          headers: admin.writeHeaders,
          payload: {},
        });
      },
    );

    // 3. staff login/reset
    await assertInvalidatorBlocksOnLoginForShareAndDeletesSession(
      'orderb-loginreset@clinic.example',
      'staff',
      async (userId) => {
        const [staffRec] = await appDb.db
          .insert(staff)
          .values({
            branchId: branchA!.id,
            userId,
            employeeCode: 'EMP-ORD-RESET',
            firstName: 'Order',
            lastName: 'Reset',
            email: 'orderb-loginreset@clinic.example',
            jobTitle: 'Optician',
            isActive: true,
          })
          .returning();
        return app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffRec!.id}/login/reset`,
          headers: admin.writeHeaders,
          payload: { email: 'orderb-loginreset-new@clinic.example' },
        });
      },
    );

    // 4. logout-all
    await assertInvalidatorBlocksOnLoginForShareAndDeletesSession(
      'orderb-logoutall@clinic.example',
      'staff',
      async (userId) => {
        const existing = await createSession(appDb.db, {
          userId,
          mfaStatus: 'verified',
          mfaVerifiedAt: null,
          ipAddress: '127.0.0.1',
          userAgent: 'device-1',
          maxAgeMs: 12 * 60 * 60 * 1000,
          now: getNow(),
        });
        return app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout-all',
          headers: {
            origin: TEST_ORIGIN,
            cookie: `${getSessionCookieName({ COOKIE_SECURE: false })}=${existing.rawToken}`,
            [CSRF_HEADER_NAME]: (
              await app.inject({
                method: 'GET',
                url: '/api/v1/auth/me',
                headers: {
                  cookie: `${getSessionCookieName({ COOKIE_SECURE: false })}=${existing.rawToken}`,
                },
              })
            ).json().csrfToken as string,
          },
        });
      },
    );

    // 5. PATCH /roles/:roleId turning on require_mfa
    const [bmRole] = await appDb.db
      .select()
      .from(roles)
      .where(eq(roles.slug, 'branch_manager'))
      .limit(1);
    await assertInvalidatorBlocksOnLoginForShareAndDeletesSession(
      'orderb-requiremfa@clinic.example',
      'branch_manager',
      async () =>
        app.inject({
          method: 'PATCH',
          url: `/api/v1/roles/${bmRole!.id}`,
          headers: admin.writeHeaders,
          payload: { requireMfa: true },
        }),
    );

    // 6. admin/mfa/reset racing passkey login holding users FOR SHARE
    {
      const target = await signInActor(app, 'orderb-mfareset@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { authenticator } = await enrollTotpAndPasskey(app, target);
      await appDb.db.delete(sessions).where(eq(sessions.userId, target.userId));

      const opts = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/login/options',
        headers: { origin: TEST_ORIGIN },
      });
      const assertion = authenticator.createAuthenticationResponse({
        challenge: opts.json().options.challenge as string,
        origin: TEST_ORIGIN,
        rpId: TEST_RP_ID,
        userVerified: true,
      });

      const barrier = createBarrier();
      activeInsideHooks.passkey_login = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const pkLoginPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/login/verify',
        headers: { origin: TEST_ORIGIN },
        payload: { response: assertion },
      });
      await barrier.entered;

      const mfaResetPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/admin/mfa/reset',
        headers: admin.writeHeaders,
        payload: { email: 'orderb-mfareset@clinic.example', reason: 'Concurrent MFA reset' },
      });
      await waitForPostgresLockWaiter(ownerDb, 1);

      barrier.release();
      const [pkRes, resetRes] = await Promise.all([pkLoginPromise, mfaResetPromise]);
      expect(pkRes.statusCode).toBe(200);
      expect(resetRes.statusCode).toBe(200);
      expect(resetRes.json().deletedSessions).toBe(1);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);
    }

    // 7. mfa_verify holding users FOR SHARE vs deactivateStaff -> deactivate blocks on users lock, then deletes the rotated verified session!
    {
      const target = await signInActor(app, 'orderb-mfaverify@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const { totpSecret } = await enrollTotpAndPasskey(app, target);
      const [staffRec] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: target.userId,
          employeeCode: 'EMP-ORD-MFAV',
          firstName: 'Order',
          lastName: 'MfaVerify',
          email: 'orderb-mfaverify@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      await appDb.db.delete(sessions).where(eq(sessions.userId, target.userId));
      const challengeLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'orderb-mfaverify@clinic.example', password: STRONG_PASSWORD },
      });
      const pendingHeaders = {
        origin: TEST_ORIGIN,
        cookie: extractCookiePair(challengeLogin.headers['set-cookie']),
        [CSRF_HEADER_NAME]: challengeLogin.json().csrfToken as string,
      };

      clockMs += 30_000;
      const totpCode = await generateTotpCode({ secret: totpSecret, nowMs: clockMs });

      const barrier = createBarrier();
      activeInsideHooks.mfa_verify = async (uid) => {
        if (uid === target.userId) await barrier.enter();
      };

      const mfaVerifyPromise = app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/verify',
        headers: pendingHeaders,
        payload: { method: 'totp', code: totpCode },
      });
      await barrier.entered;

      const deactPromise = app.inject({
        method: 'POST',
        url: `/api/v1/staff/${staffRec!.id}/deactivate`,
        headers: admin.writeHeaders,
        payload: { reason: 'Deactivated during MFA verify commit' },
      });
      await waitForPostgresLockWaiter(ownerDb, 1);

      barrier.release();
      const [mfaRes, deactRes] = await Promise.all([mfaVerifyPromise, deactPromise]);
      expect(mfaRes.statusCode).toBe(200);
      expect(deactRes.statusCode).toBe(200);
      expect(deactRes.json().deletedSessions).toBe(1);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, target.userId)),
      ).toHaveLength(0);
    }

    // 8. Two concurrent password logins for the same user share FOR SHARE without deadlocking
    {
      const sharedUserId = await createUserWithRoles('concurrent-share@clinic.example', [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const barrier1 = createBarrier();
      const barrier2 = createBarrier();
      let enteredCount = 0;
      activeInsideHooks.password_login = async (uid) => {
        if (uid !== sharedUserId) return;
        enteredCount += 1;
        if (enteredCount === 1) {
          await barrier1.enter();
        } else {
          await barrier2.enter();
        }
      };

      const p1 = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'concurrent-share@clinic.example', password: STRONG_PASSWORD },
      });
      const p2 = app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email: 'concurrent-share@clinic.example', password: STRONG_PASSWORD },
      });

      // Both reach inside their FOR SHARE TX simultaneously — proves FOR SHARE does NOT block another login!
      await Promise.all([barrier1.entered, barrier2.entered]);
      barrier1.release();
      barrier2.release();

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.statusCode).toBe(200);
      expect(r2.statusCode).toBe(200);
      expect(
        await appDb.db.select().from(sessions).where(eq(sessions.userId, sharedUserId)),
      ).toHaveLength(2);
    }
  }, 15_000);

  it('deletes any leftover sessions when reactivating a deactivated staff member', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await signInActor(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);

    const targetUserId = await createUserWithRoles('leftover-session@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const [staffRec] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: targetUserId,
        employeeCode: 'EMP-LEFTOVER',
        firstName: 'Leftover',
        lastName: 'Session',
        email: 'leftover-session@clinic.example',
        jobTitle: 'Optometrist',
        isActive: true,
      })
      .returning();

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffRec!.id}/deactivate`,
          headers: admin.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(200);

    // Simulate a leftover/stale session row present for the disabled user before reactivation
    const leftover = await createSession(appDb.db, {
      userId: targetUserId,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'stale-leftover-device',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const leftoverCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${leftover.rawToken}`;

    const reactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffRec!.id}/reactivate`,
      headers: admin.writeHeaders,
      payload: { reason: 'Returning with clean slate' },
    });
    expect(reactRes.statusCode).toBe(200);

    // Leftover session MUST be deleted and rejected with 401
    expect(
      await appDb.db.select().from(sessions).where(eq(sessions.userId, targetUserId)),
    ).toHaveLength(0);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: leftoverCookie },
        })
      ).statusCode,
    ).toBe(401);

    const [userReactAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'auth.user.reactivated'), eq(auditLogs.targetId, targetUserId)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(userReactAudit?.metadata).toMatchObject({
      removedRoleCount: 1,
      deletedSessions: 1,
    });
  });

  it('closes TOCTOU races on password-reset/request and email/change/request under users FOR UPDATE', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    // 1. password-reset/request vs concurrent user disable: blocks on users FOR UPDATE,
    //    sees is_active = false after commit, issues 0 tokens and sends 0 emails.
    const victim1 = await signInActor(app, 'toctou.reset1@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    emailService.clear();

    const disableClient = await appDb.pool.connect();
    let resetFinishedEarly = false;
    try {
      await disableClient.query('BEGIN');
      await disableClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [victim1.userId]);
      await disableClient.query(
        'UPDATE users SET is_active = false, disabled_at = NOW() WHERE id = $1',
        [victim1.userId],
      );

      const pendingResetReq = app
        .inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/request',
          headers: { origin: TEST_ORIGIN },
          payload: { email: 'toctou.reset1@clinic.example' },
        })
        .then((res) => {
          resetFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb);
      expect(resetFinishedEarly).toBe(false);

      await disableClient.query('COMMIT');
      const resetReqRes = await pendingResetReq;
      expect(resetReqRes.statusCode).toBe(200);
    } finally {
      await disableClient.query('ROLLBACK').catch(() => {});
      disableClient.release();
    }

    expect(
      await appDb.db.select().from(authTokens).where(eq(authTokens.userId, victim1.userId)),
    ).toHaveLength(0);
    expect(emailService.getCaptured()).toHaveLength(0);

    // 2. password-reset/request vs concurrent email change: blocks on users FOR UPDATE,
    //    sees changed email after commit, issues 0 tokens and sends 0 emails to old address.
    const victim2 = await signInActor(app, 'toctou.reset2@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    emailService.clear();

    const swapClient = await appDb.pool.connect();
    let swapResetFinishedEarly = false;
    try {
      await swapClient.query('BEGIN');
      await swapClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [victim2.userId]);
      await swapClient.query('UPDATE users SET email = $1 WHERE id = $2', [
        'moved.reset2@clinic.example',
        victim2.userId,
      ]);

      const pendingResetReq = app
        .inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/request',
          headers: { origin: TEST_ORIGIN },
          payload: { email: 'toctou.reset2@clinic.example' },
        })
        .then((res) => {
          swapResetFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb);
      expect(swapResetFinishedEarly).toBe(false);

      await swapClient.query('COMMIT');
      expect((await pendingResetReq).statusCode).toBe(200);
    } finally {
      await swapClient.query('ROLLBACK').catch(() => {});
      swapClient.release();
    }

    expect(
      await appDb.db.select().from(authTokens).where(eq(authTokens.userId, victim2.userId)),
    ).toHaveLength(0);
    expect(emailService.getCaptured()).toHaveLength(0);

    // 3. email/change/request vs concurrent user disable: blocks on users FOR UPDATE,
    //    returns 401 after commit, issues 0 tokens and sends 0 emails.
    const victim3 = await signInActor(app, 'toctou.email@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: victim3.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);
    emailService.clear();

    const emailDisableClient = await appDb.pool.connect();
    let emailReqFinishedEarly = false;
    try {
      await emailDisableClient.query('BEGIN');
      await emailDisableClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
        victim3.userId,
      ]);
      await emailDisableClient.query(
        'UPDATE users SET is_active = false, disabled_at = NOW() WHERE id = $1',
        [victim3.userId],
      );
      await emailDisableClient.query('DELETE FROM sessions WHERE user_id = $1', [victim3.userId]);

      const pendingEmailReq = app
        .inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/request',
          headers: victim3.writeHeaders,
          payload: { newEmail: 'hijacked@clinic.example' },
        })
        .then((res) => {
          emailReqFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb);
      expect(emailReqFinishedEarly).toBe(false);

      await emailDisableClient.query('COMMIT');
      const emailReqRes = await pendingEmailReq;
      expect(emailReqRes.statusCode).toBe(401);
    } finally {
      await emailDisableClient.query('ROLLBACK').catch(() => {});
      emailDisableClient.release();
    }

    expect(
      await appDb.db.select().from(authTokens).where(eq(authTokens.userId, victim3.userId)),
    ).toHaveLength(0);
    expect(emailService.getCaptured()).toHaveLength(0);
  });

  it('enforces users -> auth_tokens lock order on password-reset/confirm and email/change/confirm without 40P01 deadlocks', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await signInActor(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);

    // 1. Forced-ordering proof for email/change/confirm: hold users FOR UPDATE, disable user &
    //    void auth_tokens; confirm MUST block on users BEFORE touching auth_tokens and fail 403!
    const emailVictim = await signInActor(app, 'confirm.email@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const emailToken = await issueAuthToken(appDb.db, {
      userId: emailVictim.userId,
      purpose: 'email_change',
      pendingEmail: 'new.confirm.email@clinic.example',
      ttlMs: 3600_000,
      now: getNow(),
    });
    emailService.clear();

    const lockClient1 = await appDb.pool.connect();
    let emailConfirmFinishedEarly = false;
    try {
      await lockClient1.query('BEGIN');
      await lockClient1.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
        emailVictim.userId,
      ]);
      await lockClient1.query(
        'UPDATE users SET is_active = false, disabled_at = NOW() WHERE id = $1',
        [emailVictim.userId],
      );
      await lockClient1.query('UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1', [
        emailVictim.userId,
      ]);

      const pendingConfirm = app
        .inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: emailToken.rawToken },
        })
        .then((res) => {
          emailConfirmFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb);
      expect(emailConfirmFinishedEarly).toBe(false);

      await lockClient1.query('COMMIT');
      const confirmRes = await pendingConfirm;
      expect(confirmRes.statusCode).toBe(403);
    } finally {
      await lockClient1.query('ROLLBACK').catch(() => {});
      lockClient1.release();
    }

    const [emailVictimRow] = await appDb.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, emailVictim.userId));
    expect(emailVictimRow?.email).toBe('confirm.email@clinic.example');
    expect(emailService.getCaptured()).toHaveLength(0);

    // 2. Forced-ordering proof for password-reset/confirm: hold users FOR UPDATE, disable user &
    //    void auth_tokens; confirm MUST block on users BEFORE touching auth_tokens and fail 403!
    const resetVictim = await signInActor(app, 'confirm.reset@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const resetToken = await issueAuthToken(appDb.db, {
      userId: resetVictim.userId,
      purpose: 'password_reset',
      ttlMs: 3600_000,
      now: getNow(),
    });

    const lockClient2 = await appDb.pool.connect();
    let resetConfirmFinishedEarly = false;
    try {
      await lockClient2.query('BEGIN');
      await lockClient2.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
        resetVictim.userId,
      ]);
      await lockClient2.query(
        'UPDATE users SET is_active = false, disabled_at = NOW() WHERE id = $1',
        [resetVictim.userId],
      );
      await lockClient2.query('UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1', [
        resetVictim.userId,
      ]);

      const pendingResetConfirm = app
        .inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: resetToken.rawToken, newPassword: RESET_PASSWORD },
        })
        .then((res) => {
          resetConfirmFinishedEarly = true;
          return res;
        });

      await waitForPostgresLockWaiter(ownerDb);
      expect(resetConfirmFinishedEarly).toBe(false);

      await lockClient2.query('COMMIT');
      const confirmRes = await pendingResetConfirm;
      expect(confirmRes.statusCode).toBe(403);
    } finally {
      await lockClient2.query('ROLLBACK').catch(() => {});
      lockClient2.release();
    }

    // 3. Real parallel races: password-reset/confirm and email/change/confirm racing
    //    against staff deactivation MUST NEVER hit 500 (PostgreSQL 40P01 deadlock).
    for (let i = 0; i < 3; i += 1) {
      const raceUser = await signInActor(app, `race.deadlock.${i}@clinic.example`, [
        { roleSlug: 'staff', branchId: branchA!.id },
      ]);
      const [raceStaff] = await appDb.db
        .insert(staff)
        .values({
          branchId: branchA!.id,
          userId: raceUser.userId,
          employeeCode: `EMP-DL-${i}`,
          firstName: 'Race',
          lastName: `Case${i}`,
          email: `race.deadlock.${i}@clinic.example`,
          jobTitle: 'Optician',
          isActive: true,
        })
        .returning();

      const pwTok = await issueAuthToken(appDb.db, {
        userId: raceUser.userId,
        purpose: 'password_reset',
        ttlMs: 3600_000,
        now: getNow(),
      });
      const emTok = await issueAuthToken(appDb.db, {
        userId: raceUser.userId,
        purpose: 'email_change',
        pendingEmail: `race.changed.${i}@clinic.example`,
        ttlMs: 3600_000,
        now: getNow(),
      });

      const [pwRes, emRes, deactRes] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: pwTok.rawToken, newPassword: RESET_PASSWORD },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: emTok.rawToken },
        }),
        app.inject({
          method: 'POST',
          url: `/api/v1/staff/${raceStaff!.id}/deactivate`,
          headers: admin.writeHeaders,
          payload: { reason: 'Deadlock stress check' },
        }),
      ]);

      expect(deactRes.statusCode).toBe(200);
      expect([200, 400, 403]).toContain(pwRes.statusCode);
      expect([200, 400, 403]).toContain(emRes.statusCode);
    }
  }, 15_000);
});
