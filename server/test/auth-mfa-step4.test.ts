import { ADMIN_ROLE_SLUG, HR_PERMISSIONS } from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createAuditService } from '../src/platform/audit/index.js';
import {
  cleanupExpiredWebAuthnChallenges,
  createSession,
  CSRF_HEADER_NAME,
  generateCsrfToken,
  generateTotpCode,
  getSessionCookieName,
  hashPassword,
  operatorResetUserMfa,
  parseResetMfaArgs,
  RATE_LIMIT_POLICIES,
  WEBAUTHN_CHALLENGE_TTL_MS,
} from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';
import {
  assertTestDatabaseUrl,
  auditLogs,
  createDatabase,
  rolePermissions,
  roles,
  runMigrations,
  sessions,
  userPasskeys,
  userRecoveryCodes,
  userRoles,
  users,
  userTotp,
  webauthnChallenges,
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

const TEST_MFA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_CSRF_SECRET = 'step4-test-csrf-secret-value-at-least-32-chars-long';
const TEST_ORIGIN = 'http://localhost:5173';
const TEST_RP_ID = 'localhost';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
const NEW_STRONG_PASSWORD = 'Updated-Clinic-Password-2027!';

function makeConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_DATABASE_URL,
    CORS_ORIGIN: TEST_ORIGIN,
    APP_ORIGIN: TEST_ORIGIN,
    WEBAUTHN_RP_ID: TEST_RP_ID,
    WEBAUTHN_RP_NAME: 'Eye Clinic ERP',
    CSRF_SECRET: TEST_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: TEST_MFA_KEY,
    COOKIE_SECURE: 'false',
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): {
  pair: string;
  raw: string;
} {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Expected Set-Cookie header');
  return { pair: raw.split(';', 1)[0]!, raw };
}

