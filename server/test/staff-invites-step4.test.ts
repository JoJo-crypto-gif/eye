import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import {
  CSRF_HEADER_NAME,
  hashPassword,
  INVITE_TOKEN_TTL_MS,
  issueAuthToken,
} from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';
import {
  assertTestDatabaseUrl,
  auditLogs,
  authTokens,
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
import {
  createDevCaptureEmailService,
  type DevCaptureEmailService,
  type EmailService,
} from '../src/platform/email/index.js';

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
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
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
    COOKIE_SECURE: 'false',
    CSRF_SECRET: 'phase3-step4-invites-csrf-secret-at-least-32-chars',
    MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Expected Set-Cookie header');
  return raw.split(';', 1)[0]!;
}

function extractInviteTokenFromText(text: string): string {
  const match = /\/set-password\?token=([A-Za-z0-9_-]+)/.exec(text);
  if (!match?.[1]) {
    throw new Error(`Could not find /set-password?token=... in email text:\n${text}`);
  }
  return decodeURIComponent(match[1]);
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

describe('Phase 3 Step 4: optional staff logins, 72h emailed invites, resend, and invited email edit sync', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let emailService: DevCaptureEmailService;
  let passwordHash: string;
  let clockMs: number;

  async function setupApp(customEmailService?: EmailService): Promise<FastifyInstance> {
    const config = makeConfig();
    emailService = createDevCaptureEmailService({
      nodeEnv: 'test',
      from: config.EMAIL_FROM,
    });
    const app = await buildApp({
      config,
      checkDatabaseHealth: async () => true,
      db: appDb.db,
      emailService: customEmailService ?? emailService,
      now: () => new Date(clockMs),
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

  async function createStaffWriterOnlyRole(): Promise<void> {
    const [roleRow] = await appDb.db
      .insert(roles)
      .values({
        slug: 'hr_clerk',
        name: 'HR Clerk (No User Write)',
        isSystem: false,
        requireMfa: false,
      })
      .returning();

    await appDb.db.insert(rolePermissions).values([
      { roleId: roleRow!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_READ },
      { roleId: roleRow!.id, permission: HR_PERMISSIONS.STAFF_READ },
      { roleId: roleRow!.id, permission: HR_PERMISSIONS.STAFF_WRITE },
    ]);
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
  });

  beforeEach(async () => {
    clockMs = Date.parse('2026-12-30T10:00:00.000Z');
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

  it('defaults createLogin to false, requires auth.users.write for invites, enforces 72h expiry, and activates login via /set-password', async () => {
    const app = await setupApp();
    await createStaffWriterOnlyRole();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const clerkA = await createAndSignIn(app, 'clerk-a@clinic.example', [
      { roleSlug: 'hr_clerk', branchId: branchA!.id },
    ]);

    // 1. Default createLogin=false -> creates staff with NO login and sends NO email
    const noLoginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: clerkA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'NO-LOG-1',
        firstName: 'Nora',
        lastName: 'NoLogin',
        email: 'nora@clinic.example',
        jobTitle: 'Receptionist',
      },
    });
    expect(noLoginRes.statusCode).toBe(201);
    expect(noLoginRes.json().userId).toBeNull();
    expect(noLoginRes.json().loginStatus).toEqual({
      state: 'none',
      userId: null,
      loginEmail: null,
    });
    expect(emailService.getCaptured()).toHaveLength(0);

    // 2. Role with hr.staff.write but WITHOUT auth.users.write is refused 403 when createLogin=true
    const missingUsersWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: clerkA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'NO-PERM-1',
        firstName: 'Denied',
        lastName: 'Invite',
        email: 'denied-invite@clinic.example',
        jobTitle: 'Technician',
        createLogin: true,
      },
    });
    expect(missingUsersWrite.statusCode).toBe(403);
    expect(emailService.getCaptured()).toHaveLength(0);

    // 3. createLogin=true without email -> 400 VALIDATION_ERROR
    const missingEmail = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'NO-EMAIL-1',
        firstName: 'Missing',
        lastName: 'Email',
        jobTitle: 'Technician',
        createLogin: true,
      },
    });
    expect(missingEmail.statusCode).toBe(400);

    // 4. HR with auth.users.write creates staff with createLogin=true -> 201 + 72h set_password email
    const invitedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'INV-001',
        firstName: 'Iris',
        lastName: 'Optometrist',
        email: 'Iris.Doc@Clinic.Example',
        jobTitle: 'Optometrist',
        createLogin: true,
      },
    });
    expect(invitedRes.statusCode).toBe(201);
    const created = invitedRes.json();
    expect(created.userId).toEqual(expect.any(String));
    expect(created.loginStatus).toEqual({
      state: 'invited',
      userId: created.userId,
      loginEmail: 'iris.doc@clinic.example',
    });

    const emails = emailService.getCaptured();
    expect(emails).toHaveLength(1);
    expect(emails[0]?.category).toBe('set_password');
    expect(emails[0]?.to).toBe('iris.doc@clinic.example');
    const inviteToken = extractInviteTokenFromText(emails[0]!.text);

    // Verify exact 72-hour token expiry in auth_tokens and audit entries
    const [tokenRow] = await appDb.db
      .select()
      .from(authTokens)
      .where(and(eq(authTokens.userId, created.userId), eq(authTokens.purpose, 'set_password')))
      .limit(1);
    expect(tokenRow).toBeDefined();
    expect(tokenRow!.expiresAt.getTime() - tokenRow!.createdAt.getTime()).toBe(INVITE_TOKEN_TTL_MS);

    const [inviteAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'auth.user.invited'), eq(auditLogs.targetId, created.userId)))
      .limit(1);
    expect(inviteAudit).toBeDefined();
    expect(inviteAudit?.branchId).toBe(branchA!.id);

    // 5. After 72 hours + 1 second, the invite token is expired and rejected (400)
    const issuedAtMs = clockMs;
    clockMs = issuedAtMs + INVITE_TOKEN_TTL_MS + 1000;
    const expiredConfirm = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: inviteToken, newPassword: 'Brand-New-Staff-Password-2026!' },
    });
    expect(expiredConfirm.statusCode).toBe(400);

    // 6. Within 72 hours (and within hrA's 30-min idle timeout), completing set-password activates the login
    clockMs = issuedAtMs + 10 * 60 * 1000;
    const confirmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: inviteToken, newPassword: 'Brand-New-Staff-Password-2026!' },
    });
    expect(confirmRes.statusCode).toBe(200);

    // Reusing the same token fails (single-use)
    const replayConfirm = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: inviteToken, newPassword: 'Another-Password-2026!' },
    });
    expect(replayConfirm.statusCode).toBe(400);

    // Staff detail now reports active login and staff member can sign in
    const detailAfter = await app.inject({
      method: 'GET',
      url: `/api/v1/staff/${created.id}`,
      headers: { cookie: hrA.cookie },
    });
    expect(detailAfter.statusCode).toBe(200);
    expect(detailAfter.json().loginStatus.state).toBe('active');

    const staffLoginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'iris.doc@clinic.example', password: 'Brand-New-Staff-Password-2026!' },
    });
    expect(staffLoginRes.statusCode).toBe(200);
  });

  it('never attaches a staff record to an existing user with matching email (409) and enforces POST /staff/:staffId/login guards', async () => {
    const app = await setupApp();
    await createStaffWriterOnlyRole();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();
    const [branchB] = await appDb.db
      .insert(branches)
      .values({ code: 'NORTH', name: 'North Clinic', isActive: true })
      .returning();

    // Pre-existing standalone user (e.g., Admin or another account)
    const [existingUser] = await appDb.db
      .insert(users)
      .values({ email: 'preexisting@clinic.example', passwordHash, isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const hrB = await createAndSignIn(app, 'hr-b@clinic.example', [
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);
    const clerkA = await createAndSignIn(app, 'clerk-a@clinic.example', [
      { roleSlug: 'hr_clerk', branchId: branchA!.id },
    ]);

    // 1. POST /staff with createLogin=true and existing user email -> 409, NO staff created, NO attach
    const collisionOnCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'COL-01',
        firstName: 'Collision',
        lastName: 'Attempt',
        email: 'PREEXISTING@clinic.example',
        jobTitle: 'Technician',
        createLogin: true,
      },
    });
    expect(collisionOnCreate.statusCode).toBe(409);
    expect(await appDb.db.select().from(staff)).toHaveLength(0);
    expect(emailService.getCaptured()).toHaveLength(0);

    // 2. Existing staff without login whose email matches an existing user -> POST /login returns 409 and leaves userId=null
    const [staffWithMatchingEmail] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'COL-02',
        firstName: 'Same',
        lastName: 'Email',
        email: 'preexisting@clinic.example',
        jobTitle: 'Technician',
        isActive: true,
      })
      .returning();

    const collisionOnLogin = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffWithMatchingEmail!.id}/login`,
      headers: hrA.writeHeaders,
      payload: {},
    });
    expect(collisionOnLogin.statusCode).toBe(409);
    const [unchangedStaff] = await appDb.db
      .select()
      .from(staff)
      .where(eq(staff.id, staffWithMatchingEmail!.id));
    expect(unchangedStaff?.userId).toBeNull();
    expect(existingUser!.id).toBeTruthy();

    // 3. Staff without email -> 400 with {}, 201 with { email }, 403 for wrong-branch or missing auth.users.write
    const [staffNoEmail] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'ADD-LOG-1',
        firstName: 'Maya',
        lastName: 'Lin',
        email: null,
        jobTitle: 'Optician',
        isActive: true,
      })
      .returning();

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffNoEmail!.id}/login`,
          headers: clerkA.writeHeaders,
          payload: { email: 'maya@clinic.example' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffNoEmail!.id}/login`,
          headers: hrB.writeHeaders,
          payload: { email: 'maya@clinic.example' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffNoEmail!.id}/login`,
          headers: hrA.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(400);

    const addLoginRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffNoEmail!.id}/login`,
      headers: hrA.writeHeaders,
      payload: { email: 'Maya.Lin@Clinic.Example' },
    });
    expect(addLoginRes.statusCode).toBe(201);
    expect(addLoginRes.json().staff.email).toBe('maya.lin@clinic.example');
    expect(addLoginRes.json().staff.loginStatus).toMatchObject({
      state: 'invited',
      loginEmail: 'maya.lin@clinic.example',
    });
    expect(emailService.getCaptured()).toHaveLength(1);

    // Adding login twice -> 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffNoEmail!.id}/login`,
          headers: hrA.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(409);

    // Inactive staff -> 409
    const [inactiveStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'INACT-LOG-1',
        firstName: 'Past',
        lastName: 'Staff',
        email: 'past@clinic.example',
        jobTitle: 'Clerk',
        isActive: false,
        deactivatedAt: new Date(clockMs),
      })
      .returning();

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${inactiveStaff!.id}/login`,
          headers: hrA.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(409);
  });

  it('voids prior invite links on resend, enforces resend rate limits (429), and refuses resend for active/disabled/unlinked staff (409)', async () => {
    const app = await setupApp();
    await createStaffWriterOnlyRole();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const clerkA = await createAndSignIn(app, 'clerk-a@clinic.example', [
      { roleSlug: 'hr_clerk', branchId: branchA!.id },
    ]);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'RESEND-01',
        firstName: 'Leo',
        lastName: 'Vance',
        email: 'leo@clinic.example',
        jobTitle: 'Technician',
        createLogin: true,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const staffId = createRes.json().id as string;
    const token1 = extractInviteTokenFromText(emailService.getCaptured()[0]!.text);

    // Missing auth.users.write -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffId}/login/resend-invite`,
          headers: clerkA.writeHeaders,
        })
      ).statusCode,
    ).toBe(403);

    // Resend #1 -> 200 and voids token1
    clockMs += 5 * 60 * 1000;
    const resend1 = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffId}/login/resend-invite`,
      headers: hrA.writeHeaders,
    });
    expect(resend1.statusCode).toBe(200);
    expect(emailService.getCaptured()).toHaveLength(2);
    const token2 = extractInviteTokenFromText(emailService.getCaptured()[1]!.text);
    expect(token2).not.toBe(token1);

    // Old token1 is now voided -> 400
    const oldTokenAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: token1, newPassword: 'Valid-Password-2026!' },
    });
    expect(oldTokenAttempt.statusCode).toBe(400);

    // Resends #2..#5 succeed, #6 is rate-limited (429 with Retry-After)
    let latestToken = token2;
    for (let i = 0; i < 4; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: `/api/v1/staff/${staffId}/login/resend-invite`,
        headers: hrA.writeHeaders,
      });
      expect(r.statusCode).toBe(200);
      latestToken = extractInviteTokenFromText(emailService.getCaptured().at(-1)!.text);
    }

    const rateLimited = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffId}/login/resend-invite`,
      headers: hrA.writeHeaders,
    });
    expect(rateLimited.statusCode).toBe(429);
    expect(rateLimited.headers['retry-after']).toBeDefined();

    // Activate account with latestToken -> resend now returns 409 (password already set)
    const activateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: latestToken, newPassword: 'Activated-Password-2026!' },
    });
    expect(activateRes.statusCode).toBe(200);

    const resendActive = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffId}/login/resend-invite`,
      headers: hrA.writeHeaders,
    });
    expect(resendActive.statusCode).toBe(409);

    // Disabled linked user -> 409
    const [disabledUser] = await appDb.db
      .insert(users)
      .values({
        email: 'disabled-invite@clinic.example',
        passwordHash: null,
        isActive: false,
        disabledAt: new Date(clockMs),
      })
      .returning();
    const [staffDisabledLogin] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: disabledUser!.id,
        employeeCode: 'DIS-01',
        firstName: 'Disabled',
        lastName: 'Login',
        email: 'disabled-invite@clinic.example',
        jobTitle: 'Clerk',
        isActive: true,
      })
      .returning();

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffDisabledLogin!.id}/login/resend-invite`,
          headers: hrA.writeHeaders,
        })
      ).statusCode,
    ).toBe(409);
  });

  it('syncs users.email and voids invite on pre-password email edit (requiring auth.users.write), and never changes users.email once password is set', async () => {
    const app = await setupApp();
    await createStaffWriterOnlyRole();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const clerkA = await createAndSignIn(app, 'clerk-a@clinic.example', [
      { roleSlug: 'hr_clerk', branchId: branchA!.id },
    ]);

    // Existing unrelated user to test collision on pre-password email edit
    await appDb.db
      .insert(users)
      .values({ email: 'taken@clinic.example', passwordHash, isActive: true });

    // Create invited staff with a typo in email
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'SYNC-01',
        firstName: 'Tessa',
        lastName: 'Cole',
        email: 'typo.tessa@clinic.example',
        jobTitle: 'Optometrist',
        createLogin: true,
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const staffRecord = createdRes.json();
    const initialToken = extractInviteTokenFromText(emailService.getCaptured()[0]!.text);

    // 1. Pre-password: clerk WITHOUT auth.users.write CAN edit non-email fields
    const nonEmailEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: clerkA.writeHeaders,
      payload: { jobTitle: 'Senior Optometrist' },
    });
    expect(nonEmailEdit.statusCode).toBe(200);

    // 2. Pre-password: clerk WITHOUT auth.users.write CANNOT change staff email -> 403
    const forbiddenEmailEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: clerkA.writeHeaders,
      payload: { email: 'tessa.cole@clinic.example' },
    });
    expect(forbiddenEmailEdit.statusCode).toBe(403);

    // 3. Pre-password: clearing email to null while pending invite exists -> 400
    const clearEmailRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: hrA.writeHeaders,
      payload: { email: '' },
    });
    expect(clearEmailRes.statusCode).toBe(400);

    // 4. Pre-password: changing email to an already-taken users.email -> 409 (neither table changed)
    const collisionEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: hrA.writeHeaders,
      payload: { email: 'taken@clinic.example' },
    });
    expect(collisionEdit.statusCode).toBe(409);

    // 5. Pre-password: seed extra pending password_reset & email_change tokens alongside the
    //    existing set_password invite, then fix email -> ALL THREE token types must be voided!
    const resetIssued = await issueAuthToken(appDb.db, {
      userId: staffRecord.userId,
      purpose: 'password_reset',
      ttlMs: 60 * 60 * 1000,
      now: new Date(clockMs),
    });
    const emailChangeIssued = await issueAuthToken(appDb.db, {
      userId: staffRecord.userId,
      purpose: 'email_change',
      pendingEmail: 'old-pending@clinic.example',
      ttlMs: 60 * 60 * 1000,
      now: new Date(clockMs),
    });

    const syncedEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: hrA.writeHeaders,
      payload: { email: 'Tessa.Cole@Clinic.Example' },
    });
    expect(syncedEdit.statusCode).toBe(200);
    expect(syncedEdit.json().email).toBe('tessa.cole@clinic.example');
    expect(syncedEdit.json().loginStatus).toEqual({
      state: 'invited',
      userId: staffRecord.userId,
      loginEmail: 'tessa.cole@clinic.example',
    });

    // All three pending token types (set_password, password_reset, email_change) are voided
    const remainingTokens = await appDb.db
      .select()
      .from(authTokens)
      .where(eq(authTokens.userId, staffRecord.userId));
    expect(remainingTokens).toHaveLength(3);
    expect(remainingTokens.every((t) => t.usedAt !== null)).toBe(true);

    // Old set_password, password_reset, and email_change tokens are all rejected (400)
    for (const token of [initialToken, resetIssued.rawToken]) {
      const attempt = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password-reset/confirm',
        headers: { origin: TEST_ORIGIN },
        payload: { token, newPassword: 'Should-Not-Work-2026!' },
      });
      expect(attempt.statusCode).toBe(400);
    }

    const oldEmailChangeAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/email/change/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: emailChangeIssued.rawToken },
    });
    expect(oldEmailChangeAttempt.statusCode).toBe(400);

    // Audit recorded the invited email update with all 3 voided tokens
    const [syncAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'auth.user.invited_email_updated'),
          eq(auditLogs.targetId, staffRecord.userId),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(syncAudit?.metadata).toMatchObject({
      previousEmail: 'typo.tessa@clinic.example',
      newEmail: 'tessa.cole@clinic.example',
      voidedInviteCount: 3,
      voidedPurposes: ['set_password', 'password_reset', 'email_change'],
    });

    // 6. Resend goes to the UPDATED email; staff sets password -> active
    const resendAfterFix = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffRecord.id}/login/resend-invite`,
      headers: hrA.writeHeaders,
    });
    expect(resendAfterFix.statusCode).toBe(200);
    const fixedEmailMsg = emailService.getCaptured().at(-1)!;
    expect(fixedEmailMsg.to).toBe('tessa.cole@clinic.example');
    const freshToken = extractInviteTokenFromText(fixedEmailMsg.text);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: freshToken, newPassword: 'Tessa-Final-Password-2026!' },
        })
      ).statusCode,
    ).toBe(200);

    // 7. Post-password: editing staff.email (even by clerk WITHOUT auth.users.write, or by HR)
    //    NEVER changes users.email!
    const postPasswordClerkEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: clerkA.writeHeaders,
      payload: { email: 'tessa.directory@clinic.example' },
    });
    expect(postPasswordClerkEdit.statusCode).toBe(200);
    expect(postPasswordClerkEdit.json().email).toBe('tessa.directory@clinic.example');
    expect(postPasswordClerkEdit.json().loginStatus).toEqual({
      state: 'active',
      userId: staffRecord.userId,
      loginEmail: 'tessa.cole@clinic.example',
    });

    // Even clearing staff.email post-password leaves users.email completely untouched
    const postPasswordClear = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffRecord.id}`,
      headers: hrA.writeHeaders,
      payload: { email: '' },
    });
    expect(postPasswordClear.statusCode).toBe(200);
    expect(postPasswordClear.json().email).toBeNull();
    expect(postPasswordClear.json().loginStatus.loginEmail).toBe('tessa.cole@clinic.example');
  });

  it('requires a global Admin to change an unactivated user email when the user holds any role the caller cannot revoke', async () => {
    const app = await setupApp();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();
    const [branchB] = await appDb.db
      .insert(branches)
      .values({ code: 'NORTH', name: 'North Clinic', isActive: true })
      .returning();

    const allRoles = await appDb.db.select().from(roles);
    const roleBySlug = new Map(allRoles.map((r) => [r.slug, r]));

    // Custom role at Branch A holding a permission HR does NOT hold (platform.branches.manage)
    const [branchOpsRole] = await appDb.db
      .insert(roles)
      .values({
        slug: 'branch_ops',
        name: 'Branch Ops',
        isSystem: false,
        requireMfa: false,
      })
      .returning();
    await appDb.db.insert(rolePermissions).values({
      roleId: branchOpsRole!.id,
      permission: PLATFORM_PERMISSIONS.BRANCHES_MANAGE,
    });

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: 'admin', branchId: null },
    ]);

    const createInvitedStaffWithRole = async (
      code: string,
      email: string,
      roleId: string,
      roleBranchId: string | null,
    ) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/staff',
        headers: admin.writeHeaders,
        payload: {
          branchId: branchA!.id,
          employeeCode: code,
          firstName: 'Target',
          lastName: code,
          email,
          jobTitle: 'Specialist',
          createLogin: true,
        },
      });
      expect(res.statusCode).toBe(201);
      const created = res.json();
      await appDb.db.insert(userRoles).values({
        userId: created.userId,
        roleId,
        branchId: roleBranchId,
      });
      return created as { id: string; userId: string };
    };

    // Unrevocable cases for Branch A HR Manager:
    // 1. Target holds `hr` at Branch A (contains auth.roles.manage)
    const targetHr = await createInvitedStaffWithRole(
      'R-HR',
      'target-hr@clinic.example',
      roleBySlug.get('hr')!.id,
      branchA!.id,
    );
    // 2. Target holds global `admin`
    const targetAdmin = await createInvitedStaffWithRole(
      'R-ADM',
      'target-admin@clinic.example',
      roleBySlug.get('admin')!.id,
      null,
    );
    // 3. Target holds `branch_manager` at Branch B (another branch)
    const targetOtherBranch = await createInvitedStaffWithRole(
      'R-BRB',
      'target-brb@clinic.example',
      roleBySlug.get('branch_manager')!.id,
      branchB!.id,
    );
    // 4. Target holds `staff` at all branches (branchId = null)
    const targetAllBranches = await createInvitedStaffWithRole(
      'R-ALL',
      'target-all@clinic.example',
      roleBySlug.get('staff')!.id,
      null,
    );
    // 5. Target holds custom role with permission HR doesn't hold (platform.branches.manage)
    const targetHigherPerm = await createInvitedStaffWithRole(
      'R-OPS',
      'target-ops@clinic.example',
      branchOpsRole!.id,
      branchA!.id,
    );

    for (const [idx, target] of [
      targetHr,
      targetAdmin,
      targetOtherBranch,
      targetAllBranches,
      targetHigherPerm,
    ].entries()) {
      const refused = await app.inject({
        method: 'PATCH',
        url: `/api/v1/staff/${target.id}`,
        headers: hrA.writeHeaders,
        payload: { email: `hijack-${idx}@clinic.example` },
      });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error.message).toMatch(/global Admin/i);
    }

    // Global Admin CAN update email for an unactivated user holding privileged/unrevocable roles
    const adminEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${targetHr.id}`,
      headers: admin.writeHeaders,
      payload: { email: 'admin-updated-hr@clinic.example' },
    });
    expect(adminEdit.statusCode).toBe(200);
    expect(adminEdit.json().loginStatus.loginEmail).toBe('admin-updated-hr@clinic.example');

    // Positive check: Branch A HR Manager CAN still update email when target holds ONLY roles
    // HR can revoke (e.g. branch_manager at Branch A)
    const targetRevocable = await createInvitedStaffWithRole(
      'R-BM',
      'target-bm@clinic.example',
      roleBySlug.get('branch_manager')!.id,
      branchA!.id,
    );
    const hrAllowed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${targetRevocable.id}`,
      headers: hrA.writeHeaders,
      payload: { email: 'fixed-bm@clinic.example' },
    });
    expect(hrAllowed.statusCode).toBe(200);
    expect(hrAllowed.json().loginStatus.loginEmail).toBe('fixed-bm@clinic.example');
  });

  it('keeps the record, returns success with an invite-not-sent warning, and audits failure when invite or resend email sending fails', async () => {
    let shouldFailEmail = true;
    const deliveredMessages: Array<{ to: string; text: string }> = [];

    const flakyEmailService: EmailService = {
      async send(message) {
        if (shouldFailEmail) {
          // Include a fake token query param in the error to verify audit redaction too.
          throw new Error('SMTP 554 relay failed for /set-password?token=raw-secret-leak-check');
        }
        deliveredMessages.push({ to: message.to, text: message.text });
      },
    };

    const app = await setupApp(flakyEmailService);

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);

    // 1. POST /api/v1/staff with createLogin=true when email fails -> 201, record kept, warning returned, audited
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'FAIL-01',
        firstName: 'Faye',
        lastName: 'Fallback',
        email: 'faye@clinic.example',
        jobTitle: 'Optometrist',
        createLogin: true,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.userId).toEqual(expect.any(String));
    expect(created.loginStatus).toEqual({
      state: 'invited',
      userId: created.userId,
      loginEmail: 'faye@clinic.example',
    });
    expect(created.inviteEmailSent).toBe(false);
    expect(created.warning).toMatch(/not sent/i);
    expect(created.warning).toMatch(/Resend/i);

    // Staff & user rows both persist in DB
    const [persistedStaff] = await appDb.db.select().from(staff).where(eq(staff.id, created.id));
    expect(persistedStaff?.userId).toBe(created.userId);

    const [createFailAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'auth.user.invite_email_failed'),
          eq(auditLogs.targetId, created.userId),
        ),
      )
      .limit(1);
    expect(createFailAudit).toBeDefined();
    expect(createFailAudit?.outcome).toBe('failure');
    expect(createFailAudit?.branchId).toBe(branchA!.id);
    expect(createFailAudit?.metadata).toMatchObject({
      staffId: created.id,
      email: 'faye@clinic.example',
      isResend: false,
    });
    expect(JSON.stringify(createFailAudit?.metadata)).not.toContain('raw-secret-leak-check');

    // 2. POST /api/v1/staff/:staffId/login when email fails -> 201, login kept, warning returned, audited
    const [existingStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'FAIL-02',
        firstName: 'Owen',
        lastName: 'Outage',
        email: 'owen@clinic.example',
        jobTitle: 'Optician',
        isActive: true,
      })
      .returning();

    const addLoginRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${existingStaff!.id}/login`,
      headers: hrA.writeHeaders,
      payload: {},
    });
    expect(addLoginRes.statusCode).toBe(201);
    expect(addLoginRes.json()).toMatchObject({
      inviteEmailSent: false,
      warning: expect.stringMatching(/Resend/i),
      staff: {
        id: existingStaff!.id,
        loginStatus: { state: 'invited', loginEmail: 'owen@clinic.example' },
      },
    });
    const owenUserId = addLoginRes.json().staff.userId as string;

    const [loginFailAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'auth.user.invite_email_failed'),
          eq(auditLogs.targetId, owenUserId),
        ),
      )
      .limit(1);
    expect(loginFailAudit?.outcome).toBe('failure');
    expect(loginFailAudit?.metadata).toMatchObject({ isResend: false });

    // 3. POST /api/v1/staff/:staffId/login/resend-invite when email STILL fails -> 200, warning returned, audited
    const resendFailRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${existingStaff!.id}/login/resend-invite`,
      headers: hrA.writeHeaders,
    });
    expect(resendFailRes.statusCode).toBe(200);
    expect(resendFailRes.json()).toMatchObject({
      inviteEmailSent: false,
      warning: expect.stringMatching(/Resend/i),
    });

    const [resendFailAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'auth.user.invite_email_failed'),
          eq(auditLogs.targetId, owenUserId),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(resendFailAudit?.outcome).toBe('failure');
    expect(resendFailAudit?.metadata).toMatchObject({ isResend: true });

    // 4. Once SMTP recovers, Resend succeeds (inviteEmailSent: true, warning: null) and link works!
    shouldFailEmail = false;
    const resendOkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${existingStaff!.id}/login/resend-invite`,
      headers: hrA.writeHeaders,
    });
    expect(resendOkRes.statusCode).toBe(200);
    expect(resendOkRes.json()).toMatchObject({
      inviteEmailSent: true,
      warning: null,
    });
    expect(deliveredMessages).toHaveLength(1);
    const recoveredToken = extractInviteTokenFromText(deliveredMessages[0]!.text);

    const setPwdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset/confirm',
      headers: { origin: TEST_ORIGIN },
      payload: { token: recoveredToken, newPassword: 'Recovered-Staff-Password-2026!' },
    });
    expect(setPwdRes.statusCode).toBe(200);
  });
});
