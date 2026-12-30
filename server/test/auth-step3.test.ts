import { ADMIN_ROLE_SLUG, HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createAuditService } from '../src/platform/audit/index.js';
import {
  bootstrapFirstAdmin,
  CSRF_HEADER_NAME,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashPassword,
  issueAuthToken,
  parseCreateAdminArgs,
  RATE_LIMIT_POLICIES,
  requirePermission,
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
  sessions,
  userRecoveryCodes,
  userRoles,
  users,
  userTotp,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';
import { createDevCaptureEmailService, type DevCaptureEmailService } from '../src/platform/email/index.js';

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

const TEST_MFA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_CSRF_SECRET = 'step3-test-csrf-secret-value-at-least-32-chars-long';
const TEST_ORIGIN = 'http://localhost:5173';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
const NEW_STRONG_PASSWORD = 'Updated-Clinic-Password-2027!';

function makeConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_DATABASE_URL,
    CORS_ORIGIN: TEST_ORIGIN,
    APP_ORIGIN: TEST_ORIGIN,
    CSRF_SECRET: TEST_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
    COOKIE_SECURE: 'false',
    SESSION_MAX_AGE_MS: String(12 * 60 * 60 * 1000),
    SESSION_IDLE_TIMEOUT_MS: String(30 * 60 * 1000),
    REAUTH_WINDOW_MS: String(5 * 60 * 1000),
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): {
  pair: string;
  raw: string;
} {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error('Expected Set-Cookie header to be present');
  }
  const pair = raw.split(';', 1)[0]!;
  return { pair, raw };
}

function extractTokenFromEmail(text: string): string {
  const match = text.match(/token=([^\s&]+)/);
  if (!match?.[1]) {
    throw new Error(`Could not extract token from email body: ${text}`);
  }
  return decodeURIComponent(match[1]);
}