describe('Phase 2 Step 4: TOTP, recovery codes, passkeys, session rotation, and Admin MFA reset', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let currentTimeMs: number;

  const getNow = () => new Date(currentTimeMs);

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

  async function loginPassword(app: FastifyInstance, email: string, password = STRONG_PASSWORD) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email, password },
    });
  }

  async function reauthPassword(
    app: FastifyInstance,
    cookie: string,
    csrf: string,
    password = STRONG_PASSWORD,
    extra: { totpCode?: string; recoveryCode?: string } = {},
  ) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate',
      headers: { origin: TEST_ORIGIN, cookie, [CSRF_HEADER_NAME]: csrf },
      payload: { password, ...extra },
    });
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
    currentTimeMs = Date.parse('2026-12-29T08:00:00.000Z');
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

  it('handles TOTP setup/confirm, pending_setup rotation, challenge rotation, replay rejection, recovery codes, and disable rules', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [mfaRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'clinician_mfa', name: 'Clinician', requireMfa: true })
      .returning();
    await appDb.db
      .insert(rolePermissions)
      .values({ roleId: mfaRole!.id, permission: HR_PERMISSIONS.STAFF_READ });

    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'doctor@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: user!.id, roleId: mfaRole!.id, branchId: null });

    // 1. Login enters pending_setup because role requires MFA
    const login1 = await loginPassword(app, 'doctor@clinic.example');
    expect(login1.statusCode).toBe(200);
    expect(login1.json().status).toBe('mfa_setup_required');
    const setupCookie = extractCookiePair(login1.headers['set-cookie']);
    const setupCsrf = login1.json().csrfToken as string;

    // 2. Start TOTP setup during pending_setup
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
    });
    expect(setupRes.statusCode).toBe(200);
    expect(setupRes.headers['cache-control']).toBe('no-store');
    const totpSecret = setupRes.json().secret as string;
    expect(setupRes.json().otpauthUri).toContain('otpauth://totp/');

    // Wrong code fails confirm
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/confirm',
          headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
          payload: { code: '000000' },
        })
      ).statusCode,
    ).toBe(401);

    // Valid code enables TOTP, generates 10 80-bit recovery codes, and ROTATES pending_setup -> verified session
    const enrollCode = await generateTotpCode({ secret: totpSecret, nowMs: currentTimeMs });
    const confirmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
      payload: { code: enrollCode },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.headers['cache-control']).toBe('no-store');
    const recoveryCodes = confirmRes.json().recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);
    const verifiedCookie = extractCookiePair(confirmRes.headers['set-cookie']);
    const verifiedCsrf = confirmRes.json().csrfToken as string;
    expect(verifiedCookie.pair).not.toBe(setupCookie.pair);

    // Old pending_setup cookie is now dead (401)
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: setupCookie.pair } }))
        .statusCode,
    ).toBe(401);

    // New rotated cookie is verified
    const meVerified = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: verifiedCookie.pair },
    });
    expect(meVerified.statusCode).toBe(200);
    expect(meVerified.json().mfaStatus).toBe('verified');

    // Cannot disable TOTP when role requires MFA and no passkey exists (409)
    const disableBlocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/disable',
      headers: {
        origin: TEST_ORIGIN,
        cookie: verifiedCookie.pair,
        [CSRF_HEADER_NAME]: verifiedCsrf,
      },
    });
    expect(disableBlocked.statusCode).toBe(409);

    // 3. New password login triggers pending_challenge
    const login2 = await loginPassword(app, 'doctor@clinic.example');
    expect(login2.statusCode).toBe(200);
    expect(login2.json().status).toBe('mfa_challenge_required');
    const challengeCookie = extractCookiePair(login2.headers['set-cookie']);
    const challengeCsrf = login2.json().csrfToken as string;

    // pending_challenge session is FORBIDDEN from enrolling TOTP or passkeys (prevents bypass)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/setup',
          headers: {
            origin: TEST_ORIGIN,
            cookie: challengeCookie.pair,
            [CSRF_HEADER_NAME]: challengeCsrf,
          },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/options',
          headers: {
            origin: TEST_ORIGIN,
            cookie: challengeCookie.pair,
            [CSRF_HEADER_NAME]: challengeCsrf,
          },
        })
      ).statusCode,
    ).toBe(403);

    // Reusing the enrollment TOTP code is REJECTED (401)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/verify',
          headers: {
            origin: TEST_ORIGIN,
            cookie: challengeCookie.pair,
            [CSRF_HEADER_NAME]: challengeCsrf,
          },
          payload: { method: 'totp', code: enrollCode },
        })
      ).statusCode,
    ).toBe(401);

    // Advance 30s -> next TOTP succeeds and ROTATES session + CSRF token
    currentTimeMs += 30_000;
    const nextCode = await generateTotpCode({ secret: totpSecret, nowMs: currentTimeMs });
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      headers: {
        origin: TEST_ORIGIN,
        cookie: challengeCookie.pair,
        [CSRF_HEADER_NAME]: challengeCsrf,
      },
      payload: { method: 'totp', code: nextCode },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().status).toBe('authenticated');
    const rotatedCookie2 = extractCookiePair(verifyRes.headers['set-cookie']);
    const rotatedCsrf2 = verifyRes.json().csrfToken as string;
    expect(rotatedCookie2.pair).not.toBe(challengeCookie.pair);
    expect(rotatedCsrf2).not.toBe(challengeCsrf);

    // Old pending_challenge cookie is deleted
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: challengeCookie.pair },
        })
      ).statusCode,
    ).toBe(401);

    // Old pending_challenge CSRF token fails against the rotated verified session
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/logout',
          headers: {
            origin: TEST_ORIGIN,
            cookie: rotatedCookie2.pair,
            [CSRF_HEADER_NAME]: challengeCsrf,
          },
        })
      ).statusCode,
    ).toBe(403);

    // 4. Recovery code single-use challenge + status + regenerate
    const login3 = await loginPassword(app, 'doctor@clinic.example');
    const challengeCookie3 = extractCookiePair(login3.headers['set-cookie']);
    const challengeCsrf3 = login3.json().csrfToken as string;

    const recoveryOk = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      headers: {
        origin: TEST_ORIGIN,
        cookie: challengeCookie3.pair,
        [CSRF_HEADER_NAME]: challengeCsrf3,
      },
      payload: { method: 'recovery_code', code: recoveryCodes[0]! },
    });
    expect(recoveryOk.statusCode).toBe(200);
    const cookieAfterRecovery = extractCookiePair(recoveryOk.headers['set-cookie']);
    const csrfAfterRecovery = recoveryOk.json().csrfToken as string;

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/mfa/recovery-codes/status',
      headers: { cookie: cookieAfterRecovery.pair },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().remainingCount).toBe(9);

    // Reusing the same recovery code fails
    const login4 = await loginPassword(app, 'doctor@clinic.example');
    const challengeCookie4 = extractCookiePair(login4.headers['set-cookie']);
    const challengeCsrf4 = login4.json().csrfToken as string;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/verify',
          headers: {
            origin: TEST_ORIGIN,
            cookie: challengeCookie4.pair,
            [CSRF_HEADER_NAME]: challengeCsrf4,
          },
          payload: { method: 'recovery_code', code: recoveryCodes[0]! },
        })
      ).statusCode,
    ).toBe(401);

    // Regenerate requires fresh reauth (already freshly reauthed from MFA verify above)
    const regenRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/recovery-codes/regenerate',
      headers: {
        origin: TEST_ORIGIN,
        cookie: cookieAfterRecovery.pair,
        [CSRF_HEADER_NAME]: csrfAfterRecovery,
      },
    });
    expect(regenRes.statusCode).toBe(200);
    expect(regenRes.headers['cache-control']).toBe('no-store');
    expect(regenRes.json().recoveryCodes).toHaveLength(10);

    // After reauth window expires, regenerate fails with 403
    currentTimeMs += 5 * 60 * 1000 + 1000;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/recovery-codes/regenerate',
          headers: {
            origin: TEST_ORIGIN,
            cookie: cookieAfterRecovery.pair,
            [CSRF_HEADER_NAME]: csrfAfterRecovery,
          },
        })
      ).statusCode,
    ).toBe(403);
  }, 15_000);

  it('supports passkey registration (pending_setup rotation), passwordless login, MFA challenge, re-auth, UV enforcement, and deletion rules', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [mfaRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'passkey_role', name: 'Passkey Role', requireMfa: true })
      .returning();

    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'passkey@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: user!.id, roleId: mfaRole!.id, branchId: null });

    const authenticator = new VirtualAuthenticator(user!.id);

    // 1. Login -> pending_setup
    const login1 = await loginPassword(app, 'passkey@clinic.example');
    expect(login1.json().status).toBe('mfa_setup_required');
    const setupCookie = extractCookiePair(login1.headers['set-cookie']);
    const setupCsrf = login1.json().csrfToken as string;

    // 2. Reject registration when UV=0 (userVerified = false)
    const regOptsBad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
    });
    expect(regOptsBad.statusCode).toBe(200);
    const badRegPayload = authenticator.createRegistrationResponse({
      challenge: regOptsBad.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: false,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
          payload: { label: 'Bad Key', response: badRegPayload },
        })
      ).statusCode,
    ).toBe(401);

    // 3. Succeed registration with UV=1 -> rotates pending_setup to verified + generates recovery codes
    const regOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
    });
    const goodRegPayload = authenticator.createRegistrationResponse({
      challenge: regOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
      counter: 1,
    });
    const regVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/verify',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
      payload: { label: 'Clinic Laptop', response: goodRegPayload },
    });
    expect(regVerify.statusCode).toBe(200);
    expect(regVerify.headers['cache-control']).toBe('no-store');
    expect(regVerify.json().recoveryCodes).toHaveLength(10);
    const passkeyId = regVerify.json().passkey.id as string;
    const verifiedCookie = extractCookiePair(regVerify.headers['set-cookie']);
    const verifiedCsrf = regVerify.json().csrfToken as string;
    expect(verifiedCookie.pair).not.toBe(setupCookie.pair);

    // 4. Listing passkeys does not leak publicKey
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/passkeys',
      headers: { cookie: verifiedCookie.pair },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().passkeys).toHaveLength(1);
    expect(listRes.json().passkeys[0]).not.toHaveProperty('publicKey');

    // Cannot delete the only passkey when role requires MFA (409)
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/auth/passkeys/${passkeyId}`,
          headers: {
            origin: TEST_ORIGIN,
            cookie: verifiedCookie.pair,
            [CSRF_HEADER_NAME]: verifiedCsrf,
          },
        })
      ).statusCode,
    ).toBe(409);

    // 5. Passwordless login: UV=0 rejected, UV=1 succeeds & increments counter, challenge replay rejected
    const pwlessOptsBad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
    });
    const badAssertion = authenticator.createAuthenticationResponse({
      challenge: pwlessOptsBad.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: false,
      counter: 2,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/login/verify',
          headers: { origin: TEST_ORIGIN },
          payload: { response: badAssertion },
        })
      ).statusCode,
    ).toBe(401);

    const pwlessOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
    });
    const goodAssertion = authenticator.createAuthenticationResponse({
      challenge: pwlessOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
      counter: 3,
    });
    const pwlessLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/verify',
      headers: { origin: TEST_ORIGIN },
      payload: { response: goodAssertion },
    });
    expect(pwlessLogin.statusCode).toBe(200);
    expect(pwlessLogin.json().status).toBe('authenticated');

    // Replaying the same assertion/challenge fails
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/login/verify',
          headers: { origin: TEST_ORIGIN },
          payload: { response: goodAssertion },
        })
      ).statusCode,
    ).toBe(401);

    // Non-increasing counter (cloned key) fails
    const cloneOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
    });
    const cloneAssertion = authenticator.createAuthenticationResponse({
      challenge: cloneOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
      counter: 3,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/login/verify',
          headers: { origin: TEST_ORIGIN },
          payload: { response: cloneAssertion },
        })
      ).statusCode,
    ).toBe(401);

    // 6. Passkey MFA challenge rotates session
    const loginPending = await loginPassword(app, 'passkey@clinic.example');
    expect(loginPending.json().status).toBe('mfa_challenge_required');
    const pendingCookie = extractCookiePair(loginPending.headers['set-cookie']);
    const pendingCsrf = loginPending.json().csrfToken as string;

    const mfaOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/passkey/options',
      headers: { origin: TEST_ORIGIN, cookie: pendingCookie.pair, [CSRF_HEADER_NAME]: pendingCsrf },
    });
    const mfaAssertion = authenticator.createAuthenticationResponse({
      challenge: mfaOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
      counter: 4,
    });
    const mfaVerify = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/passkey/verify',
      headers: { origin: TEST_ORIGIN, cookie: pendingCookie.pair, [CSRF_HEADER_NAME]: pendingCsrf },
      payload: { response: mfaAssertion },
    });
    expect(mfaVerify.statusCode).toBe(200);
    const afterMfaCookie = extractCookiePair(mfaVerify.headers['set-cookie']);
    const afterMfaCsrf = mfaVerify.json().csrfToken as string;
    expect(afterMfaCookie.pair).not.toBe(pendingCookie.pair);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: pendingCookie.pair } }))
        .statusCode,
    ).toBe(401);

    // 7. Passkey re-authentication lets passkey-only user change password after window expires
    currentTimeMs += 6 * 60 * 1000;
    expect((await reauthPassword(app, afterMfaCookie.pair, afterMfaCsrf)).statusCode).toBe(403);

    const reauthOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate/passkey/options',
      headers: { origin: TEST_ORIGIN, cookie: afterMfaCookie.pair, [CSRF_HEADER_NAME]: afterMfaCsrf },
    });
    const reauthAssertion = authenticator.createAuthenticationResponse({
      challenge: reauthOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
      counter: 5,
    });
    const reauthRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate/passkey/verify',
      headers: { origin: TEST_ORIGIN, cookie: afterMfaCookie.pair, [CSRF_HEADER_NAME]: afterMfaCsrf },
      payload: { response: reauthAssertion },
    });
    expect(reauthRes.statusCode).toBe(200);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password/change',
          headers: {
            origin: TEST_ORIGIN,
            cookie: afterMfaCookie.pair,
            [CSRF_HEADER_NAME]: afterMfaCsrf,
          },
          payload: { newPassword: NEW_STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    // 8. Disabled user cannot log in with passkey
    await appDb.db
      .update(users)
      .set({ isActive: false, disabledAt: getNow() })
      .where(eq(users.id, user!.id));
    const disabledOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
    });
    const disabledAssertion = authenticator.createAuthenticationResponse({
      challenge: disabledOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
      counter: 6,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/login/verify',
          headers: { origin: TEST_ORIGIN },
          payload: { response: disabledAssertion },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('allows only freshly re-authenticated global Admin to reset another user MFA (never self, never non-Admin) and audits it', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [adminRole] = await appDb.db
      .insert(roles)
      .values({ slug: ADMIN_ROLE_SLUG, name: 'Administrator', isSystem: true })
      .returning();
    const [hrRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'hr_manager', name: 'HR Manager', requireMfa: false })
      .returning();
    const [mfaRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'clinical_lead', name: 'Clinical Lead', requireMfa: true })
      .returning();

    const [adminUser] = await appDb.db
      .insert(users)
      .values({ email: 'admin@clinic.example', passwordHash, isActive: true })
      .returning();
    const [hrUser] = await appDb.db
      .insert(users)
      .values({ email: 'hr@clinic.example', passwordHash, isActive: true })
      .returning();
    const [targetUser] = await appDb.db
      .insert(users)
      .values({ email: 'lost-phone@clinic.example', passwordHash, isActive: true })
      .returning();

    await appDb.db.insert(userRoles).values([
      { userId: adminUser!.id, roleId: adminRole!.id, branchId: null },
      { userId: hrUser!.id, roleId: hrRole!.id, branchId: null },
      { userId: targetUser!.id, roleId: mfaRole!.id, branchId: null },
    ]);

    // Target user enrolls TOTP & recovery codes + holds an active session
    const targetLogin = await loginPassword(app, 'lost-phone@clinic.example');
    const targetSetupCookie = extractCookiePair(targetLogin.headers['set-cookie']);
    const targetSetupCsrf = targetLogin.json().csrfToken as string;
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: targetSetupCookie.pair, [CSRF_HEADER_NAME]: targetSetupCsrf },
    });
    const code = await generateTotpCode({ secret: setupRes.json().secret as string, nowMs: currentTimeMs });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: { origin: TEST_ORIGIN, cookie: targetSetupCookie.pair, [CSRF_HEADER_NAME]: targetSetupCsrf },
      payload: { code },
    });

    // 1. Non-Admin (wrong role) is REFUSED (403)
    const hrLogin = await loginPassword(app, 'hr@clinic.example');
    const hrCookie = extractCookiePair(hrLogin.headers['set-cookie']);
    const hrCsrf = hrLogin.json().csrfToken as string;
    expect((await reauthPassword(app, hrCookie.pair, hrCsrf)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/admin/mfa/reset',
          headers: { origin: TEST_ORIGIN, cookie: hrCookie.pair, [CSRF_HEADER_NAME]: hrCsrf },
          payload: { email: 'lost-phone@clinic.example', reason: 'Attempt by HR' },
        })
      ).statusCode,
    ).toBe(403);

    // 2. Admin WITHOUT fresh reauth is REFUSED (403)
    const adminLogin = await loginPassword(app, 'admin@clinic.example');
    const adminCookie = extractCookiePair(adminLogin.headers['set-cookie']);
    const adminCsrf = adminLogin.json().csrfToken as string;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/admin/mfa/reset',
          headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
          payload: { email: 'lost-phone@clinic.example', reason: 'No reauth' },
        })
      ).statusCode,
    ).toBe(403);

    // 3. Reauth Admin -> self-reset REFUSED (403), raw UUID rejected (400), unknown email returns 404
    expect((await reauthPassword(app, adminCookie.pair, adminCsrf)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/admin/mfa/reset',
          headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
          payload: { email: 'ADMIN@Clinic.Example', reason: 'Self reset attempt' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/admin/mfa/reset',
          headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
          payload: { email: targetUser!.id, reason: 'UUID instead of email' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/admin/mfa/reset',
          headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
          payload: { email: 'nobody@clinic.example' },
        })
      ).statusCode,
    ).toBe(404);

    // 4. Admin resets target user's lost MFA by email (case-insensitive) -> clears TOTP, passkeys, recovery codes, sessions & writes audit
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/admin/mfa/reset',
      headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
      payload: {
        email: 'Lost-Phone@Clinic.Example',
        reason: 'Lost authenticator device verified in person',
      },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({
      message: 'User MFA has been reset',
      email: 'lost-phone@clinic.example',
      deletedSessions: 1,
    });

    expect(
      await appDb.db.select().from(userTotp).where(eq(userTotp.userId, targetUser!.id)),
    ).toHaveLength(0);
    expect(
      await appDb.db.select().from(userPasskeys).where(eq(userPasskeys.userId, targetUser!.id)),
    ).toHaveLength(0);
    expect(
      await appDb.db
        .select()
        .from(userRecoveryCodes)
        .where(eq(userRecoveryCodes.userId, targetUser!.id)),
    ).toHaveLength(0);
    expect(
      await appDb.db.select().from(sessions).where(eq(sessions.userId, targetUser!.id)),
    ).toHaveLength(0);

    const audits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.mfa.admin_reset'));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actorUserId).toBe(adminUser!.id);
    expect(audits[0]?.targetId).toBe(targetUser!.id);
    expect(audits[0]?.metadata).toMatchObject({
      deletedTotp: 1,
      clearedBackupCodes: 10,
      deletedSessions: 1,
      reason: 'Lost authenticator device verified in person',
    });

    // Target user's next login enters pending_setup (because role requires MFA) rather than lost challenge
    const afterResetLogin = await loginPassword(app, 'lost-phone@clinic.example');
    expect(afterResetLogin.statusCode).toBe(200);
    expect(afterResetLogin.json().status).toBe('mfa_setup_required');
  });

  it('guards pending_setup enrolment against already-enrolled users at options and confirm/verify, deletes other sessions on first enrolment, and handles two pending_setup sessions', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [mfaRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'strict_mfa_role', name: 'Strict MFA', requireMfa: true })
      .returning();

    // ── A. Sequential two pending_setup sessions: first enrolment kills the second session ──
    const [userA] = await appDb.db
      .insert(users)
      .values({ email: 'two-setup-seq@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: userA!.id, roleId: mfaRole!.id, branchId: null });

    const loginA1 = await loginPassword(app, 'two-setup-seq@clinic.example');
    const loginA2 = await loginPassword(app, 'two-setup-seq@clinic.example');
    expect(loginA1.json().status).toBe('mfa_setup_required');
    expect(loginA2.json().status).toBe('mfa_setup_required');
    const cookieA1 = extractCookiePair(loginA1.headers['set-cookie']);
    const csrfA1 = loginA1.json().csrfToken as string;
    const cookieA2 = extractCookiePair(loginA2.headers['set-cookie']);
    const csrfA2 = loginA2.json().csrfToken as string;

    // Both start setup before either finishes
    const totpSetupA1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: cookieA1.pair, [CSRF_HEADER_NAME]: csrfA1 },
    });
    expect(totpSetupA1.statusCode).toBe(200);

    const passkeyOptsA2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: cookieA2.pair, [CSRF_HEADER_NAME]: csrfA2 },
    });
    expect(passkeyOptsA2.statusCode).toBe(200);

    // Session 1 completes TOTP confirm -> succeeds, rotates Session 1, and DELETES Session 2
    const codeA1 = await generateTotpCode({
      secret: totpSetupA1.json().secret as string,
      nowMs: currentTimeMs,
    });
    const confirmA1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: { origin: TEST_ORIGIN, cookie: cookieA1.pair, [CSRF_HEADER_NAME]: csrfA1 },
      payload: { code: codeA1 },
    });
    expect(confirmA1.statusCode).toBe(200);
    const verifiedCookieA1 = extractCookiePair(confirmA1.headers['set-cookie']);

    // Session 2 is immediately dead on /me AND cannot finish passkey enrolment
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieA2.pair } }))
        .statusCode,
    ).toBe(401);
    const authA2 = new VirtualAuthenticator(userA!.id);
    const regPayloadA2 = authA2.createRegistrationResponse({
      challenge: passkeyOptsA2.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: { origin: TEST_ORIGIN, cookie: cookieA2.pair, [CSRF_HEADER_NAME]: csrfA2 },
          payload: { label: 'Second Session Key', response: regPayloadA2 },
        })
      ).statusCode,
    ).toBe(401);

    // Only the single rotated verified session remains for userA, and 0 passkeys were enrolled
    const sessionsA = await appDb.db.select().from(sessions).where(eq(sessions.userId, userA!.id));
    expect(sessionsA).toHaveLength(1);
    expect(sessionsA[0]?.mfaStatus).toBe('verified');
    expect(
      await appDb.db.select().from(userPasskeys).where(eq(userPasskeys.userId, userA!.id)),
    ).toHaveLength(0);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: verifiedCookieA1.pair } }))
        .statusCode,
    ).toBe(200);

    // ── B. Direct check: a pending_setup session is REFUSED (403) at BOTH options and confirm/verify when user already has MFA ──
    const stalePending = await createSession(appDb.db, {
      userId: userA!.id,
      mfaStatus: 'pending_setup',
      mfaVerifiedAt: null,
      ipAddress: '127.0.0.1',
      userAgent: 'test-stale-pending',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const staleCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${stalePending.rawToken}`;
    const staleCsrf = generateCsrfToken(stalePending.session.id, TEST_CSRF_SECRET);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/setup',
          headers: { origin: TEST_ORIGIN, cookie: staleCookie, [CSRF_HEADER_NAME]: staleCsrf },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/options',
          headers: { origin: TEST_ORIGIN, cookie: staleCookie, [CSRF_HEADER_NAME]: staleCsrf },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/confirm',
          headers: { origin: TEST_ORIGIN, cookie: staleCookie, [CSRF_HEADER_NAME]: staleCsrf },
          payload: { code: codeA1 },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: { origin: TEST_ORIGIN, cookie: staleCookie, [CSRF_HEADER_NAME]: staleCsrf },
          payload: { label: 'Stale Key', response: regPayloadA2 },
        })
      ).statusCode,
    ).toBe(403);

    // ── C. Concurrent race between two pending_setup sessions (TOTP vs Passkey): strictly ONE wins ──
    const [userRace] = await appDb.db
      .insert(users)
      .values({ email: 'two-setup-race@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: userRace!.id, roleId: mfaRole!.id, branchId: null });

    const loginR1 = await loginPassword(app, 'two-setup-race@clinic.example');
    const loginR2 = await loginPassword(app, 'two-setup-race@clinic.example');
    const cookieR1 = extractCookiePair(loginR1.headers['set-cookie']);
    const csrfR1 = loginR1.json().csrfToken as string;
    const cookieR2 = extractCookiePair(loginR2.headers['set-cookie']);
    const csrfR2 = loginR2.json().csrfToken as string;

    const totpSetupR1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: cookieR1.pair, [CSRF_HEADER_NAME]: csrfR1 },
    });
    const codeR1 = await generateTotpCode({
      secret: totpSetupR1.json().secret as string,
      nowMs: currentTimeMs,
    });

    const passkeyOptsR2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: cookieR2.pair, [CSRF_HEADER_NAME]: csrfR2 },
    });
    const authRace = new VirtualAuthenticator(userRace!.id);
    const regPayloadR2 = authRace.createRegistrationResponse({
      challenge: passkeyOptsR2.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
    });

    const [resR1, resR2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/totp/confirm',
        headers: { origin: TEST_ORIGIN, cookie: cookieR1.pair, [CSRF_HEADER_NAME]: csrfR1 },
        payload: { code: codeR1 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/passkeys/register/verify',
        headers: { origin: TEST_ORIGIN, cookie: cookieR2.pair, [CSRF_HEADER_NAME]: csrfR2 },
        payload: { label: 'Race Key', response: regPayloadR2 },
      }),
    ]);

    const raceStatuses = [resR1.statusCode, resR2.statusCode].sort();
    expect(raceStatuses[0]).toBe(200);
    expect([401, 403]).toContain(raceStatuses[1]);

    // Strictly ONE factor enrolled and strictly ONE verified session exists
    const [raceTotp] = await appDb.db
      .select()
      .from(userTotp)
      .where(eq(userTotp.userId, userRace!.id));
    const racePasskeys = await appDb.db
      .select()
      .from(userPasskeys)
      .where(eq(userPasskeys.userId, userRace!.id));
    const factorCount = (raceTotp?.verifiedAt != null ? 1 : 0) + racePasskeys.length;
    expect(factorCount).toBe(1);

    const raceSessions = await appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userRace!.id));
    expect(raceSessions).toHaveLength(1);
    expect(raceSessions[0]?.mfaStatus).toBe('verified');

    // ── D. Verified optional-MFA user's FIRST enrolment deletes all other sessions; second enrolment keeps them ──
    const [optionalUser] = await appDb.db
      .insert(users)
      .values({ email: 'optional-mfa@clinic.example', passwordHash, isActive: true })
      .returning();

    const devA = await loginPassword(app, 'optional-mfa@clinic.example');
    const devB = await loginPassword(app, 'optional-mfa@clinic.example');
    const cookieDevA = extractCookiePair(devA.headers['set-cookie']);
    const csrfDevA = devA.json().csrfToken as string;
    const cookieDevB = extractCookiePair(devB.headers['set-cookie']);

    expect((await reauthPassword(app, cookieDevA.pair, csrfDevA)).statusCode).toBe(200);
    const optSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: cookieDevA.pair, [CSRF_HEADER_NAME]: csrfDevA },
    });
    const optCode = await generateTotpCode({
      secret: optSetup.json().secret as string,
      nowMs: currentTimeMs,
    });
    const optConfirm = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: { origin: TEST_ORIGIN, cookie: cookieDevA.pair, [CSRF_HEADER_NAME]: csrfDevA },
      payload: { code: optCode },
    });
    expect(optConfirm.statusCode).toBe(200);

    // Device A stays active; Device B (pre-MFA session) was deleted on first enrolment
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieDevA.pair } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieDevB.pair } }))
        .statusCode,
    ).toBe(401);

    // Adding a second factor (passkey) when MFA is already enabled does NOT kill another verified session
    const devC = await createSession(appDb.db, {
      userId: optionalUser!.id,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'device-c',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const cookieDevC = `${getSessionCookieName({ COOKIE_SECURE: false })}=${devC.rawToken}`;
    const pkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: cookieDevA.pair, [CSRF_HEADER_NAME]: csrfDevA },
    });
    const optAuth = new VirtualAuthenticator(optionalUser!.id);
    const pkPayload = optAuth.createRegistrationResponse({
      challenge: pkOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: { origin: TEST_ORIGIN, cookie: cookieDevA.pair, [CSRF_HEADER_NAME]: csrfDevA },
          payload: { label: 'Second Factor Key', response: pkPayload },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieDevC } }))
        .statusCode,
    ).toBe(200);
  });

  it('atomically bounds parallel wrong MFA attempts and gives back only the single attempt on success', async () => {
    const app = await setupApp();
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'mfa-burst@clinic.example', passwordHash, isActive: true })
      .returning();

    // Enroll TOTP
    const setupLogin = await loginPassword(app, 'mfa-burst@clinic.example');
    const setupCookie = extractCookiePair(setupLogin.headers['set-cookie']);
    const setupCsrf = setupLogin.json().csrfToken as string;
    expect((await reauthPassword(app, setupCookie.pair, setupCsrf)).statusCode).toBe(200);
    const totpSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
    });
    const totpSecret = totpSetup.json().secret as string;
    const enrollCode = await generateTotpCode({ secret: totpSecret, nowMs: currentTimeMs });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/confirm',
          headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
          payload: { code: enrollCode },
        })
      ).statusCode,
    ).toBe(200);

    // 1. Start MFA challenge; 2 failures + 1 valid verify leaves failures at 2 (releases only its own attempt)
    const login1 = await loginPassword(app, 'mfa-burst@clinic.example');
    const challengeCookie1 = extractCookiePair(login1.headers['set-cookie']);
    const challengeCsrf1 = login1.json().csrfToken as string;

    for (let i = 0; i < 2; i += 1) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/mfa/verify',
            headers: {
              origin: TEST_ORIGIN,
              cookie: challengeCookie1.pair,
              [CSRF_HEADER_NAME]: challengeCsrf1,
            },
            remoteAddress: `198.51.100.${i + 1}`,
            payload: { method: 'totp', code: '000000' },
          })
        ).statusCode,
      ).toBe(401);
    }

    currentTimeMs += 30_000;
    const validCode = await generateTotpCode({ secret: totpSecret, nowMs: currentTimeMs });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/verify',
          headers: {
            origin: TEST_ORIGIN,
            cookie: challengeCookie1.pair,
            [CSRF_HEADER_NAME]: challengeCsrf1,
          },
          remoteAddress: '198.51.100.50',
          payload: { method: 'totp', code: validCode },
        })
      ).statusCode,
    ).toBe(200);

    // 2. Start a second MFA challenge and fire 30 parallel wrong attempts:
    //    only the remaining (accountMaxHits - 2 = 8) attempts may be checked!
    const login2 = await loginPassword(app, 'mfa-burst@clinic.example');
    const challengeCookie2 = extractCookiePair(login2.headers['set-cookie']);
    const challengeCsrf2 = login2.json().csrfToken as string;

    const parallelMfa = await Promise.all(
      Array.from({ length: 30 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/verify',
          headers: {
            origin: TEST_ORIGIN,
            cookie: challengeCookie2.pair,
            [CSRF_HEADER_NAME]: challengeCsrf2,
          },
          remoteAddress: `192.0.2.${idx + 1}`,
          payload: { method: 'totp', code: '999999' },
        }),
      ),
    );

    const remainingAllowed = RATE_LIMIT_POLICIES.mfa.accountMaxHits - 2;
    expect(parallelMfa.filter((r) => r.statusCode === 401)).toHaveLength(remainingAllowed);
    expect(parallelMfa.filter((r) => r.statusCode === 429)).toHaveLength(30 - remainingAllowed);

    const mfaFailureAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.mfa.challenge_failed'));
    expect(mfaFailureAudits).toHaveLength(RATE_LIMIT_POLICIES.mfa.accountMaxHits);
    expect(mfaFailureAudits.every((entry) => entry.targetId === user!.id)).toBe(true);
  });

  it('supports cli:reset-mfa operator command with argument validation, full MFA wipe, session revocation, and audit entry', async () => {
    // 1. CLI argument parsing
    expect(parseResetMfaArgs(['--email', 'admin@clinic.example'])).toEqual({
      email: 'admin@clinic.example',
      reason: undefined,
    });
    expect(
      parseResetMfaArgs(['--email=admin@clinic.example', '--reason', 'Lost phone in clinic']),
    ).toEqual({
      email: 'admin@clinic.example',
      reason: 'Lost phone in clinic',
    });
    expect(parseResetMfaArgs(['--email=a@b.com', '--reason=INC-42'])).toEqual({
      email: 'a@b.com',
      reason: 'INC-42',
    });
    expect(() => parseResetMfaArgs(['--email'])).toThrow(/requires a value/i);
    expect(() => parseResetMfaArgs(['--email='])).toThrow(/requires a value/i);
    expect(() => parseResetMfaArgs(['--reason'])).toThrow(/requires a value/i);
    expect(() => parseResetMfaArgs(['--reason=   '])).toThrow(/requires a value/i);
    expect(() => parseResetMfaArgs(['--unknown'])).toThrow(/Unknown argument/i);

    const app = await setupApp();
    const auditService = createAuditService(appDb.db);
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    // Unknown user is refused cleanly
    await expect(
      operatorResetUserMfa(appDb.db, auditService, { email: 'missing@clinic.example' }),
    ).rejects.toThrow(/No user found/i);

    // Sole global Admin with require_mfa role, TOTP, passkey, 10 recovery codes, pending challenge, and 2 sessions
    const [adminRole] = await appDb.db
      .insert(roles)
      .values({ slug: ADMIN_ROLE_SLUG, name: 'Administrator', isSystem: true, requireMfa: true })
      .returning();
    const [soleAdmin] = await appDb.db
      .insert(users)
      .values({ email: 'sole-admin@clinic.example', passwordHash, isActive: true })
      .returning();
    await appDb.db
      .insert(userRoles)
      .values({ userId: soleAdmin!.id, roleId: adminRole!.id, branchId: null });

    // Enroll TOTP + passkey + recovery codes + extra session + pending WebAuthn challenge
    const adminLogin = await loginPassword(app, 'sole-admin@clinic.example');
    const setupCookie = extractCookiePair(adminLogin.headers['set-cookie']);
    const setupCsrf = adminLogin.json().csrfToken as string;

    const totpSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
    });
    const code = await generateTotpCode({
      secret: totpSetup.json().secret as string,
      nowMs: currentTimeMs,
    });
    const confirmTotp = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/confirm',
      headers: { origin: TEST_ORIGIN, cookie: setupCookie.pair, [CSRF_HEADER_NAME]: setupCsrf },
      payload: { code },
    });
    expect(confirmTotp.statusCode).toBe(200);
    const verifiedCookie = extractCookiePair(confirmTotp.headers['set-cookie']);
    const verifiedCsrf = confirmTotp.json().csrfToken as string;

    const pkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: { origin: TEST_ORIGIN, cookie: verifiedCookie.pair, [CSRF_HEADER_NAME]: verifiedCsrf },
    });
    const auth = new VirtualAuthenticator(soleAdmin!.id);
    const pkPayload = auth.createRegistrationResponse({
      challenge: pkOpts.json().options.challenge as string,
      origin: TEST_ORIGIN,
      rpId: TEST_RP_ID,
      userVerified: true,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: {
            origin: TEST_ORIGIN,
            cookie: verifiedCookie.pair,
            [CSRF_HEADER_NAME]: verifiedCsrf,
          },
          payload: { label: 'Admin YubiKey', response: pkPayload },
        })
      ).statusCode,
    ).toBe(200);

    // Create a second active session + a pending WebAuthn challenge
    await createSession(appDb.db, {
      userId: soleAdmin!.id,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'second-device',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate/passkey/options',
      headers: { origin: TEST_ORIGIN, cookie: verifiedCookie.pair, [CSRF_HEADER_NAME]: verifiedCsrf },
    });

    // Run operator CLI reset (case-insensitive email)
    const resetResult = await operatorResetUserMfa(appDb.db, auditService, {
      email: 'SOLE-ADMIN@Clinic.Example',
      reason: 'Sole admin lost phone & key; verified via ticket INC-104',
    });

    expect(resetResult).toEqual({
      userId: soleAdmin!.id,
      email: 'sole-admin@clinic.example',
      deletedTotp: 1,
      deletedPasskeys: 1,
      clearedBackupCodes: 10,
      deletedChallenges: 2,
      deletedSessions: 2,
    });

    // Verify all MFA tables and sessions are cleared
    expect(await appDb.db.select().from(userTotp).where(eq(userTotp.userId, soleAdmin!.id))).toHaveLength(0);
    expect(await appDb.db.select().from(userPasskeys).where(eq(userPasskeys.userId, soleAdmin!.id))).toHaveLength(0);
    expect(await appDb.db.select().from(userRecoveryCodes).where(eq(userRecoveryCodes.userId, soleAdmin!.id))).toHaveLength(0);
    expect(await appDb.db.select().from(webauthnChallenges).where(eq(webauthnChallenges.userId, soleAdmin!.id))).toHaveLength(0);
    expect(await appDb.db.select().from(sessions).where(eq(sessions.userId, soleAdmin!.id))).toHaveLength(0);

    // Verify append-only audit entry
    const opAudits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.mfa.operator_reset'));
    expect(opAudits).toHaveLength(1);
    expect(opAudits[0]?.actorUserId).toBeNull();
    expect(opAudits[0]?.targetType).toBe('user');
    expect(opAudits[0]?.targetId).toBe(soleAdmin!.id);
    expect(opAudits[0]?.outcome).toBe('success');
    expect(opAudits[0]?.metadata).toEqual({
      targetEmail: 'sole-admin@clinic.example',
      channel: 'cli',
      deletedTotp: 1,
      deletedPasskeys: 1,
      clearedBackupCodes: 10,
      deletedChallenges: 2,
      deletedSessions: 2,
      reason: 'Sole admin lost phone & key; verified via ticket INC-104',
    });

    // Sole Admin can now log in and enrol fresh MFA (mfa_setup_required because role requires MFA)
    const afterOpResetLogin = await loginPassword(app, 'sole-admin@clinic.example');
    expect(afterOpResetLogin.statusCode).toBe(200);
    expect(afterOpResetLogin.json().status).toBe('mfa_setup_required');
  });

  it('rate-limits anonymous passkey login options per shared branch IP (200/15m) and cleans up expired WebAuthn challenges', async () => {
    const app = await setupApp();
    const limit = RATE_LIMIT_POLICIES.passkeyOptions.ipMaxHits;
    expect(limit).toBe(200);
    expect(RATE_LIMIT_POLICIES.passkeyOptions.windowMs).toBe(15 * 60 * 1000);

    // 1. Up to 200 anonymous requests from one shared branch IP succeed and store challenge rows
    const batchSize = 20;
    for (let start = 0; start < limit; start += batchSize) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(batchSize, limit - start) }, () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/auth/passkeys/login/options',
            headers: { origin: TEST_ORIGIN },
            remoteAddress: '198.51.100.44',
          }),
        ),
      );
      for (const res of batch) {
        expect(res.statusCode).toBe(200);
      }
    }

    const storedBeforeLimit = await appDb.db.select().from(webauthnChallenges);
    expect(storedBeforeLimit).toHaveLength(limit);

    // 2. Request (201) from the same IP is rejected with 429 and stores NO extra row
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
      remoteAddress: '198.51.100.44',
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    const storedAfterBlock = await appDb.db.select().from(webauthnChallenges);
    expect(storedAfterBlock).toHaveLength(limit);

    // 3. Advancing past WEBAUTHN_CHALLENGE_TTL_MS causes the next options request to purge expired rows
    currentTimeMs += WEBAUTHN_CHALLENGE_TTL_MS + 1000;

    const freshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/login/options',
      headers: { origin: TEST_ORIGIN },
      remoteAddress: '198.51.100.45',
    });
    expect(freshRes.statusCode).toBe(200);

    const storedAfterCleanup = await appDb.db.select().from(webauthnChallenges);
    expect(storedAfterCleanup).toHaveLength(1);

    // 4. Direct cleanup helper also prunes expired rows cleanly
    currentTimeMs += WEBAUTHN_CHALLENGE_TTL_MS + 1000;
    const pruned = await cleanupExpiredWebAuthnChallenges(appDb.db, getNow());
    expect(pruned).toBe(1);
    expect(await appDb.db.select().from(webauthnChallenges)).toHaveLength(0);
  }, 15_000);
});
