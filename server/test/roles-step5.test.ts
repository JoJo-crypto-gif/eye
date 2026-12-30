import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADMIN_ROLE_SLUG,
  ALL_PERMISSIONS,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
} from '@eye-clinic/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import { createAuditService } from '../src/platform/audit/index.js';
import {
  createPlatformUserService,
  createSession,
  CSRF_HEADER_NAME,
  generateCsrfToken,
  generateTotpCode,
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
  sessions,
  userRoles,
  users,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';
import { createDevCaptureEmailService } from '../src/platform/email/index.js';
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
const TEST_CSRF_SECRET = 'phase3-step5-roles-csrf-secret-at-least-32-chars';
const TEST_MFA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
const NEW_STRONG_PASSWORD = 'Updated-Clinic-Password-2027!';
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

type SignedInActor = {
  userId: string;
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Phase 3 Step 5: mfa_verified_at, require_mfa enforcement, roles CRUD, role assignment/revocation, and locks', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let passwordHash: string;
  let clockMs: number;

  const getNow = () => new Date(clockMs);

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
      now: getNow,
    });
    appToClose = app;
    return app;
  }

  async function createAndSignIn(
    app: FastifyInstance,
    email: string,
    roleAssignments: Array<{ roleSlug: string; branchId: string | null }>,
  ): Promise<SignedInActor> {
    const allRoles = await appDb.db.select().from(roles);
    const roleBySlug = new Map(allRoles.map((row) => [row.slug, row]));

    const [user] = await appDb.db
      .insert(users)
      .values({ email, passwordHash, isActive: true })
      .returning();

    for (const assignment of roleAssignments) {
      const roleRow = roleBySlug.get(assignment.roleSlug);
      if (!roleRow) {
        throw new Error(`Role "${assignment.roleSlug}" not found`);
      }
      await appDb.db.insert(userRoles).values({
        userId: user!.id,
        roleId: roleRow.id,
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

  async function getRoleBySlug(slug: string) {
    const [row] = await appDb.db.select().from(roles).where(eq(roles.slug, slug)).limit(1);
    if (!row) throw new Error(`Missing role ${slug}`);
    return row;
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
    clockMs = Date.parse('2026-12-30T09:00:00.000Z');
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );
    await seedStartingRoles(ownerDb);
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

  it('sets sessions.mfa_verified_at ONLY when a 2nd factor or UV passkey is checked, and copies it verbatim on password/change rotation', async () => {
    const app = await setupApp();

    // 1. Password login -> mfa_verified_at IS NULL
    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'mfa-paths@clinic.example', passwordHash, isActive: true })
      .returning();

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'mfa-paths@clinic.example', password: STRONG_PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    let cookie = extractCookiePair(loginRes.headers['set-cookie']);
    let csrf = loginRes.json().csrfToken as string;

    let userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions).toHaveLength(1);
    expect(userSessions[0]?.mfaStatus).toBe('verified');
    expect(userSessions[0]?.mfaVerifiedAt).toBeNull();

    const meBeforeMfa = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie },
    });
    expect(meBeforeMfa.statusCode).toBe(200);
    expect(meBeforeMfa.json().mfa.sessionMfaVerified).toBe(false);

    // 2. Password-only reauthenticate -> mfa_verified_at STAYS NULL
    clockMs += 10_000;
    const reauthPwd = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
      payload: { password: STRONG_PASSWORD },
    });
    expect(reauthPwd.statusCode).toBe(200);

    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt).toBeNull();

    // 3. Password change rotation on a NULL-mfa_verified_at session -> copies NULL (NEVER fabricates a timestamp!)
    clockMs += 10_000;
    const pwdChange1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
      payload: { currentPassword: STRONG_PASSWORD, newPassword: NEW_STRONG_PASSWORD },
    });
    expect(pwdChange1.statusCode).toBe(200);
    cookie = extractCookiePair(pwdChange1.headers['set-cookie']);
    csrf = pwdChange1.json().csrfToken as string;

    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions).toHaveLength(1);
    expect(userSessions[0]?.mfaVerifiedAt).toBeNull();

    // 4. Verified in-place TOTP enrollment -> sets mfa_verified_at = T_enroll
    clockMs += 10_000;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
          payload: { password: NEW_STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    const totpSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
    });
    expect(totpSetup.statusCode).toBe(200);
    const totpSecret = totpSetup.json().secret as string;

    clockMs += 30_000;
    const enrollTimestampMs = clockMs;
    const enrollCode = await generateTotpCode({ secret: totpSecret, nowMs: clockMs });
    const totpConfirm = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
      payload: { code: enrollCode },
    });
    expect(totpConfirm.statusCode).toBe(200);
    const recoveryCodes = totpConfirm.json().recoveryCodes as string[];

    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(enrollTimestampMs);

    const meAfterMfa = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie },
    });
    expect(meAfterMfa.statusCode).toBe(200);
    expect(meAfterMfa.json().mfa.sessionMfaVerified).toBe(true);

    // 5. Register passkey on verified session -> updates mfa_verified_at to passkey registration time
    clockMs += 30_000;
    const pkRegOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
    });
    expect(pkRegOpts.statusCode).toBe(200);
    const authenticator = new VirtualAuthenticator(user!.id);
    const pkRegTimeMs = clockMs;
    const pkRegVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/verify',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
      payload: {
        label: 'Primary Key',
        response: authenticator.createRegistrationResponse({
          challenge: pkRegOpts.json().options.challenge as string,
          origin: TEST_ORIGIN,
          rpId: TEST_RP_ID,
          userVerified: true,
        }),
      },
    });
    expect(pkRegVerify.statusCode).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(pkRegTimeMs);

    // 6. Password change rotation on an MFA-verified session -> copies the EXACT old timestamp verbatim
    clockMs += 20_000;
    const pwdChange2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password/change',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
      payload: { currentPassword: NEW_STRONG_PASSWORD, newPassword: STRONG_PASSWORD },
    });
    expect(pwdChange2.statusCode).toBe(200);
    cookie = extractCookiePair(pwdChange2.headers['set-cookie']);
    csrf = pwdChange2.json().csrfToken as string;

    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions).toHaveLength(1);
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(pkRegTimeMs);

    // 7. Reauthenticate with TOTP -> updates mfa_verified_at to current time
    clockMs += 35_000;
    const reauthTotpTimeMs = clockMs;
    const reauthTotpCode = await generateTotpCode({ secret: totpSecret, nowMs: clockMs });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
          payload: { password: STRONG_PASSWORD, totpCode: reauthTotpCode },
        })
      ).statusCode,
    ).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(reauthTotpTimeMs);

    // 8. Reauthenticate with UV passkey -> updates mfa_verified_at to current time
    clockMs += 25_000;
    const reauthPkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate/passkey/options',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
    });
    expect(reauthPkOpts.statusCode).toBe(200);
    const reauthPkTimeMs = clockMs;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate/passkey/verify',
          headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
          payload: {
            response: authenticator.createAuthenticationResponse({
              challenge: reauthPkOpts.json().options.challenge as string,
              origin: TEST_ORIGIN,
              rpId: TEST_RP_ID,
              userVerified: true,
            }),
          },
        })
      ).statusCode,
    ).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(reauthPkTimeMs);

    // 9. Login -> pending_challenge (mfa_verified_at IS NULL), then mfa/verify (TOTP + recovery) sets mfa_verified_at
    await appDb.db.delete(sessions).where(eq(sessions.userId, user!.id));
    clockMs += 35_000;
    const challengeLogin1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'mfa-paths@clinic.example', password: STRONG_PASSWORD },
    });
    expect(challengeLogin1.statusCode).toBe(200);
    expect(challengeLogin1.json().status).toBe('mfa_challenge_required');
    const c1Cookie = extractCookiePair(challengeLogin1.headers['set-cookie']);
    const c1Csrf = challengeLogin1.json().csrfToken as string;

    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaStatus).toBe('pending_challenge');
    expect(userSessions[0]?.mfaVerifiedAt).toBeNull();

    clockMs += 5_000;
    const mfaTotpTimeMs = clockMs;
    const mfaCode = await generateTotpCode({ secret: totpSecret, nowMs: clockMs });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/verify',
          headers: { origin: TEST_ORIGIN, cookie: c1Cookie, [CSRF_HEADER_NAME]: c1Csrf },
          payload: { method: 'totp', code: mfaCode },
        })
      ).statusCode,
    ).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaStatus).toBe('verified');
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(mfaTotpTimeMs);

    // 10. mfa/verify with recovery code -> sets mfa_verified_at
    await appDb.db.delete(sessions).where(eq(sessions.userId, user!.id));
    clockMs += 10_000;
    const challengeLoginRec = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'mfa-paths@clinic.example', password: STRONG_PASSWORD },
    });
    const recTimeMs = clockMs;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/verify',
          headers: {
            origin: TEST_ORIGIN,
            cookie: extractCookiePair(challengeLoginRec.headers['set-cookie']),
            [CSRF_HEADER_NAME]: challengeLoginRec.json().csrfToken as string,
          },
          payload: { method: 'recovery_code', code: recoveryCodes[0]! },
        })
      ).statusCode,
    ).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(recTimeMs);

    // 11. mfa/passkey/verify -> sets mfa_verified_at
    await appDb.db.delete(sessions).where(eq(sessions.userId, user!.id));
    clockMs += 10_000;
    const challengeLoginPk = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'mfa-paths@clinic.example', password: STRONG_PASSWORD },
    });
    const pkChallengeCookie = extractCookiePair(challengeLoginPk.headers['set-cookie']);
    const pkChallengeCsrf = challengeLoginPk.json().csrfToken as string;
    const mfaPkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/passkey/options',
      headers: { origin: TEST_ORIGIN, cookie: pkChallengeCookie, [CSRF_HEADER_NAME]: pkChallengeCsrf },
    });
    const mfaPkTimeMs = clockMs;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/passkey/verify',
          headers: { origin: TEST_ORIGIN, cookie: pkChallengeCookie, [CSRF_HEADER_NAME]: pkChallengeCsrf },
          payload: {
            response: authenticator.createAuthenticationResponse({
              challenge: mfaPkOpts.json().options.challenge as string,
              origin: TEST_ORIGIN,
              rpId: TEST_RP_ID,
              userVerified: true,
            }),
          },
        })
      ).statusCode,
    ).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(mfaPkTimeMs);

    // 12. Passwordless UV passkey login -> sets mfa_verified_at
    await appDb.db.delete(sessions).where(eq(sessions.userId, user!.id));
    clockMs += 10_000;
    const pwlessOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
    });
    const pwlessTimeMs = clockMs;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/login/verify',
          headers: { origin: TEST_ORIGIN },
          payload: {
            response: authenticator.createAuthenticationResponse({
              challenge: pwlessOpts.json().options.challenge as string,
              origin: TEST_ORIGIN,
              rpId: TEST_RP_ID,
              userVerified: true,
            }),
          },
        })
      ).statusCode,
    ).toBe(200);
    userSessions = await appDb.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(userSessions[0]?.mfaVerifiedAt?.getTime()).toBe(pwlessTimeMs);

    // 13. pending_setup -> TOTP confirm and pending_setup -> passkey register both set mfa_verified_at
    const [mfaRequiredRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'mandatory_mfa', name: 'Mandatory MFA', requireMfa: true })
      .returning();

    const [setupTotpUser] = await appDb.db
      .insert(users)
      .values({ email: 'setup-totp@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: setupTotpUser!.id, roleId: mfaRequiredRole!.id, branchId: null });

    const setupTotpLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'setup-totp@clinic.example', password: STRONG_PASSWORD },
    });
    expect(setupTotpLogin.json().status).toBe('mfa_setup_required');
    const stRowsBefore = await appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, setupTotpUser!.id));
    expect(stRowsBefore[0]?.mfaStatus).toBe('pending_setup');
    expect(stRowsBefore[0]?.mfaVerifiedAt).toBeNull();

    const stCookie = extractCookiePair(setupTotpLogin.headers['set-cookie']);
    const stCsrf = setupTotpLogin.json().csrfToken as string;
    const stOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: stCookie, [CSRF_HEADER_NAME]: stCsrf },
    });
    clockMs += 30_000;
    const stConfirmTimeMs = clockMs;
    const stCode = await generateTotpCode({ secret: stOpts.json().secret as string, nowMs: clockMs });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/confirm',
          headers: { origin: TEST_ORIGIN, cookie: stCookie, [CSRF_HEADER_NAME]: stCsrf },
          payload: { code: stCode },
        })
      ).statusCode,
    ).toBe(200);
    const stRowsAfter = await appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, setupTotpUser!.id));
    expect(stRowsAfter[0]?.mfaStatus).toBe('verified');
    expect(stRowsAfter[0]?.mfaVerifiedAt?.getTime()).toBe(stConfirmTimeMs);

    const [setupPkUser] = await appDb.db
      .insert(users)
      .values({ email: 'setup-pk@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: setupPkUser!.id, roleId: mfaRequiredRole!.id, branchId: null });

    const setupPkLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'setup-pk@clinic.example', password: STRONG_PASSWORD },
    });
    const spkCookie = extractCookiePair(setupPkLogin.headers['set-cookie']);
    const spkCsrf = setupPkLogin.json().csrfToken as string;
    const spkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: spkCookie, [CSRF_HEADER_NAME]: spkCsrf },
    });
    clockMs += 15_000;
    const spkConfirmTimeMs = clockMs;
    const spkAuth = new VirtualAuthenticator(setupPkUser!.id);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: { origin: TEST_ORIGIN, cookie: spkCookie, [CSRF_HEADER_NAME]: spkCsrf },
          payload: {
            label: 'Setup Key',
            response: spkAuth.createRegistrationResponse({
              challenge: spkOpts.json().options.challenge as string,
              origin: TEST_ORIGIN,
              rpId: TEST_RP_ID,
              userVerified: true,
            }),
          },
        })
      ).statusCode,
    ).toBe(200);
    const spkRowsAfter = await appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, setupPkUser!.id));
    expect(spkRowsAfter[0]?.mfaStatus).toBe('verified');
    expect(spkRowsAfter[0]?.mfaVerifiedAt?.getTime()).toBe(spkConfirmTimeMs);
  }, 15_000);

  it('enforces dual-defense require_mfa: session resolver rejects unverified sessions, and both role toggle and role assignment end them', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    // Give Admin an MFA-verified session too so Admin stays usable when toggling roles
    const adminMfaSession = await createSession(appDb.db, {
      userId: admin.userId,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'admin-mfa',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const adminMfaCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${adminMfaSession.rawToken}`;
    const adminMfaHeaders = {
      origin: TEST_ORIGIN,
      cookie: adminMfaCookie,
      [CSRF_HEADER_NAME]: generateCsrfToken(adminMfaSession.session.id, TEST_CSRF_SECRET),
    };

    // 1. Session resolver rejects a 'verified' session with mfa_verified_at IS NULL when user holds a require_mfa role
    const [strictRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'strict_auditor', name: 'Strict Auditor', requireMfa: true })
      .returning();
    await appDb.db
      .insert(rolePermissions)
      .values({ roleId: strictRole!.id, permission: PLATFORM_PERMISSIONS.AUTH_ROLES_READ });

    const [strictUser] = await appDb.db
      .insert(users)
      .values({ email: 'strict@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: strictUser!.id, roleId: strictRole!.id, branchId: branchA!.id });

    const staleNoMfaSession = await createSession(appDb.db, {
      userId: strictUser!.id,
      mfaStatus: 'verified',
      mfaVerifiedAt: null,
      ipAddress: '127.0.0.1',
      userAgent: 'pre-mfa-browser',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const validMfaSession = await createSession(appDb.db, {
      userId: strictUser!.id,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'mfa-browser',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });

    const staleCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${staleNoMfaSession.rawToken}`;
    const validCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${validMfaSession.rawToken}`;

    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: staleCookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie: staleCookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: validCookie } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie: validCookie } }))
        .statusCode,
    ).toBe(200);

    // 2. Trigger A: Toggling require_mfa false -> true ends mfa_verified_at IS NULL sessions, keeps MFA-verified alive
    const bmRole = await getRoleBySlug('branch_manager');
    const bm = await createAndSignIn(app, 'bm-toggle@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const bmMfaSession = await createSession(appDb.db, {
      userId: bm.userId,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'bm-mfa-device',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const bmMfaCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${bmMfaSession.rawToken}`;

    const toggleRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${bmRole.id}`,
      headers: adminMfaHeaders,
      payload: { requireMfa: true },
    });
    expect(toggleRes.statusCode).toBe(200);
    expect(toggleRes.json().requireMfa).toBe(true);
    expect(toggleRes.json().terminatedSessions).toBe(1);

    // Unverified password session was deleted; MFA-verified session still works
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: bm.cookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: bmMfaCookie } }))
        .statusCode,
    ).toBe(200);

    // 3. Trigger B: Assigning a require_mfa = true role ends target user's mfa_verified_at IS NULL sessions, keeps MFA-verified alive
    const target = await createAndSignIn(app, 'assign-mfa@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const targetMfaSession = await createSession(appDb.db, {
      userId: target.userId,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'target-mfa-device',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const targetMfaCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${targetMfaSession.rawToken}`;

    const assignRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${target.userId}/roles`,
      headers: adminMfaHeaders,
      payload: { roleId: strictRole!.id, branchId: branchA!.id },
    });
    expect(assignRes.statusCode).toBe(201);
    expect(assignRes.json().terminatedSessions).toBe(1);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: target.cookie },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: targetMfaCookie },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('enforces global-Admin-only role CRUD, admin require_mfa-only lock, code-defined permissions, assigned-role delete block, and before/after audits', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hr = await createAndSignIn(app, 'hr@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const bm = await createAndSignIn(app, 'bm@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const staffActor = await createAndSignIn(app, 'staff@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);

    // Custom non-Admin holding auth.roles.manage globally STILL cannot CRUD roles!
    const [globalDelegatorRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'global_role_mgr', name: 'Global Role Mgr', requireMfa: false })
      .returning();
    await appDb.db.insert(rolePermissions).values([
      { roleId: globalDelegatorRole!.id, permission: PLATFORM_PERMISSIONS.AUTH_ROLES_READ },
      { roleId: globalDelegatorRole!.id, permission: PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE },
    ]);
    const nonAdminGlobalMgr = await createAndSignIn(app, 'non-admin-mgr@clinic.example', [
      { roleSlug: 'global_role_mgr', branchId: null },
    ]);

    // GET /roles: Admin, HR, BM allowed; Staff refused 403
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie: admin.cookie } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie: hr.cookie } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/roles', headers: { cookie: bm.cookie } }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/roles',
          headers: { cookie: staffActor.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // Unknown permission string rejected 400
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/roles',
          headers: admin.writeHeaders,
          payload: {
            slug: 'bogus_perm',
            name: 'Bogus Perm Role',
            permissions: ['invented.permission.all'],
          },
        })
      ).statusCode,
    ).toBe(400);

    // Non-Admins (HR, BM, Staff, and even custom global auth.roles.manage holder) refused 403 on POST/PATCH/DELETE /roles
    for (const actor of [hr, bm, staffActor, nonAdminGlobalMgr]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/roles',
            headers: actor.writeHeaders,
            payload: { slug: 'unauth_role', name: 'Unauthorized', permissions: [] },
          })
        ).statusCode,
      ).toBe(403);
    }

    // Global Admin creates custom role (201) + duplicate slug rejected (409)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: admin.writeHeaders,
      payload: {
        slug: 'optometry_lead',
        name: 'Optometry Lead',
        description: 'Branch clinical lead with read-only HR visibility',
        requireMfa: false,
        permissions: [HR_PERMISSIONS.STAFF_READ, PLATFORM_PERMISSIONS.BRANCHES_READ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdRole = createRes.json();
    expect(createdRole.slug).toBe('optometry_lead');
    expect(createdRole.permissions).toEqual([
      HR_PERMISSIONS.STAFF_READ,
      PLATFORM_PERMISSIONS.BRANCHES_READ,
    ]);
    expect(createdRole.assignedUserCount).toBe(0);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/roles',
          headers: admin.writeHeaders,
          payload: { slug: 'optometry_lead', name: 'Duplicate', permissions: [] },
        })
      ).statusCode,
    ).toBe(409);

    // Non-Admins refused PATCH & DELETE on the new role
    for (const actor of [hr, bm, staffActor, nonAdminGlobalMgr]) {
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/v1/roles/${createdRole.id}`,
            headers: actor.writeHeaders,
            payload: { name: 'Hijacked' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/v1/roles/${createdRole.id}`,
            headers: actor.writeHeaders,
          })
        ).statusCode,
      ).toBe(403);
    }

    // Global Admin edits custom role permissions -> audited with before & after permissions
    const updateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${createdRole.id}`,
      headers: admin.writeHeaders,
      payload: {
        name: 'Senior Optometry Lead',
        permissions: [
          PLATFORM_PERMISSIONS.BRANCHES_READ,
          HR_PERMISSIONS.STAFF_READ,
          PLATFORM_PERMISSIONS.AUTH_USERS_READ,
        ],
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().permissions).toEqual([
      PLATFORM_PERMISSIONS.AUTH_USERS_READ,
      HR_PERMISSIONS.STAFF_READ,
      PLATFORM_PERMISSIONS.BRANCHES_READ,
    ]);

    const [updateAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'auth.role.updated'), eq(auditLogs.targetId, createdRole.id)))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(updateAudit?.metadata).toMatchObject({
      before: {
        name: 'Optometry Lead',
        permissions: [HR_PERMISSIONS.STAFF_READ, PLATFORM_PERMISSIONS.BRANCHES_READ],
      },
      after: {
        name: 'Senior Optometry Lead',
        permissions: [
          PLATFORM_PERMISSIONS.AUTH_USERS_READ,
          HR_PERMISSIONS.STAFF_READ,
          PLATFORM_PERMISSIONS.BRANCHES_READ,
        ],
      },
    });

    // Administrator role: ONLY requireMfa can be changed; name/slug/description/permissions locked (403); delete locked (403)
    const adminRoleRow = await getRoleBySlug(ADMIN_ROLE_SLUG);
    // Give Admin an MFA-verified session before enabling requireMfa on admin!
    const adminMfa = await createSession(appDb.db, {
      userId: admin.userId,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'admin-mfa',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const adminMfaHeaders = {
      origin: TEST_ORIGIN,
      cookie: `${getSessionCookieName({ COOKIE_SECURE: false })}=${adminMfa.rawToken}`,
      [CSRF_HEADER_NAME]: generateCsrfToken(adminMfa.session.id, TEST_CSRF_SECRET),
    };

    for (const forbiddenBody of [
      { name: 'Super Admin' },
      { slug: 'super_admin' },
      { description: 'Changed description' },
      { permissions: [PLATFORM_PERMISSIONS.BRANCHES_READ] },
      { name: 'Administrator', requireMfa: true },
    ]) {
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/v1/roles/${adminRoleRow.id}`,
            headers: adminMfaHeaders,
            payload: forbiddenBody,
          })
        ).statusCode,
      ).toBe(403);
    }

    const adminMfaToggle = await app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${adminRoleRow.id}`,
      headers: adminMfaHeaders,
      payload: { requireMfa: true },
    });
    expect(adminMfaToggle.statusCode).toBe(200);
    expect(adminMfaToggle.json().requireMfa).toBe(true);
    expect(adminMfaToggle.json().permissions).toHaveLength(ALL_PERMISSIONS.length);
    // Admin's password-only login session was terminated while adminMfa survived
    expect(adminMfaToggle.json().terminatedSessions).toBe(1);

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/roles/${adminRoleRow.id}`,
          headers: adminMfaHeaders,
        })
      ).statusCode,
    ).toBe(403);

    // Assigned custom role cannot be deleted (409); once unassigned, delete succeeds (200)
    const assignForDeleteTest = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${staffActor.userId}/roles`,
      headers: adminMfaHeaders,
      payload: { roleId: createdRole.id, branchId: branchA!.id },
    });
    expect(assignForDeleteTest.statusCode).toBe(201);
    const assignedId = assignForDeleteTest.json().assignment.id as string;

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/roles/${createdRole.id}`,
          headers: adminMfaHeaders,
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/users/${staffActor.userId}/roles/${assignedId}`,
          headers: adminMfaHeaders,
        })
      ).statusCode,
    ).toBe(200);

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/roles/${createdRole.id}`,
      headers: adminMfaHeaders,
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json()).toEqual({ deleted: true, roleId: createdRole.id });
  });

  it('enforces role assignment/revocation policy, non-Admin home-branch & listing scope, and inactive branch refusal', async () => {
    const app = await setupApp();
    const [branchA, branchB, inactiveBranch] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
        { code: 'OLD', name: 'Closed Annex', isActive: false },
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

    // Create Staff A (home branch A) and Staff B (home branch B), plus inactive Staff C (home branch A)
    const [userA, userB, userC] = await appDb.db
      .insert(users)
      .values([
        { email: 'alice@clinic.example', passwordHash, isActive: true },
        { email: 'bob@clinic.example', passwordHash, isActive: true },
        { email: 'charlie@clinic.example', passwordHash, isActive: true },
      ])
      .returning();

    await appDb.db.insert(staff).values([
      {
        branchId: branchA!.id,
        userId: userA!.id,
        employeeCode: 'EMP-A',
        firstName: 'Alice',
        lastName: 'Main',
        email: 'alice@clinic.example',
        jobTitle: 'Optometrist',
        isActive: true,
      },
      {
        branchId: branchB!.id,
        userId: userB!.id,
        employeeCode: 'EMP-B',
        firstName: 'Bob',
        lastName: 'North',
        email: 'bob@clinic.example',
        jobTitle: 'Optometrist',
        isActive: true,
      },
      {
        branchId: branchA!.id,
        userId: userC!.id,
        employeeCode: 'EMP-C',
        firstName: 'Charlie',
        lastName: 'Former',
        email: 'charlie@clinic.example',
        jobTitle: 'Receptionist',
        isActive: false,
        deactivatedAt: getNow(),
      },
    ]);

    const adminRole = await getRoleBySlug(ADMIN_ROLE_SLUG);
    const hrRole = await getRoleBySlug('hr');
    const bmRole = await getRoleBySlug('branch_manager');
    const staffRole = await getRoleBySlug('staff');

    // Custom role with platform.branches.manage (permission HR does NOT hold)
    const [branchMgrPlusRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'branch_ops', name: 'Branch Ops', requireMfa: false })
      .returning();
    await appDb.db
      .insert(rolePermissions)
      .values({ roleId: branchMgrPlusRole!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_MANAGE });

    // 1. HR-A CAN assign branch_manager & staff at Branch A to Staff A (home branch A)
    const assignBm = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userA!.id}/roles`,
      headers: hrA.writeHeaders,
      payload: { roleId: bmRole.id, branchId: branchA!.id },
    });
    expect(assignBm.statusCode).toBe(201);
    const bmAssignmentId = assignBm.json().assignment.id as string;
    expect(assignBm.json().assignment.branchName).toBe('Main Clinic');
    expect(assignBm.json().assignment.branchCode).toBe('MAIN');

    // Duplicate assignment returns 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${userA!.id}/roles`,
          headers: hrA.writeHeaders,
          payload: { roleId: bmRole.id, branchId: branchA!.id },
        })
      ).statusCode,
    ).toBe(409);

    // 2. HR-A REFUSED (403) assigning:
    //    - hr (contains auth.roles.manage)
    //    - admin
    //    - all-branches (branchId: null)
    //    - Branch B
    //    - role with permission HR doesn't hold (platform.branches.manage)
    //    - self
    //    - Staff B (home branch is Branch B, outside HR-A's auth.roles.manage scope — even when assigning at Branch A!)
    //    - standalone Admin user (no staff record)
    const refusedCases = [
      { userId: userA!.id, roleId: hrRole.id, branchId: branchA!.id },
      { userId: userA!.id, roleId: adminRole.id, branchId: branchA!.id },
      { userId: userA!.id, roleId: bmRole.id, branchId: null },
      { userId: userA!.id, roleId: bmRole.id, branchId: branchB!.id },
      { userId: userA!.id, roleId: branchMgrPlusRole!.id, branchId: branchA!.id },
      { userId: hrA.userId, roleId: staffRole.id, branchId: branchA!.id },
      { userId: userB!.id, roleId: staffRole.id, branchId: branchA!.id },
      { userId: admin.userId, roleId: staffRole.id, branchId: branchA!.id },
    ];
    for (const c of refusedCases) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/users/${c.userId}/roles`,
            headers: hrA.writeHeaders,
            payload: { roleId: c.roleId, branchId: c.branchId },
          })
        ).statusCode,
      ).toBe(403);
    }

    // 3. Inactive staff (409) and inactive branch (409) are refused
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${userC!.id}/roles`,
          headers: hrA.writeHeaders,
          payload: { roleId: staffRole.id, branchId: branchA!.id },
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${userA!.id}/roles`,
          headers: admin.writeHeaders,
          payload: { roleId: staffRole.id, branchId: inactiveBranch!.id },
        })
      ).statusCode,
    ).toBe(409);

    // 4. Admin grants User A an hr role at Branch A, a staff role at Branch B, and a global staff role
    const assignHrByAdmin = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userA!.id}/roles`,
      headers: admin.writeHeaders,
      payload: { roleId: hrRole.id, branchId: branchA!.id },
    });
    expect(assignHrByAdmin.statusCode).toBe(201);
    const hrAssignmentId = assignHrByAdmin.json().assignment.id as string;

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${userA!.id}/roles`,
          headers: admin.writeHeaders,
          payload: { roleId: staffRole.id, branchId: branchB!.id },
        })
      ).statusCode,
    ).toBe(201);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${userA!.id}/roles`,
          headers: admin.writeHeaders,
          payload: { roleId: staffRole.id, branchId: null },
        })
      ).statusCode,
    ).toBe(201);

    // 5. GET /users/:userId/roles:
    //    - Admin sees all 4 assignments (Branch A bm, Branch A hr, Branch B staff, global staff)
    //    - HR-A and BM-A see ONLY Branch A assignments (2) — global and Branch B are hidden!
    //    - Staff Only gets 403
    const adminListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${userA!.id}/roles`,
      headers: { cookie: admin.cookie },
    });
    expect(adminListRes.statusCode).toBe(200);
    expect(adminListRes.json().assignments).toHaveLength(4);

    for (const viewer of [hrA, bmA]) {
      const scopedListRes = await app.inject({
        method: 'GET',
        url: `/api/v1/users/${userA!.id}/roles`,
        headers: { cookie: viewer.cookie },
      });
      expect(scopedListRes.statusCode).toBe(200);
      const list = scopedListRes.json().assignments as Array<{ branchId: string | null }>;
      expect(list).toHaveLength(2);
      expect(list.every((item) => item.branchId === branchA!.id)).toBe(true);
    }

    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/users/${userA!.id}/roles`,
          headers: { cookie: staffOnly.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // 6. Revocation rules:
    //    - HR-A CANNOT revoke User A's hr assignment (403 — contains auth.roles.manage)
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/users/${userA!.id}/roles/${hrAssignmentId}`,
          headers: hrA.writeHeaders,
        })
      ).statusCode,
    ).toBe(403);

    //    - HR-A CAN revoke User A's branch_manager assignment at Branch A (200) + before/after audited
    const revokeBmRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${userA!.id}/roles/${bmAssignmentId}`,
      headers: hrA.writeHeaders,
    });
    expect(revokeBmRes.statusCode).toBe(200);
    expect(revokeBmRes.json()).toMatchObject({
      revoked: true,
      assignmentId: bmAssignmentId,
      userId: userA!.id,
      roleId: bmRole.id,
      branchId: branchA!.id,
    });

    const [revokeAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'auth.user_role.revoked'), eq(auditLogs.targetId, userA!.id)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(revokeAudit?.metadata).toMatchObject({
      roleSlug: 'branch_manager',
      branchId: branchA!.id,
      rolePermissions: [
        PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
        PLATFORM_PERMISSIONS.AUTH_USERS_READ,
        HR_PERMISSIONS.STAFF_READ,
        PLATFORM_PERMISSIONS.BRANCHES_READ,
      ],
    });
    expect(Array.isArray((revokeAudit?.metadata as Record<string, unknown>).beforePermissions)).toBe(
      true,
    );
    expect(Array.isArray((revokeAudit?.metadata as Record<string, unknown>).afterPermissions)).toBe(
      true,
    );
  });

  it('locks target users row FOR UPDATE during role assignment so it cannot race an invited user email change', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);

    // Create an unactivated invited staff member (password_hash IS NULL)
    const createStaffRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-INV',
        firstName: 'Invited',
        lastName: 'Clinician',
        email: 'invited.orig@clinic.example',
        jobTitle: 'Optometrist',
        createLogin: true,
      },
    });
    expect(createStaffRes.statusCode).toBe(201);
    const staffId = createStaffRes.json().id as string;
    const invitedUserId = createStaffRes.json().userId as string;
    const staffRole = await getRoleBySlug('staff');
    const hrRole = await getRoleBySlug('hr');

    // Part 1: Direct row-lock proof — hold FOR UPDATE on target users row and fire POST /users/:userId/roles;
    // role assignment MUST block until our lock commits.
    const lockClient = await appDb.pool.connect();
    let assignmentResolvedEarly = false;
    try {
      await lockClient.query('BEGIN');
      await lockClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [invitedUserId]);

      const pendingAssign = app
        .inject({
          method: 'POST',
          url: `/api/v1/users/${invitedUserId}/roles`,
          headers: admin.writeHeaders,
          payload: {
            roleId: staffRole.id,
            branchId: branchA!.id,
            expectedLoginEmail: 'invited.orig@clinic.example',
          },
        })
        .then((res) => {
          assignmentResolvedEarly = true;
          return res;
        });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(assignmentResolvedEarly).toBe(false);

      await lockClient.query('COMMIT');
      const assignResult = await pendingAssign;
      expect(assignResult.statusCode).toBe(201);
    } finally {
      await lockClient.query('ROLLBACK').catch(() => {});
      lockClient.release();
    }

    // Part 2: Concurrent race — Admin assigns `hr` confirming `invited.orig@clinic.example` while
    // HR attempts to swap the unactivated user's email. Serialization on `users FOR UPDATE` +
    // fail-closed `expectedLoginEmail` guarantees strictly ONE succeeds:
    //   - If `hr` commits first (201), HR's email swap MUST fail with 403 (cannot swap unrevokable role).
    //   - If email swap commits first (200), Admin's grant MUST fail with 409 (confirmed email no longer matches).
    const [assignHrRes, emailSwapRes] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/users/${invitedUserId}/roles`,
        headers: admin.writeHeaders,
        payload: {
          roleId: hrRole.id,
          branchId: branchA!.id,
          expectedLoginEmail: 'invited.orig@clinic.example',
        },
      }),
      app.inject({
        method: 'PATCH',
        url: `/api/v1/staff/${staffId}`,
        headers: hrA.writeHeaders,
        payload: { email: 'invited.swapped@clinic.example' },
      }),
    ]);

    const hrWon = assignHrRes.statusCode === 201 && emailSwapRes.statusCode === 403;
    const swapWon = assignHrRes.statusCode === 409 && emailSwapRes.statusCode === 200;
    expect(hrWon || swapWon).toBe(true);

    if (hrWon) {
      // After the `hr` role is committed, a subsequent HR email swap is ALWAYS refused 403
      const postHrSwap = await app.inject({
        method: 'PATCH',
        url: `/api/v1/staff/${staffId}`,
        headers: hrA.writeHeaders,
        payload: { email: 'invited.blocked@clinic.example' },
      });
      expect(postHrSwap.statusCode).toBe(403);
    } else {
      // Swap won: target user MUST NOT hold `hr`
      const rolesAfterSwap = await appDb.db
        .select({ roleId: userRoles.roleId })
        .from(userRoles)
        .where(and(eq(userRoles.userId, invitedUserId), eq(userRoles.roleId, hrRole.id)));
      expect(rolesAfterSwap).toHaveLength(0);
    }
  });

  it('requires matching expectedLoginEmail (fail closed) when assigning roles to passwordless users and refuses stale email after swap', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);

    const createStaffRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-NO-PW',
        firstName: 'Pending',
        lastName: 'Doctor',
        email: 'pending.doc@clinic.example',
        jobTitle: 'Optometrist',
        createLogin: true,
      },
    });
    expect(createStaffRes.statusCode).toBe(201);
    const invitedUserId = createStaffRes.json().userId as string;

    const staffRole = await getRoleBySlug('staff');
    const bmRole = await getRoleBySlug('branch_manager');
    const hrRole = await getRoleBySlug('hr');

    // 1. Missing expectedLoginEmail when password_hash IS NULL -> fail closed (409)
    const missingRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${invitedUserId}/roles`,
      headers: admin.writeHeaders,
      payload: { roleId: staffRole.id, branchId: branchA!.id },
    });
    expect(missingRes.statusCode).toBe(409);
    expect(missingRes.json().error.message).toContain('has not set a password yet');

    // 2. Mismatched expectedLoginEmail -> refused (409)
    const mismatchRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${invitedUserId}/roles`,
      headers: admin.writeHeaders,
      payload: {
        roleId: staffRole.id,
        branchId: branchA!.id,
        expectedLoginEmail: 'someone.else@clinic.example',
      },
    });
    expect(mismatchRes.statusCode).toBe(409);
    expect(mismatchRes.json().error.message).toContain('no longer matches');

    // 3. Invalid email format -> 400 VALIDATION_ERROR
    const invalidEmailRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${invitedUserId}/roles`,
      headers: admin.writeHeaders,
      payload: {
        roleId: staffRole.id,
        branchId: branchA!.id,
        expectedLoginEmail: 'not-an-email',
      },
    });
    expect(invalidEmailRes.statusCode).toBe(400);

    // Zero roles should have been granted by any refused attempt
    expect(
      await appDb.db.select().from(userRoles).where(eq(userRoles.userId, invitedUserId)),
    ).toHaveLength(0);

    // 4. Matching expectedLoginEmail (case-insensitive / trimmed) -> succeeds (201) + audited
    const matchedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${invitedUserId}/roles`,
      headers: admin.writeHeaders,
      payload: {
        roleId: staffRole.id,
        branchId: branchA!.id,
        expectedLoginEmail: '  PENDING.DOC@CLINIC.EXAMPLE  ',
      },
    });
    expect(matchedRes.statusCode).toBe(201);

    const [auditRow] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'auth.user_role.assigned'), eq(auditLogs.targetId, invitedUserId)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect((auditRow?.metadata as Record<string, unknown>).confirmedLoginEmail).toBe(
      'pending.doc@clinic.example',
    );

    // 5. Deterministic forced-ordering swap: hold users FOR UPDATE, update users.email,
    //    start role assignment with old expectedLoginEmail (blocks on lock), then commit swap.
    //    Assignment MUST see the newly committed email and refuse with 409!
    const swapClient = await appDb.pool.connect();
    let assignFinishedBeforeCommit = false;
    try {
      await swapClient.query('BEGIN');
      await swapClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [invitedUserId]);
      await swapClient.query('UPDATE users SET email = $1 WHERE id = $2', [
        'reassigned.doc@clinic.example',
        invitedUserId,
      ]);

      const blockedAssign = app
        .inject({
          method: 'POST',
          url: `/api/v1/users/${invitedUserId}/roles`,
          headers: admin.writeHeaders,
          payload: {
            roleId: hrRole.id,
            branchId: branchA!.id,
            expectedLoginEmail: 'pending.doc@clinic.example',
          },
        })
        .then((res) => {
          assignFinishedBeforeCommit = true;
          return res;
        });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(assignFinishedBeforeCommit).toBe(false);

      await swapClient.query('COMMIT');
      const postSwapAssign = await blockedAssign;
      expect(postSwapAssign.statusCode).toBe(409);
      expect(postSwapAssign.json().error.message).toContain('no longer matches');
    } finally {
      await swapClient.query('ROLLBACK').catch(() => {});
      swapClient.release();
    }

    // Confirm `hr` role was NOT granted after the forced swap
    expect(
      await appDb.db
        .select()
        .from(userRoles)
        .where(and(eq(userRoles.userId, invitedUserId), eq(userRoles.roleId, hrRole.id))),
    ).toHaveLength(0);

    // 6. Once password is set, omitting expectedLoginEmail succeeds, while sending a stale
    //    expectedLoginEmail is still refused (409) and matching expectedLoginEmail succeeds (201).
    await appDb.db
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, invitedUserId));

    const staleAfterActivate = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${invitedUserId}/roles`,
      headers: admin.writeHeaders,
      payload: {
        roleId: bmRole.id,
        branchId: branchA!.id,
        expectedLoginEmail: 'pending.doc@clinic.example',
      },
    });
    expect(staleAfterActivate.statusCode).toBe(409);

    const noEmailAfterActivate = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${invitedUserId}/roles`,
      headers: admin.writeHeaders,
      payload: {
        roleId: bmRole.id,
        branchId: branchA!.id,
      },
    });
    expect(noEmailAfterActivate.statusCode).toBe(201);
  });

  it('locks the shared admin role row FOR UPDATE so concurrent revoke and disable can never leave zero active global Admins', async () => {
    const app = await setupApp();
    const adminRole = await getRoleBySlug(ADMIN_ROLE_SLUG);

    const admin1 = await createAndSignIn(app, 'admin1@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const admin2 = await createAndSignIn(app, 'admin2@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);

    const [admin2Assignment] = await appDb.db
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(
        and(
          eq(userRoles.userId, admin2.userId),
          eq(userRoles.roleId, adminRole.id),
          isNull(userRoles.branchId),
        ),
      )
      .limit(1);
    expect(admin2Assignment).toBeDefined();

    // Sole-admin direct check once only 1 remains, plus real concurrent race with 2 active Admins:
    // Admin 1 tries to revoke Admin 2's global admin role AT THE SAME TIME Admin 2 disables Admin 1.
    // Both lock `roles WHERE slug = 'admin' FOR UPDATE`; strictly ONE succeeds and ONE fails with 409!
    const auditService = createAuditService(appDb.db);
    const platformUserService = createPlatformUserService(appDb.db, auditService);

    const [revokeOutcome, disableOutcome] = await Promise.allSettled([
      app.inject({
        method: 'DELETE',
        url: `/api/v1/users/${admin2.userId}/roles/${admin2Assignment!.id}`,
        headers: admin1.writeHeaders,
      }),
      platformUserService.disableUserAndDeleteSessions(admin1.userId, admin2.userId, {
        reason: 'Concurrent last-admin race test',
      }),
    ]);

    const revokeSucceeded =
      revokeOutcome.status === 'fulfilled' && revokeOutcome.value.statusCode === 200;
    const revokeRefused =
      revokeOutcome.status === 'fulfilled' &&
      [401, 403, 409].includes(revokeOutcome.value.statusCode);

    const disableSucceeded =
      disableOutcome.status === 'fulfilled' && disableOutcome.value.disabled === true;
    const disableRefused =
      disableOutcome.status === 'rejected' &&
      typeof disableOutcome.reason === 'object' &&
      disableOutcome.reason !== null &&
      'statusCode' in disableOutcome.reason &&
      [403, 409].includes((disableOutcome.reason as { statusCode?: number }).statusCode ?? 0);

    // Strictly one succeeded and the other was refused (401/403 from live caller re-check or 409 last-Admin)!
    expect(revokeSucceeded !== disableSucceeded).toBe(true);
    expect(revokeSucceeded ? disableRefused : revokeRefused).toBe(true);

    // Database MUST still have at least 1 active global Admin!
    const remainingActiveAdmins = await appDb.db
      .selectDistinct({ userId: users.id })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .where(
        and(
          eq(users.isActive, true),
          eq(userRoles.roleId, adminRole.id),
          isNull(userRoles.branchId),
        ),
      );
    expect(remainingActiveAdmins.length).toBe(1);

    // Self-revocation is always refused (403), and missing CSRF token on role routes is refused (403)
    const survivingAdmin =
      remainingActiveAdmins[0]!.userId === admin1.userId ? admin1 : admin2;
    const [survivingAssignment] = await appDb.db
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(
        and(
          eq(userRoles.userId, survivingAdmin.userId),
          eq(userRoles.roleId, adminRole.id),
          isNull(userRoles.branchId),
        ),
      )
      .limit(1);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/users/${survivingAdmin.userId}/roles/${survivingAssignment!.id}`,
          headers: survivingAdmin.writeHeaders,
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/roles',
          headers: { origin: TEST_ORIGIN, cookie: survivingAdmin.cookie },
          payload: { slug: 'no_csrf', name: 'No CSRF', permissions: [] },
        })
      ).statusCode,
    ).toBe(403);
  });
});