describe('Phase 2 Step 3: CLI admin, sessions, login, reset, reauth, and email change', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let emailService: DevCaptureEmailService;
  let currentTimeMs: number;

  const getNow = () => new Date(currentTimeMs);

  async function setupApp(): Promise<FastifyInstance> {
    const config = makeConfig();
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
    });
    appToClose = app;
    return app;
  }

  async function loginAs(
    app: FastifyInstance,
    email: string,
    password: string,
    ip = '127.0.0.1',
  ) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      remoteAddress: ip,
      payload: { email, password },
    });
    return res;
  }

  beforeAll(async () => {
    await runMigrations(TEST_MIGRATION_DATABASE_URL);
    appDb = createDatabase(
      {
        DATABASE_URL: TEST_APP_DATABASE_URL,
        DB_POOL_MAX: 5,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
    ownerDb = createDatabase(
      {
        DATABASE_URL: TEST_MIGRATION_DATABASE_URL,
        DB_POOL_MAX: 3,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
  });

  beforeEach(async () => {
    currentTimeMs = Date.parse('2026-12-28T12:00:00.000Z');
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );
  });

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  afterAll(async () => {
    await appDb.close();
    await ownerDb.close();
  });

  it('rejects password CLI arguments and bootstraps only the first global Admin', async () => {
    expect(() => parseCreateAdminArgs(['--password', 'secret'])).toThrow(/forbidden/i);
    expect(() => parseCreateAdminArgs(['-p', 'secret'])).toThrow(/forbidden/i);
    expect(() => parseCreateAdminArgs(['--password=secret'])).toThrow(/forbidden/i);
    expect(() => parseCreateAdminArgs(['-p=secret'])).toThrow(/forbidden/i);
    expect(() => parseCreateAdminArgs(['--unknown'])).toThrow(/Unknown argument/i);
    expect(parseCreateAdminArgs(['--email', 'admin@clinic.example'])).toEqual({
      email: 'admin@clinic.example',
    });
    expect(parseCreateAdminArgs(['--email=admin@clinic.example'])).toEqual({
      email: 'admin@clinic.example',
    });

    const auditService = createAuditService(appDb.db);
    const created = await bootstrapFirstAdmin(appDb.db, auditService, {
      email: 'Admin@Clinic.Example',
      password: STRONG_PASSWORD,
    });
    expect(created.email).toBe('admin@clinic.example');

    const [adminRole] = await appDb.db
      .select()
      .from(roles)
      .where(eq(roles.slug, ADMIN_ROLE_SLUG));
    expect(adminRole?.isSystem).toBe(true);
    expect(adminRole?.requireMfa).toBe(false);

    const perms = await appDb.db
      .select()
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, adminRole!.id));
    const permNames = perms.map((p) => p.permission);
    expect(permNames).toContain(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE);
    expect(permNames).toContain(HR_PERMISSIONS.STAFF_WRITE);
    expect(permNames).toContain(HR_PERMISSIONS.STAFF_DEACTIVATE);

    const audits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.admin.bootstrapped'));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.targetId).toBe(created.userId);

    // Second bootstrap attempt must fail once an active global Admin exists
    await expect(
      bootstrapFirstAdmin(appDb.db, auditService, {
        email: 'second-admin@clinic.example',
        password: STRONG_PASSWORD,
      }),
    ).rejects.toThrow(/already exists/i);
  });

  it('handles login failures, session cookies, /me no-store, wrong-role refusals, logout, and rate limits', async () => {
    const app = await setupApp();
    app.post<{ Params: { branchId: string } }>(
      '/api/v1/branches/:branchId/staff',
      {
        preHandler: requirePermission(
          HR_PERMISSIONS.STAFF_WRITE,
          (request) => (request.params as { branchId?: string }).branchId,
        ),
      },
      async (request) => ({ ok: true, branchId: request.params.branchId }),
    );
    await app.ready();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'BR-A', name: 'Branch A' })
      .returning();
    const [branchB] = await appDb.db
      .insert(branches)
      .values({ code: 'BR-B', name: 'Branch B' })
      .returning();

    const [receptionRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'receptionist', name: 'Receptionist' })
      .returning();
    const [hrRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'hr_manager', name: 'HR Manager' })
      .returning();

    await appDb.db.insert(rolePermissions).values([
      { roleId: receptionRole!.id, permission: HR_PERMISSIONS.STAFF_READ },
      { roleId: hrRole!.id, permission: HR_PERMISSIONS.STAFF_READ },
      { roleId: hrRole!.id, permission: HR_PERMISSIONS.STAFF_WRITE },
    ]);

    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [receptionUser] = await appDb.db
      .insert(users)
      .values({ email: 'reception@clinic.example', passwordHash, isActive: true })
      .returning();
    const [hrUser] = await appDb.db
      .insert(users)
      .values({ email: 'hr@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db.insert(users).values([
      {
        email: 'disabled@clinic.example',
        passwordHash,
        isActive: false,
        disabledAt: new Date(currentTimeMs),
      },
      {
        email: 'nopassword@clinic.example',
        passwordHash: null,
        isActive: true,
      },
    ]);

    await appDb.db.insert(userRoles).values([
      { userId: receptionUser!.id, roleId: receptionRole!.id, branchId: branchA!.id },
      { userId: hrUser!.id, roleId: hrRole!.id, branchId: branchA!.id },
    ]);

    // 1. Login failures (wrong password, unknown email, disabled user, null password_hash)
    expect((await loginAs(app, 'reception@clinic.example', 'wrong-password')).statusCode).toBe(401);
    expect((await loginAs(app, 'unknown@clinic.example', STRONG_PASSWORD)).statusCode).toBe(401);
    expect((await loginAs(app, 'disabled@clinic.example', STRONG_PASSWORD)).statusCode).toBe(401);
    expect((await loginAs(app, 'nopassword@clinic.example', STRONG_PASSWORD)).statusCode).toBe(401);

    const failureAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.login.failed'));
    expect(failureAudits).toHaveLength(4);

    // 2. Receptionist login sets HttpOnly SameSite=Lax cookie & /me sets Cache-Control: no-store
    const recLogin = await loginAs(app, 'reception@clinic.example', STRONG_PASSWORD);
    expect(recLogin.statusCode).toBe(200);
    const recCookie = extractCookiePair(recLogin.headers['set-cookie']);
    expect(recCookie.raw).toContain('HttpOnly');
    expect(recCookie.raw).toContain('SameSite=Lax');
    const recCsrf = recLogin.json().csrfToken as string;
    expect(recLogin.json().status).toBe('authenticated');

    const recMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: recCookie.pair },
    });
    expect(recMe.statusCode).toBe(200);
    expect(recMe.headers['cache-control']).toBe('no-store');
    expect(recMe.json()).toMatchObject({
      authenticated: true,
      mfaStatus: 'verified',
      user: { id: receptionUser!.id, email: 'reception@clinic.example' },
    });
    expect(recMe.json().assignments).toHaveLength(1);
    expect(typeof recMe.json().csrfToken).toBe('string');

    // 3. Real cookie-authenticated wrong-role refusal (403)
    const wrongRoleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/branches/${branchA!.id}/staff`,
      headers: {
        origin: TEST_ORIGIN,
        cookie: recCookie.pair,
        [CSRF_HEADER_NAME]: recCsrf,
      },
    });
    expect(wrongRoleRes.statusCode).toBe(403);

    // 4. HR Manager allowed in Branch A (200), refused in Branch B (403)
    const hrLogin = await loginAs(app, 'hr@clinic.example', STRONG_PASSWORD);
    expect(hrLogin.statusCode).toBe(200);
    const hrCookie = extractCookiePair(hrLogin.headers['set-cookie']);
    const hrCsrf = hrLogin.json().csrfToken as string;

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/branches/${branchA!.id}/staff`,
          headers: {
            origin: TEST_ORIGIN,
            cookie: hrCookie.pair,
            [CSRF_HEADER_NAME]: hrCsrf,
          },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/branches/${branchB!.id}/staff`,
          headers: {
            origin: TEST_ORIGIN,
            cookie: hrCookie.pair,
            [CSRF_HEADER_NAME]: hrCsrf,
          },
        })
      ).statusCode,
    ).toBe(403);

    // 5. logout enforces CSRF and ends only the current session
    const hrLogin2 = await loginAs(app, 'hr@clinic.example', STRONG_PASSWORD);
    const hrCookie2 = extractCookiePair(hrLogin2.headers['set-cookie']);
    const hrCsrf2 = hrLogin2.json().csrfToken as string;

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: { origin: TEST_ORIGIN, cookie: hrCookie.pair },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: {
            origin: TEST_ORIGIN,
            cookie: hrCookie.pair,
            [CSRF_HEADER_NAME]: hrCsrf,
          },
        })
      ).statusCode,
    ).toBe(200);

    // Session 1 revoked; Session 2 still valid
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: hrCookie.pair },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: hrCookie2.pair },
        })
      ).statusCode,
    ).toBe(200);

    // 6. logout-all ends all remaining sessions across devices
    const hrLogin3 = await loginAs(app, 'hr@clinic.example', STRONG_PASSWORD);
    const hrCookie3 = extractCookiePair(hrLogin3.headers['set-cookie']);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout-all',
          headers: {
            origin: TEST_ORIGIN,
            cookie: hrCookie2.pair,
            [CSRF_HEADER_NAME]: hrCsrf2,
          },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: hrCookie2.pair },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: hrCookie3.pair },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('excludes successful logins from the shared-IP limit and does not charge accounts for IP-blocked failures', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);
    await appDb.db
      .insert(users)
      .values({ email: 'hr@clinic.example', passwordHash, isActive: true });

    // 35 successful logins from a single shared branch IP (> ipMaxHits=30) all succeed
    for (let i = 0; i < 35; i += 1) {
      const okLogin = await loginAs(app, 'hr@clinic.example', STRONG_PASSWORD, '203.0.113.100');
      expect(okLogin.statusCode).toBe(200);
    }

    // Repeated failed logins trigger account rate limiting (429 with Retry-After)
    let hit429 = false;
    for (let i = 0; i < 12; i += 1) {
      const attempt = await loginAs(app, 'limited@clinic.example', 'wrong-pass', `198.51.100.${i + 1}`);
      if (attempt.statusCode === 429) {
        expect(attempt.json().error.code).toBe('RATE_LIMITED');
        expect(Number(attempt.headers['retry-after'])).toBeGreaterThan(0);
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    // Exhaust IP 198.51.100.250 with failures, then send blocked requests targeting hr@clinic.example
    for (let i = 0; i < 30; i += 1) {
      const fail = await loginAs(app, `spray-${i}@clinic.example`, 'wrong-pass', '198.51.100.250');
      expect(fail.statusCode).toBe(401);
    }
    for (let i = 0; i < 15; i += 1) {
      const blocked = await loginAs(app, 'hr@clinic.example', 'wrong-pass', '198.51.100.250');
      expect(blocked.statusCode).toBe(429);
    }
    // hr@clinic.example can still log in cleanly from another IP (account bucket was untouched)
    expect((await loginAs(app, 'hr@clinic.example', STRONG_PASSWORD, '203.0.113.101')).statusCode).toBe(200);
  }, 15_000);

  it('enforces 30-min idle timeout, 12-hour max lifetime, and immediate invalidation on user disable', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);
    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'timeout@clinic.example', passwordHash, isActive: true })
      .returning();

    // 1. Sliding idle timeout: activity at +20m keeps session valid at +40m
    const login1 = await loginAs(app, 'timeout@clinic.example', STRONG_PASSWORD);
    const cookie1 = extractCookiePair(login1.headers['set-cookie']);

    currentTimeMs += 20 * 60 * 1000;
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookie1.pair } }))
        .statusCode,
    ).toBe(200);

    currentTimeMs += 20 * 60 * 1000; // 40m total, 20m since last activity
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookie1.pair } }))
        .statusCode,
    ).toBe(200);

    // Advancing 31m with no activity expires idle session
    currentTimeMs += 31 * 60 * 1000;
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookie1.pair } }))
        .statusCode,
    ).toBe(401);

    // 2. Absolute 12h max lifetime even with periodic activity
    const login2 = await loginAs(app, 'timeout@clinic.example', STRONG_PASSWORD);
    const cookie2 = extractCookiePair(login2.headers['set-cookie']);
    for (let step = 0; step < 35; step += 1) {
      currentTimeMs += 20 * 60 * 1000; // 35 * 20m = 700m (11h40m)
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookie2.pair } }))
          .statusCode,
      ).toBe(200);
    }
    currentTimeMs += 21 * 60 * 1000; // 721m > 12h
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookie2.pair } }))
        .statusCode,
    ).toBe(401);

    // 3. Disabling user immediately invalidates active session
    const login3 = await loginAs(app, 'timeout@clinic.example', STRONG_PASSWORD);
    const cookie3 = extractCookiePair(login3.headers['set-cookie']);
    await appDb.db
      .update(users)
      .set({ isActive: false, disabledAt: getNow() })
      .where(eq(users.id, user!.id));

    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookie3.pair } }))
        .statusCode,
    ).toBe(401);
  });

  it('enforces MFA-pending session states (pending_setup and pending_challenge) and pending-session CSRF', async () => {
    const app = await setupApp();
    app.post(
      '/api/v1/normal-check',
      { preHandler: requirePermission(HR_PERMISSIONS.STAFF_READ, 'any') },
      async () => ({ ok: true }),
    );
    await app.ready();

    const passwordHash = await hashPassword(STRONG_PASSWORD);
    const [mfaRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'secure_role', name: 'Secure Role', requireMfa: true })
      .returning();
    await appDb.db
      .insert(rolePermissions)
      .values({ roleId: mfaRole!.id, permission: HR_PERMISSIONS.STAFF_READ });

    const [setupUser] = await appDb.db
      .insert(users)
      .values({ email: 'setup@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: setupUser!.id, roleId: mfaRole!.id, branchId: null });

    const [totpUser] = await appDb.db
      .insert(users)
      .values({ email: 'totp@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db.insert(userTotp).values({
      userId: totpUser!.id,
      secretEncrypted: encryptSecret(generateTotpSecret(), TEST_MFA_KEY),
      verifiedAt: getNow(),
    });

    // 1. Role requiring MFA with none enrolled -> pending_setup
    const setupLogin = await loginAs(app, 'setup@clinic.example', STRONG_PASSWORD);
    expect(setupLogin.statusCode).toBe(200);
    expect(setupLogin.json().status).toBe('mfa_setup_required');
    const setupCookie = extractCookiePair(setupLogin.headers['set-cookie']);
    const setupCsrf = setupLogin.json().csrfToken as string;

    const setupMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: setupCookie.pair },
    });
    expect(setupMe.statusCode).toBe(200);
    expect(setupMe.json()).toMatchObject({
      mfaStatus: 'pending_setup',
      assignments: [],
      mfa: { mfaRequiredByRole: true, totpEnabled: false, passkeyCount: 0 },
    });

    // Normal protected route returns 401 for pending_setup
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/normal-check',
          headers: {
            origin: TEST_ORIGIN,
            cookie: setupCookie.pair,
            [CSRF_HEADER_NAME]: setupCsrf,
          },
        })
      ).statusCode,
    ).toBe(401);

    // /logout enforces CSRF token bound to the pending session
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: {
            origin: TEST_ORIGIN,
            cookie: setupCookie.pair,
            [CSRF_HEADER_NAME]: setupCsrf,
          },
        })
      ).statusCode,
    ).toBe(200);

    // 2. Verified TOTP user -> pending_challenge
    const totpLogin = await loginAs(app, 'totp@clinic.example', STRONG_PASSWORD);
    expect(totpLogin.statusCode).toBe(200);
    expect(totpLogin.json().status).toBe('mfa_challenge_required');
    const totpCookie = extractCookiePair(totpLogin.headers['set-cookie']);
    const totpCsrf = totpLogin.json().csrfToken as string;

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/normal-check',
          headers: {
            origin: TEST_ORIGIN,
            cookie: totpCookie.pair,
            [CSRF_HEADER_NAME]: totpCsrf,
          },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('supports password reset and set-password tokens, revokes sessions, and preserves MFA', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);
    const [mfaUser] = await appDb.db
      .insert(users)
      .values({ email: 'reset-mfa@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db.insert(userTotp).values({
      userId: mfaUser!.id,
      secretEncrypted: encryptSecret(generateTotpSecret(), TEST_MFA_KEY),
      verifiedAt: getNow(),
    });

    // Existing session to verify revocation on reset confirm
    await appDb.db.insert(sessions).values({
      userId: mfaUser!.id,
      tokenHash: 'pre-reset-session-hash',
      mfaStatus: 'verified',
      expiresAt: new Date(currentTimeMs + 3600_000),
      lastSeenAt: getNow(),
    });

    // Generic response prevents account enumeration
    const unknownReq = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'does-not-exist@clinic.example' },
    });
    const knownReq = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/request',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'reset-mfa@clinic.example' },
    });
    expect(unknownReq.statusCode).toBe(200);
    expect(knownReq.statusCode).toBe(200);
    expect(unknownReq.json()).toEqual(knownReq.json());
    expect(emailService.getCaptured()).toHaveLength(1);
    expect(emailService.getCaptured()[0]?.category).toBe('password_reset');

    // Create pending email_change and password_reset tokens to confirm password reset voids them
    const pendingEmailToken = await issueAuthToken(appDb.db, {
      userId: mfaUser!.id,
      purpose: 'email_change',
      pendingEmail: 'hijack@clinic.example',
      ttlMs: 3600_000,
      now: getNow(),
    });
    const resetToken = extractTokenFromEmail(emailService.getCaptured()[0]!.text);

    // Confirm reset updates password, revokes all sessions, voids pending email-change token, and preserves TOTP
    const confirmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: resetToken, newPassword: NEW_STRONG_PASSWORD },
    });
    expect(confirmRes.statusCode).toBe(200);

    // Pending email-change token MUST now be voided
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: pendingEmailToken.rawToken },
        })
      ).statusCode,
    ).toBe(400);

    const remainingSessions = await appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, mfaUser!.id));
    expect(remainingSessions).toHaveLength(0);

    // Reusing reset token fails
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: resetToken, newPassword: NEW_STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(400);

    // Logging in with new password STILL requires MFA challenge (never bypassed)
    const loginAfterReset = await loginAs(app, 'reset-mfa@clinic.example', NEW_STRONG_PASSWORD);
    expect(loginAfterReset.statusCode).toBe(200);
    expect(loginAfterReset.json().status).toBe('mfa_challenge_required');

    // set_password token works for invited users with password_hash = null
    const [invitedUser] = await appDb.db
      .insert(users)
      .values({ email: 'invited@clinic.example', passwordHash: null, isActive: true })
      .returning();
    const expiredSetToken = await issueAuthToken(appDb.db, {
      userId: invitedUser!.id,
      purpose: 'set_password',
      ttlMs: 1000,
      now: new Date(currentTimeMs - 10_000),
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: expiredSetToken.rawToken, newPassword: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(400);

    const validSetToken = await issueAuthToken(appDb.db, {
      userId: invitedUser!.id,
      purpose: 'set_password',
      ttlMs: 3600_000,
      now: getNow(),
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: validSetToken.rawToken, newPassword: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);
    expect((await loginAs(app, 'invited@clinic.example', STRONG_PASSWORD)).statusCode).toBe(200);
  });

  it('enforces fresh re-authentication (including 2nd factor when MFA is enabled) and rotates sessions on password change', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    // 1. User without MFA: reauth with password + password change rotates session & 5m window
    const [plainUser] = await appDb.db
      .insert(users)
      .values({ email: 'plain@clinic.example', passwordHash, isActive: true })
      .returning();

    const loginA = await loginAs(app, 'plain@clinic.example', STRONG_PASSWORD);
    const cookieA = extractCookiePair(loginA.headers['set-cookie']);
    const csrfA = loginA.json().csrfToken as string;
    const loginB = await loginAs(app, 'plain@clinic.example', STRONG_PASSWORD);
    const cookieB = extractCookiePair(loginB.headers['set-cookie']);

    // Without fresh reauth -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password/change',
          headers: {
            origin: TEST_ORIGIN,
            cookie: cookieA.pair,
            [CSRF_HEADER_NAME]: csrfA,
          },
          payload: { newPassword: NEW_STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(403);

    // Reauth with password succeeds
    const reauthPlain = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate',
      headers: {
        origin: TEST_ORIGIN,
        cookie: cookieA.pair,
        [CSRF_HEADER_NAME]: csrfA,
      },
      payload: { password: STRONG_PASSWORD },
    });
    expect(reauthPlain.statusCode).toBe(200);

    // Issue pending email_change and password_reset tokens to verify password change voids them
    const pendingEmailBeforeChange = await issueAuthToken(appDb.db, {
      userId: plainUser!.id,
      purpose: 'email_change',
      pendingEmail: 'pending@clinic.example',
      ttlMs: 3600_000,
      now: getNow(),
    });
    const pendingResetBeforeChange = await issueAuthToken(appDb.db, {
      userId: plainUser!.id,
      purpose: 'password_reset',
      ttlMs: 3600_000,
      now: getNow(),
    });

    // Password change rotates session cookie + csrfToken, voids pending tokens, and invalidates other session B
    const changeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: {
        origin: TEST_ORIGIN,
        cookie: cookieA.pair,
        [CSRF_HEADER_NAME]: csrfA,
      },
      payload: { newPassword: NEW_STRONG_PASSWORD },
    });
    expect(changeRes.statusCode).toBe(200);
    const newCookie = extractCookiePair(changeRes.headers['set-cookie']);
    const newCsrf = changeRes.json().csrfToken as string;
    expect(newCookie.pair).not.toBe(cookieA.pair);

    // Pending email_change and password_reset tokens MUST now be rejected
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/confirm',
          headers: { origin: TEST_ORIGIN, cookie: newCookie.pair, [CSRF_HEADER_NAME]: newCsrf },
          payload: { token: pendingEmailBeforeChange.rawToken },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: pendingResetBeforeChange.rawToken, newPassword: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(400);

    // Old sessions A and B are invalid; rotated session is valid
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieA.pair } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieB.pair } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: newCookie.pair } }))
        .statusCode,
    ).toBe(200);

    // Fresh reauth expires after 5 minutes
    const reauthAgain = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate',
      headers: {
        origin: TEST_ORIGIN,
        cookie: newCookie.pair,
        [CSRF_HEADER_NAME]: newCsrf,
      },
      payload: { password: NEW_STRONG_PASSWORD },
    });
    expect(reauthAgain.statusCode).toBe(200);
    currentTimeMs += 5 * 60 * 1000 + 1000;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password/change',
          headers: {
            origin: TEST_ORIGIN,
            cookie: newCookie.pair,
            [CSRF_HEADER_NAME]: newCsrf,
          },
          payload: { newPassword: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(403);

    // 2. User WITH MFA enabled: requires TOTP or single-use recovery code for reauth
    const totpSecret = generateTotpSecret();
    const recoveryCodes = generateRecoveryCodes(2);
    const [mfaUser] = await appDb.db
      .insert(users)
      .values({ email: 'mfa-reauth@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db.insert(userTotp).values({
      userId: mfaUser!.id,
      secretEncrypted: encryptSecret(totpSecret, TEST_MFA_KEY),
      verifiedAt: getNow(),
    });
    await appDb.db.insert(userRecoveryCodes).values(
      recoveryCodes.map((entry) => ({
        userId: mfaUser!.id,
        codeHash: entry.hash,
      })),
    );

    // Insert a verified session for mfaUser (Step 4 will produce these via MFA challenge)
    const { createSession } = await import('../src/platform/auth/sessions.js');
    const { generateCsrfToken } = await import('../src/platform/auth/csrf.js');
    const { session: mfaSession, rawToken: mfaRawToken } = await createSession(appDb.db, {
      userId: mfaUser!.id,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const mfaCookie = `eye_clinic_session=${mfaRawToken}`;
    const mfaCsrf = generateCsrfToken(mfaSession.id, TEST_CSRF_SECRET);

    // Password alone is rejected (403)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie: mfaCookie, [CSRF_HEADER_NAME]: mfaCsrf },
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(403);

    // Password + valid TOTP succeeds; reusing same TOTP code is rejected (401)
    const totpCode = await generateTotpCode({ secret: totpSecret, nowMs: currentTimeMs });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie: mfaCookie, [CSRF_HEADER_NAME]: mfaCsrf },
          payload: { password: STRONG_PASSWORD, totpCode },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie: mfaCookie, [CSRF_HEADER_NAME]: mfaCsrf },
          payload: { password: STRONG_PASSWORD, totpCode },
        })
      ).statusCode,
    ).toBe(401);

    // Password + valid recovery code succeeds; reusing same recovery code is rejected (401)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie: mfaCookie, [CSRF_HEADER_NAME]: mfaCsrf },
          payload: { password: STRONG_PASSWORD, recoveryCode: recoveryCodes[0]!.code },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie: mfaCookie, [CSRF_HEADER_NAME]: mfaCsrf },
          payload: { password: STRONG_PASSWORD, recoveryCode: recoveryCodes[0]!.code },
        })
      ).statusCode,
    ).toBe(401);

    // Confirm plainUser audit recorded password change
    const pwdAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.password.changed'));
    expect(pwdAudits.some((row) => row.targetId === plainUser!.id)).toBe(true);
  });

  it('verifies new email address before changing users.email and notifies the old address', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'old@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(users)
      .values({ email: 'taken@clinic.example', passwordHash, isActive: true });

    const loginRes = await loginAs(app, 'old@clinic.example', STRONG_PASSWORD);
    const cookie = extractCookiePair(loginRes.headers['set-cookie']);
    const csrf = loginRes.json().csrfToken as string;

    // Request without fresh re-auth fails (403)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/request',
          headers: { origin: TEST_ORIGIN, cookie: cookie.pair, [CSRF_HEADER_NAME]: csrf },
          payload: { newEmail: 'new@clinic.example' },
        })
      ).statusCode,
    ).toBe(403);

    // Re-authenticate
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie: cookie.pair, [CSRF_HEADER_NAME]: csrf },
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    // Reject duplicate email (409)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/request',
          headers: { origin: TEST_ORIGIN, cookie: cookie.pair, [CSRF_HEADER_NAME]: csrf },
          payload: { newEmail: 'taken@clinic.example' },
        })
      ).statusCode,
    ).toBe(409);

    // Valid request sends verification to NEW address and leaves users.email unchanged
    const reqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/email/change/request',
      headers: { origin: TEST_ORIGIN, cookie: cookie.pair, [CSRF_HEADER_NAME]: csrf },
      payload: { newEmail: 'new@clinic.example' },
    });
    expect(reqRes.statusCode).toBe(200);

    const [beforeConfirm] = await appDb.db.select().from(users).where(eq(users.id, user!.id));
    expect(beforeConfirm!.email).toBe('old@clinic.example');

    expect(emailService.getCaptured()).toHaveLength(2);
    expect(emailService.getCaptured()[0]).toMatchObject({
      to: 'new@clinic.example',
      category: 'email_change_verify',
    });
    expect(emailService.getCaptured()[1]).toMatchObject({
      to: 'old@clinic.example',
      category: 'email_change_requested_notice',
    });

    const verifyToken = extractTokenFromEmail(emailService.getCaptured()[0]!.text);
    // Security check: notice to current address MUST NOT leak the verification token
    expect(emailService.getCaptured()[1]!.text).not.toContain(verifyToken);

    // Confirm updates email, notifies OLD address, and records audit log
    const confirmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/email/change/confirm',
      headers: { origin: TEST_ORIGIN, cookie: cookie.pair, [CSRF_HEADER_NAME]: csrf },
      payload: { token: verifyToken },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().email).toBe('new@clinic.example');

    const [afterConfirm] = await appDb.db.select().from(users).where(eq(users.id, user!.id));
    expect(afterConfirm!.email).toBe('new@clinic.example');

    expect(emailService.getCaptured()).toHaveLength(3);
    expect(emailService.getCaptured()[2]).toMatchObject({
      to: 'old@clinic.example',
      category: 'email_change_notice',
    });

    const emailAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.email.changed'));
    expect(emailAudits).toHaveLength(1);
    expect(emailAudits[0]?.metadata).toEqual({
      oldEmail: 'old@clinic.example',
      newEmail: 'new@clinic.example',
    });

    // Token reuse fails (400)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/confirm',
          headers: { origin: TEST_ORIGIN, cookie: cookie.pair, [CSRF_HEADER_NAME]: csrf },
          payload: { token: verifyToken },
        })
      ).statusCode,
    ).toBe(400);

    // Old email can no longer log in; new email succeeds
    expect((await loginAs(app, 'old@clinic.example', STRONG_PASSWORD)).statusCode).toBe(401);
    expect((await loginAs(app, 'new@clinic.example', STRONG_PASSWORD)).statusCode).toBe(200);
  });

  it('atomically reserves login and re-auth rate limits under 100 parallel wrong logins and releases only the single attempt on success', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    await appDb.db.insert(users).values([
      { email: 'burst-target@clinic.example', passwordHash, isActive: true },
      { email: 'release-check@clinic.example', passwordHash, isActive: true },
      { email: 'reauth-burst@clinic.example', passwordHash, isActive: true },
    ]);

    // 1. 100 parallel wrong logins targeting one account: strictly <= accountMaxHits (10) checked
    const parallelLoginResponses = await Promise.all(
      Array.from({ length: 100 }, (_, idx) =>
        loginAs(
          app,
          'burst-target@clinic.example',
          'wrong-parallel-password',
          `198.51.100.${(idx % 200) + 1}`,
        ),
      ),
    );

    const loginUnauthorized = parallelLoginResponses.filter((r) => r.statusCode === 401);
    const loginRateLimited = parallelLoginResponses.filter((r) => r.statusCode === 429);
    expect(loginUnauthorized.length).toBe(RATE_LIMIT_POLICIES.login.accountMaxHits);
    expect(loginRateLimited.length).toBe(100 - RATE_LIMIT_POLICIES.login.accountMaxHits);

    // Audit entries prove no more than accountMaxHits (10) password checks executed
    const loginFailureAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.login.failed'));
    expect(loginFailureAudits.length).toBe(RATE_LIMIT_POLICIES.login.accountMaxHits);

    // 2. Successful login gives back ONLY its own reserved attempt (prior failures are preserved)
    for (let i = 0; i < RATE_LIMIT_POLICIES.login.accountMaxHits - 1; i += 1) {
      const fail = await loginAs(
        app,
        'release-check@clinic.example',
        'wrong-pass',
        `203.0.113.${i + 1}`,
      );
      expect(fail.statusCode).toBe(401);
    }
    // 10th attempt succeeds -> reserves 10, releases back to 9 (NOT 0!)
    const okLogin = await loginAs(app, 'release-check@clinic.example', STRONG_PASSWORD, '203.0.113.50');
    expect(okLogin.statusCode).toBe(200);
    // 1 more wrong attempt brings failures from 9 -> 10
    const tenthFail = await loginAs(app, 'release-check@clinic.example', 'wrong-pass', '203.0.113.51');
    expect(tenthFail.statusCode).toBe(401);
    // Next attempt is immediately blocked (429), proving prior 9 failures were NOT wiped by the success
    const blockedAfterTen = await loginAs(
      app,
      'release-check@clinic.example',
      STRONG_PASSWORD,
      '203.0.113.52',
    );
    expect(blockedAfterTen.statusCode).toBe(429);

    // 3. Parallel wrong re-auth attempts: strictly <= reauth.accountMaxHits (8) checked
    const reauthLogin = await loginAs(app, 'reauth-burst@clinic.example', STRONG_PASSWORD, '203.0.113.99');
    expect(reauthLogin.statusCode).toBe(200);
    const reauthCookie = extractCookiePair(reauthLogin.headers['set-cookie']);
    const reauthCsrf = reauthLogin.json().csrfToken as string;

    // First verify a single successful re-auth gives back its attempt (leaves failure count at 0)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: {
            origin: TEST_ORIGIN,
            cookie: reauthCookie.pair,
            [CSRF_HEADER_NAME]: reauthCsrf,
          },
          remoteAddress: '203.0.113.99',
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    const parallelReauthResponses = await Promise.all(
      Array.from({ length: 25 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: {
            origin: TEST_ORIGIN,
            cookie: reauthCookie.pair,
            [CSRF_HEADER_NAME]: reauthCsrf,
          },
          remoteAddress: `192.0.2.${idx + 1}`,
          payload: { password: 'wrong-reauth-password' },
        }),
      ),
    );

    const reauthUnauthorized = parallelReauthResponses.filter((r) => r.statusCode === 401);
    const reauthRateLimited = parallelReauthResponses.filter((r) => r.statusCode === 429);
    expect(reauthUnauthorized.length).toBe(RATE_LIMIT_POLICIES.reauth.accountMaxHits);
    expect(reauthRateLimited.length).toBe(25 - RATE_LIMIT_POLICIES.reauth.accountMaxHits);

    const reauthFailureAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.reauth.failed'));
    expect(reauthFailureAudits.length).toBe(RATE_LIMIT_POLICIES.reauth.accountMaxHits);
  }, 20_000);
});
