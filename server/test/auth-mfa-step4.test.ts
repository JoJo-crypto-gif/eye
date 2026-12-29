import { ADMIN_ROLE_SLUG, HR_PERMISSIONS } from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  CSRF_HEADER_NAME,
  generateTotpCode,
  hashPassword,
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
  });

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
          url: `/api/v1/auth/admin/users/${targetUser!.id}/mfa/reset`,
          headers: { origin: TEST_ORIGIN, cookie: hrCookie.pair, [CSRF_HEADER_NAME]: hrCsrf },
          payload: { reason: 'Attempt by HR' },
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
          url: `/api/v1/auth/admin/users/${targetUser!.id}/mfa/reset`,
          headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
          payload: { reason: 'No reauth' },
        })
      ).statusCode,
    ).toBe(403);

    // 3. Reauth Admin -> self-reset REFUSED (403)
    expect((await reauthPassword(app, adminCookie.pair, adminCsrf)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/auth/admin/users/${adminUser!.id}/mfa/reset`,
          headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
          payload: { reason: 'Self reset attempt' },
        })
      ).statusCode,
    ).toBe(403);

    // 4. Admin resets target user's lost MFA -> clears TOTP, passkeys, recovery codes, sessions & writes audit
    const resetRes = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/admin/users/${targetUser!.id}/mfa/reset`,
      headers: { origin: TEST_ORIGIN, cookie: adminCookie.pair, [CSRF_HEADER_NAME]: adminCsrf },
      payload: { reason: 'Lost authenticator device verified in person' },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().deletedSessions).toBe(1);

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
});
