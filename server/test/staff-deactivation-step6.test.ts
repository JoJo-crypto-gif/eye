import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_ROLE_SLUG, HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import {
  createSession,
  CSRF_HEADER_NAME,
  generateCsrfToken,
  generateTotpCode,
  getSessionCookieName,
  hashPassword,
  INVITE_NOT_SENT_WARNING,
  INVITE_TOKEN_TTL_MS,
  issueAuthToken,
  storeWebAuthnChallenge,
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
import {
  createDevCaptureEmailService,
  type DevCaptureEmailService,
  type EmailService,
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
const TEST_CSRF_SECRET = 'phase3-step6-deactivation-csrf-secret-32-chars-min';
const TEST_MFA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';
const NEW_STRONG_PASSWORD = 'Right-Recipient-Password-2027!';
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

describe('Phase 3 Step 6: staff deactivation, Admin-only reactivation, and wrong-recipient login reset', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;
  let emailService: DevCaptureEmailService;
  let passwordHash: string;
  let clockMs: number;

  const getNow = () => new Date(clockMs);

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
      now: getNow,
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

  it('deactivates staff without login and with login atomically (disabling login, deleting sessions, voiding auth tokens, and clearing challenges)', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);

    // 1. Deactivate staff member without a login
    const [noLoginStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'EMP-NO-LOGIN',
        firstName: 'Nora',
        lastName: 'Reception',
        jobTitle: 'Receptionist',
        isActive: true,
      })
      .returning();

    const deactivateNoLoginRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${noLoginStaff!.id}/deactivate`,
      headers: hrA.writeHeaders,
      payload: { reason: 'Contract ended' },
    });
    expect(deactivateNoLoginRes.statusCode).toBe(200);
    expect(deactivateNoLoginRes.json()).toMatchObject({
      disabledLogin: false,
      deletedSessions: 0,
      voidedAuthLinks: 0,
      deletedChallenges: 0,
      staff: {
        id: noLoginStaff!.id,
        isActive: false,
      },
    });
    expect(deactivateNoLoginRes.json().staff.deactivatedAt).toBe(getNow().toISOString());

    // Already deactivated -> 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${noLoginStaff!.id}/deactivate`,
          headers: hrA.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(409);

    // 2. Deactivate staff with active login, active session, 3 unused auth tokens, and pending WebAuthn challenge
    const targetActor = await createAndSignIn(app, 'bm-target@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const [loginStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: targetActor.userId,
        employeeCode: 'EMP-BM-1',
        firstName: 'Maya',
        lastName: 'Manager',
        email: 'bm-target@clinic.example',
        jobTitle: 'Branch Manager',
        isActive: true,
      })
      .returning();

    await issueAuthToken(appDb.db, {
      userId: targetActor.userId,
      purpose: 'set_password',
      ttlMs: INVITE_TOKEN_TTL_MS,
      now: getNow(),
    });
    await issueAuthToken(appDb.db, {
      userId: targetActor.userId,
      purpose: 'password_reset',
      ttlMs: 3600_000,
      now: getNow(),
    });
    await issueAuthToken(appDb.db, {
      userId: targetActor.userId,
      purpose: 'email_change',
      ttlMs: 3600_000,
      pendingEmail: 'maya.new@clinic.example',
      now: getNow(),
    });
    await storeWebAuthnChallenge(appDb.db, {
      userId: targetActor.userId,
      challenge: 'pending-challenge-deactivate-1',
      purpose: 'register',
      now: getNow(),
    });

    // Missing CSRF -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${loginStaff!.id}/deactivate`,
          headers: { origin: TEST_ORIGIN, cookie: hrA.cookie },
          payload: { reason: 'No CSRF' },
        })
      ).statusCode,
    ).toBe(403);

    const deactivateLoginRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${loginStaff!.id}/deactivate`,
      headers: hrA.writeHeaders,
      payload: { reason: 'Resigned from clinic' },
    });
    expect(deactivateLoginRes.statusCode).toBe(200);
    expect(deactivateLoginRes.json()).toMatchObject({
      disabledLogin: true,
      deletedSessions: 1,
      voidedAuthLinks: 3,
      deletedChallenges: 1,
      staff: {
        id: loginStaff!.id,
        isActive: false,
        loginStatus: { state: 'disabled' },
      },
    });

    // Active session immediately returns 401
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: targetActor.cookie },
        })
      ).statusCode,
    ).toBe(401);

    // Zero unused tokens and zero pending challenges remain
    const remainingUnusedTokens = await appDb.db
      .select()
      .from(authTokens)
      .where(and(eq(authTokens.userId, targetActor.userId), isNull(authTokens.usedAt)));
    expect(remainingUnusedTokens).toHaveLength(0);

    const remainingChallenges = await appDb.db
      .select()
      .from(webauthnChallenges)
      .where(eq(webauthnChallenges.userId, targetActor.userId));
    expect(remainingChallenges).toHaveLength(0);

    // Audit entry recorded cleanly with numeric counts
    const [deactAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'hr.staff.deactivated'), eq(auditLogs.targetId, loginStaff!.id)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(deactAudit?.branchId).toBe(branchA!.id);
    expect(deactAudit?.metadata).toMatchObject({
      disabledLogin: true,
      deletedSessions: 1,
      voidedAuthLinks: 3,
      deletedChallenges: 1,
      reason: 'Resigned from clinic',
    });
  });

  it('refuses wrong roles, cross-branch, self-deactivation, unrevokable target roles, and concurrent last-Admin deactivation', async () => {
    const app = await setupApp();
    const [branchA, branchB] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
      ])
      .returning();

    const admin1 = await createAndSignIn(app, 'admin1@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const admin2 = await createAndSignIn(app, 'admin2@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const hrB = await createAndSignIn(app, 'hr-b@clinic.example', [
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);
    const bmA = await createAndSignIn(app, 'bm-a@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const staffActor = await createAndSignIn(app, 'staff-a@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);

    // Custom role with platform.branches.manage (permission HR does NOT hold)
    const [branchOpsRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'branch_ops_test', name: 'Branch Ops', requireMfa: false })
      .returning();
    await appDb.db
      .insert(rolePermissions)
      .values({ roleId: branchOpsRole!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_MANAGE });

    // Create target users holding each category of role that HR-A cannot revoke:
    const otherHrA = await createAndSignIn(app, 'hr-peer@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const globalStaffUser = await createAndSignIn(app, 'global-staff@clinic.example', [
      { roleSlug: 'staff', branchId: null },
    ]);
    const crossBranchRoleUser = await createAndSignIn(app, 'cross-role@clinic.example', [
      { roleSlug: 'staff', branchId: branchB!.id },
    ]);
    const higherPermUser = await createAndSignIn(app, 'higher-perm@clinic.example', [
      { roleSlug: 'branch_ops_test', branchId: branchA!.id },
    ]);

    const [
      hrASelfStaff,
      admin1Staff,
      admin2Staff,
      otherHrStaff,
      globalStaffRec,
      crossBranchRoleStaff,
      higherPermStaff,
      ordinaryStaffA,
    ] = await appDb.db
      .insert(staff)
      .values([
        {
          branchId: branchA!.id,
          userId: hrA.userId,
          employeeCode: 'EMP-HRA-SELF',
          firstName: 'Self',
          lastName: 'Hr',
          jobTitle: 'HR Manager',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: admin1.userId,
          employeeCode: 'EMP-ADM-1',
          firstName: 'Admin',
          lastName: 'One',
          jobTitle: 'Administrator',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: admin2.userId,
          employeeCode: 'EMP-ADM-2',
          firstName: 'Admin',
          lastName: 'Two',
          jobTitle: 'Administrator',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: otherHrA.userId,
          employeeCode: 'EMP-HR-PEER',
          firstName: 'Peer',
          lastName: 'Hr',
          jobTitle: 'HR Manager',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: globalStaffUser.userId,
          employeeCode: 'EMP-GLOB',
          firstName: 'Global',
          lastName: 'Role',
          jobTitle: 'Coordinator',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: crossBranchRoleUser.userId,
          employeeCode: 'EMP-CROSS',
          firstName: 'Cross',
          lastName: 'BranchRole',
          jobTitle: 'Optometrist',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: higherPermUser.userId,
          employeeCode: 'EMP-HIGH',
          firstName: 'Higher',
          lastName: 'Perm',
          jobTitle: 'Ops Lead',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-ORD-A',
          firstName: 'Ordinary',
          lastName: 'Staff',
          jobTitle: 'Tech',
          isActive: true,
        },
      ])
      .returning();

    // 1. Anonymous (401), BM (403), Staff (403), Cross-branch HR-B (403) refused
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${ordinaryStaffA!.id}/deactivate`,
          headers: { origin: TEST_ORIGIN },
          payload: {},
        })
      ).statusCode,
    ).toBe(401);

    for (const actor of [bmA, staffActor, hrB]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${ordinaryStaffA!.id}/deactivate`,
            headers: actor.writeHeaders,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    }

    // 2. Self-deactivation refused (403) for both HR and global Admin
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${hrASelfStaff!.id}/deactivate`,
          headers: hrA.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${admin1Staff!.id}/deactivate`,
          headers: admin1.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    // 3. HR-A refused (403) deactivating any staff holding unrevokable roles (HR peer, Admin, all-branches, other-branch, higher-perm)
    for (const blockedTarget of [
      otherHrStaff!,
      admin2Staff!,
      globalStaffRec!,
      crossBranchRoleStaff!,
      higherPermStaff!,
    ]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${blockedTarget.id}/deactivate`,
            headers: hrA.writeHeaders,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    }

    // Verify rollback: Peer HR staff and login remain active and session still valid
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: otherHrA.cookie },
        })
      ).statusCode,
    ).toBe(200);

    // 4. Global Admin CAN deactivate Peer HR
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${otherHrStaff!.id}/deactivate`,
          headers: admin1.writeHeaders,
          payload: { reason: 'Admin-authorized offboarding' },
        })
      ).statusCode,
    ).toBe(200);

    // 5. Concurrent race between deactivateStaff (Admin 1 deactivating Admin 2) and revokeUserRole (Admin 2 revoking Admin 1):
    //    Both lock `roles WHERE slug = 'admin' FOR UPDATE`:
    //    - If deactivate wins (200), revoke sees 0 remaining active Admins -> 409.
    //    - If revoke wins (200), deactivate sees Admin 1 is no longer an Admin in DB -> 403.
    //    In both cases, strictly ONE succeeds and exactly 1 active global Admin remains!
    const adminRole = await getRoleBySlug(ADMIN_ROLE_SLUG);
    const [admin1Assignment] = await appDb.db
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(
        and(
          eq(userRoles.userId, admin1.userId),
          eq(userRoles.roleId, adminRole.id),
          isNull(userRoles.branchId),
        ),
      )
      .limit(1);

    const [deactOutcome, revokeOutcome] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/staff/${admin2Staff!.id}/deactivate`,
        headers: admin1.writeHeaders,
        payload: { reason: 'Concurrent last-admin race' },
      }),
      app.inject({
        method: 'DELETE',
        url: `/api/v1/users/${admin1.userId}/roles/${admin1Assignment!.id}`,
        headers: admin2.writeHeaders,
      }),
    ]);

    const statuses = [deactOutcome.statusCode, revokeOutcome.statusCode].sort();
    expect(statuses[0]).toBe(200);
    expect([403, 409]).toContain(statuses[1]);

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
    expect(remainingActiveAdmins).toHaveLength(1);

    // Also prove deterministically that deactivateStaff locks `roles WHERE slug = 'admin' FOR UPDATE`
    // and that two Admins racing to deactivate EACH OTHER yields strictly [200, 409] (or [200, 403])!
    const admin3 = await createAndSignIn(app, 'admin3@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const [admin3Staff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: admin3.userId,
        employeeCode: 'EMP-ADM-3',
        firstName: 'Admin',
        lastName: 'Three',
        jobTitle: 'Administrator',
        isActive: true,
      })
      .returning();

    const survivorActor = remainingActiveAdmins[0]!.userId === admin1.userId ? admin1 : admin2;
    const survivorStaff = remainingActiveAdmins[0]!.userId === admin1.userId ? admin1Staff! : admin2Staff!;

    const [deact3BySurvivor, deactSurvivorBy3] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/staff/${admin3Staff!.id}/deactivate`,
        headers: survivorActor.writeHeaders,
        payload: { reason: 'Mutual race A' },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/staff/${survivorStaff.id}/deactivate`,
        headers: admin3.writeHeaders,
        payload: { reason: 'Mutual race B' },
      }),
    ]);

    const mutualStatuses = [deact3BySurvivor.statusCode, deactSurvivorBy3.statusCode].sort();
    expect(mutualStatuses[0]).toBe(200);
    expect([403, 409]).toContain(mutualStatuses[1]);

    const finalActiveAdmins = await appDb.db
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
    expect(finalActiveAdmins).toHaveLength(1);
  });

  it('enforces Admin-only staff reactivation, clears all old user_roles, refuses inactive branches, and records audit entries', async () => {
    const app = await setupApp();
    const [branchA, inactiveBranch] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'CLOSED', name: 'Closed Annex', isActive: false },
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

    // Staff member with login & 2 roles (branch_manager at Branch A + global staff)
    const returningActor = await createAndSignIn(app, 'returning@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
      { roleSlug: 'staff', branchId: null },
    ]);
    const [returningStaff, inactiveBranchStaff] = await appDb.db
      .insert(staff)
      .values([
        {
          branchId: branchA!.id,
          userId: returningActor.userId,
          employeeCode: 'EMP-RET-1',
          firstName: 'Returning',
          lastName: 'Clinician',
          email: 'returning@clinic.example',
          jobTitle: 'Optometrist',
          isActive: true,
        },
        {
          branchId: inactiveBranch!.id,
          employeeCode: 'EMP-OLD-BR',
          firstName: 'Closed',
          lastName: 'BranchStaff',
          jobTitle: 'Optician',
          isActive: false,
          deactivatedAt: getNow(),
        },
      ])
      .returning();

    // Reactivating an already-active staff member -> 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${returningStaff!.id}/reactivate`,
          headers: admin.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(409);

    // Admin deactivates returningStaff first
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${returningStaff!.id}/deactivate`,
          headers: admin.writeHeaders,
          payload: { reason: 'Sabbatical' },
        })
      ).statusCode,
    ).toBe(200);

    // Non-Admins (HR, BM) refused (403) on reactivate
    for (const actor of [hrA, bmA]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/staff/${returningStaff!.id}/reactivate`,
            headers: actor.writeHeaders,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    }

    // Reactivating staff at an inactive branch -> 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${inactiveBranchStaff!.id}/reactivate`,
          headers: admin.writeHeaders,
          payload: {},
        })
      ).statusCode,
    ).toBe(409);

    // Prove reactivateStaff acquires FOR SHARE on the home branch inside the same transaction
    // so it cannot race with concurrent branch deactivation (FOR UPDATE):
    const lockClient = await appDb.pool.connect();
    let reactivatedEarly = false;
    try {
      await lockClient.query('BEGIN');
      await lockClient.query('SELECT id FROM branches WHERE id = $1 FOR UPDATE', [branchA!.id]);

      const pendingReactivate = app
        .inject({
          method: 'POST',
          url: `/api/v1/staff/${returningStaff!.id}/reactivate`,
          headers: admin.writeHeaders,
          payload: { reason: 'Returned from sabbatical' },
        })
        .then((res) => {
          reactivatedEarly = true;
          return res;
        });

      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(reactivatedEarly).toBe(false);

      await lockClient.query('COMMIT');
      const reactRes = await pendingReactivate;
      expect(reactRes.statusCode).toBe(200);
      expect(reactRes.json()).toMatchObject({
        reactivatedLogin: true,
        removedRoleCount: 2,
        staff: {
          id: returningStaff!.id,
          isActive: true,
          deactivatedAt: null,
          loginStatus: { state: 'active' },
        },
      });
    } finally {
      await lockClient.query('ROLLBACK').catch(() => {});
      lockClient.release();
    }

    // Zero old roles remain in user_roles
    const rolesAfterReactivate = await appDb.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, returningActor.userId));
    expect(rolesAfterReactivate).toHaveLength(0);

    // User can sign in again, and `/auth/me` shows zero assignments until explicitly granted again
    const loginAgain = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'returning@clinic.example', password: STRONG_PASSWORD },
    });
    expect(loginAgain.statusCode).toBe(200);
    const newCookie = extractCookiePair(loginAgain.headers['set-cookie']);
    const meAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: newCookie },
    });
    expect(meAfter.statusCode).toBe(200);
    expect(meAfter.json().assignments).toEqual([]);

    // Audit entries recorded for both staff and user
    const [staffReactAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'hr.staff.reactivated'),
          eq(auditLogs.targetId, returningStaff!.id),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(staffReactAudit?.metadata).toMatchObject({
      reactivatedLogin: true,
      removedRoleCount: 2,
      reason: 'Returned from sabbatical',
    });
  });

  it('allows freshly re-authenticated global Admin to reset a staff login that reached the wrong person (new email, wipes password/MFA/sessions/tokens, sends fresh invite)', async () => {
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

    // Wrong person claimed an account, set a password, enrolled TOTP + passkey + recovery codes, has active session + pending tokens + challenge
    const wrongPerson = await createAndSignIn(app, 'wrong.person@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const [compromisedStaff, adminOwnStaff, noLoginStaff, collisionStaff] = await appDb.db
      .insert(staff)
      .values([
        {
          branchId: branchA!.id,
          userId: wrongPerson.userId,
          employeeCode: 'EMP-WRONG',
          firstName: 'Right',
          lastName: 'Clinician',
          email: 'wrong.person@clinic.example',
          jobTitle: 'Optometrist',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          userId: admin.userId,
          employeeCode: 'EMP-ADM-SELF',
          firstName: 'Admin',
          lastName: 'Self',
          email: 'admin@clinic.example',
          jobTitle: 'Administrator',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-NOLOG',
          firstName: 'No',
          lastName: 'Login',
          jobTitle: 'Receptionist',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-COLLIDE',
          firstName: 'Taken',
          lastName: 'Email',
          email: 'already.staff@clinic.example',
          jobTitle: 'Optician',
          isActive: true,
        },
      ])
      .returning();

    // Enroll TOTP + recovery codes + passkey on wrongPerson's account
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: wrongPerson.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);
    const totpSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/totp/setup',
      headers: wrongPerson.writeHeaders,
    });
    const totpCode = await generateTotpCode({
      secret: totpSetup.json().secret as string,
      nowMs: clockMs,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/mfa/totp/confirm',
          headers: wrongPerson.writeHeaders,
          payload: { code: totpCode },
        })
      ).statusCode,
    ).toBe(200);

    const pkOpts = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/passkeys/register/options',
      headers: wrongPerson.writeHeaders,
    });
    const wrongAuth = new VirtualAuthenticator(wrongPerson.userId);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/passkeys/register/verify',
          headers: wrongPerson.writeHeaders,
          payload: {
            label: 'Wrong Person Key',
            response: wrongAuth.createRegistrationResponse({
              challenge: pkOpts.json().options.challenge as string,
              origin: TEST_ORIGIN,
              rpId: TEST_RP_ID,
              userVerified: true,
            }),
          },
        })
      ).statusCode,
    ).toBe(200);

    // Issue pending tokens + challenge on wrongPerson's account
    const oldSetPwd = await issueAuthToken(appDb.db, {
      userId: wrongPerson.userId,
      purpose: 'set_password',
      ttlMs: INVITE_TOKEN_TTL_MS,
      now: getNow(),
    });
    const oldReset = await issueAuthToken(appDb.db, {
      userId: wrongPerson.userId,
      purpose: 'password_reset',
      ttlMs: 3600_000,
      now: getNow(),
    });
    const oldEmailChange = await issueAuthToken(appDb.db, {
      userId: wrongPerson.userId,
      purpose: 'email_change',
      ttlMs: 3600_000,
      pendingEmail: 'attacker@clinic.example',
      now: getNow(),
    });
    await storeWebAuthnChallenge(appDb.db, {
      userId: wrongPerson.userId,
      challenge: 'wrong-person-pending-challenge',
      purpose: 'reauthenticate',
      now: getNow(),
    });

    // 1. Non-Admin (HR) refused 403; un-reauthenticated Admin refused 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${compromisedStaff!.id}/login/reset`,
          headers: hrA.writeHeaders,
          payload: { email: 'right.person@clinic.example' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${compromisedStaff!.id}/login/reset`,
          headers: admin.writeHeaders,
          payload: { email: 'right.person@clinic.example' },
        })
      ).statusCode,
    ).toBe(403);

    // Re-authenticate Admin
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

    // 2. Self-reset (403), no-login staff (409), user email collision (409), staff email collision (409) all refused cleanly
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${adminOwnStaff!.id}/login/reset`,
          headers: admin.writeHeaders,
          payload: { email: 'other@clinic.example' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${noLoginStaff!.id}/login/reset`,
          headers: admin.writeHeaders,
          payload: { email: 'nologin@clinic.example' },
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${compromisedStaff!.id}/login/reset`,
          headers: admin.writeHeaders,
          payload: { email: 'hr-a@clinic.example' },
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${compromisedStaff!.id}/login/reset`,
          headers: admin.writeHeaders,
          payload: { email: collisionStaff!.email! },
        })
      ).statusCode,
    ).toBe(409);

    // Verify collision rolled back completely (wrongPerson's TOTP and passkey still intact before real reset)
    expect(
      await appDb.db.select().from(userTotp).where(eq(userTotp.userId, wrongPerson.userId)),
    ).toHaveLength(1);

    // 3. Execute real recovery reset to right.person@clinic.example
    emailService.clear();
    const resetRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${compromisedStaff!.id}/login/reset`,
      headers: admin.writeHeaders,
      payload: {
        email: 'right.person@clinic.example',
        reason: 'Original invite went to wrong recipient',
      },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toMatchObject({
      previousEmail: 'wrong.person@clinic.example',
      newEmail: 'right.person@clinic.example',
      removedTotp: true,
      removedPasskeyCount: 1,
      removedRecoveryCodeCount: 10,
      deletedSessions: 1,
      voidedAuthLinks: 3,
      deletedChallenges: 2,
      inviteEmailSent: true,
      warning: null,
      staff: {
        id: compromisedStaff!.id,
        email: 'right.person@clinic.example',
        loginStatus: {
          state: 'invited',
          userId: wrongPerson.userId,
          loginEmail: 'right.person@clinic.example',
        },
      },
    });

    // Wrong person's session is dead, old password fails on both emails, all MFA factors/challenges wiped
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: wrongPerson.cookie },
        })
      ).statusCode,
    ).toBe(401);

    for (const emailAttempt of ['wrong.person@clinic.example', 'right.person@clinic.example']) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            headers: { origin: TEST_ORIGIN },
            payload: { email: emailAttempt, password: STRONG_PASSWORD },
          })
        ).statusCode,
      ).toBe(401);
    }

    expect(
      await appDb.db.select().from(userTotp).where(eq(userTotp.userId, wrongPerson.userId)),
    ).toHaveLength(0);
    expect(
      await appDb.db.select().from(userPasskeys).where(eq(userPasskeys.userId, wrongPerson.userId)),
    ).toHaveLength(0);
    expect(
      await appDb.db
        .select()
        .from(userRecoveryCodes)
        .where(eq(userRecoveryCodes.userId, wrongPerson.userId)),
    ).toHaveLength(0);
    expect(
      await appDb.db
        .select()
        .from(webauthnChallenges)
        .where(eq(webauthnChallenges.userId, wrongPerson.userId)),
    ).toHaveLength(0);
    expect(
      await appDb.db.select().from(sessions).where(eq(sessions.userId, wrongPerson.userId)),
    ).toHaveLength(0);

    // All old tokens are voided and fail redemption
    for (const oldRaw of [oldSetPwd.rawToken, oldReset.rawToken]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/auth/password-reset/confirm',
            headers: { origin: TEST_ORIGIN },
            payload: { token: oldRaw, newPassword: NEW_STRONG_PASSWORD },
          })
        ).statusCode,
      ).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/email/change/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: oldEmailChange.rawToken },
        })
      ).statusCode,
    ).toBe(400);

    // Fresh invite was emailed ONLY to right.person@clinic.example and activates cleanly
    const sentEmails = emailService.getCaptured();
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.to).toBe('right.person@clinic.example');
    const freshToken = extractInviteTokenFromText(sentEmails[0]!.text);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/password-reset/confirm',
          headers: { origin: TEST_ORIGIN },
          payload: { token: freshToken, newPassword: NEW_STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    const rightPersonLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: TEST_ORIGIN },
      payload: { email: 'right.person@clinic.example', password: NEW_STRONG_PASSWORD },
    });
    expect(rightPersonLogin.statusCode).toBe(200);
    expect(rightPersonLogin.json().status).toBe('authenticated');

    // Audit metadata has exact unredacted numbers
    const [resetAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'hr.staff.login_reset'),
          eq(auditLogs.targetId, compromisedStaff!.id),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(resetAudit?.metadata).toMatchObject({
      previousEmail: 'wrong.person@clinic.example',
      newEmail: 'right.person@clinic.example',
      removedTotp: true,
      removedPasskeyCount: 1,
      removedBackupCodeCount: 10,
      deletedSessions: 1,
      voidedAuthLinks: 3,
      deletedChallenges: 2,
      reason: 'Original invite went to wrong recipient',
    });
  }, 15_000);

  it('keeps the login reset committed, returns warning, and audits failure when the fresh invite email fails to send', async () => {
    const failingEmailService: EmailService = {
      async send() {
        throw new Error('SMTP gateway down');
      },
    };
    const app = await setupApp(failingEmailService);
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const target = await createAndSignIn(app, 'wrong.mail@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const [staffRow] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: target.userId,
        employeeCode: 'EMP-SMTP-FAIL',
        firstName: 'Smtp',
        lastName: 'Fallback',
        email: 'wrong.mail@clinic.example',
        jobTitle: 'Optician',
        isActive: true,
      })
      .returning();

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

    const resetRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffRow!.id}/login/reset`,
      headers: admin.writeHeaders,
      payload: { email: 'corrected@clinic.example' },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toMatchObject({
      inviteEmailSent: false,
      warning: INVITE_NOT_SENT_WARNING,
      newEmail: 'corrected@clinic.example',
      staff: {
        email: 'corrected@clinic.example',
        loginStatus: { state: 'invited', loginEmail: 'corrected@clinic.example' },
      },
    });

    // Wrong person's session is still revoked and delivery failure was audited
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: target.cookie },
        })
      ).statusCode,
    ).toBe(401);

    const [failAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.user.invite_email_failed'))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(failAudit?.targetId).toBe(target.userId);
    expect(failAudit?.outcome).toBe('failure');
  });

  it('counts only sign-in-capable active global Admins (excluding unactivated invited Admins), re-verifies live actor under admin role lock, and cleans up reactivation tokens/challenges + deactivation audit meta', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const adminRole = await getRoleBySlug(ADMIN_ROLE_SLUG);

    // Create 1 sign-in-capable Admin (admin1) and 1 unactivated invited Admin (invitedAdmin:
    // password_hash IS NULL, 0 passkeys — CANNOT sign in yet!).
    const admin1 = await createAndSignIn(app, 'admin1@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const [invitedAdminUser] = await appDb.db
      .insert(users)
      .values({ email: 'invited.admin@clinic.example', passwordHash: null, isActive: true })
      .returning();
    await appDb.db.insert(userRoles).values({
      userId: invitedAdminUser!.id,
      roleId: adminRole.id,
      branchId: null,
    });

    const [admin1Staff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: admin1.userId,
        employeeCode: 'EMP-ADM1',
        firstName: 'Primary',
        lastName: 'Admin',
        email: 'admin1@clinic.example',
        jobTitle: 'Clinic Director',
        isActive: true,
      })
      .returning();

    const [admin1RoleRow] = await appDb.db
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(
        and(
          eq(userRoles.userId, admin1.userId),
          eq(userRoles.roleId, adminRole.id),
          isNull(userRoles.branchId),
        ),
      )
      .limit(1);

    // Give invitedAdminUser a synthetic verified session (simulating another Admin acting)
    // to prove that revoking, disabling, or resetting admin1 is REFUSED (409) when the only
    // other global Admin has no password and no passkeys!
    const invitedAdminSession = await createSession(appDb.db, {
      userId: invitedAdminUser!.id,
      mfaStatus: 'verified',
      mfaVerifiedAt: getNow(),
      reauthenticatedAt: getNow(),
      ipAddress: '127.0.0.1',
      userAgent: 'invited-admin-test',
      maxAgeMs: 12 * 60 * 60 * 1000,
      now: getNow(),
    });
    const invitedAdminHeaders = {
      origin: TEST_ORIGIN,
      cookie: `${getSessionCookieName({ COOKIE_SECURE: false })}=${invitedAdminSession.rawToken}`,
      [CSRF_HEADER_NAME]: generateCsrfToken(invitedAdminSession.session.id, TEST_CSRF_SECRET),
    };

    // 1. Revoking admin1's global admin role -> 409 (invitedAdmin has no password/passkey!)
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/users/${admin1.userId}/roles/${admin1RoleRow!.id}`,
          headers: invitedAdminHeaders,
        })
      ).statusCode,
    ).toBe(409);

    // 2. Deactivating admin1 -> 409
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${admin1Staff!.id}/deactivate`,
          headers: invitedAdminHeaders,
          payload: { reason: 'Should fail' },
        })
      ).statusCode,
    ).toBe(409);

    // 3. Resetting admin1's login -> 409 (wiping admin1's password would leave 0 sign-in-capable Admins!)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${admin1Staff!.id}/login/reset`,
          headers: invitedAdminHeaders,
          payload: { email: 'new.admin1@clinic.example', reason: 'Should fail' },
        })
      ).statusCode,
    ).toBe(409);

    // 4. Once invitedAdminUser enrols a passkey (still password_hash IS NULL!), they ARE
    //    sign-in-capable, so resetting admin1's login is now allowed (200)!
    await appDb.db.insert(userPasskeys).values({
      userId: invitedAdminUser!.id,
      credentialId: 'invited-admin-passkey-cred-1',
      publicKey: 'dGVzdC1wdWJsaWMta2V5',
      counter: 0,
      deviceType: 'singleDevice',
      label: 'YubiKey',
    });

    const resetAfterPasskey = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${admin1Staff!.id}/login/reset`,
      headers: invitedAdminHeaders,
      payload: { email: 'recovered.admin1@clinic.example', reason: 'Second passkey admin active' },
    });
    expect(resetAfterPasskey.statusCode).toBe(200);

    // 5. Live actor re-check under admin role lock: hold roles WHERE slug='admin' FOR UPDATE,
    //    revoke caller's global admin role, fire revokeUserRole & resetStaffLogin -> both block
    //    on admin role lock and fail 403 once committed!
    const adminActor = await createAndSignIn(app, 'revoked.actor@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const victimUser = await createAndSignIn(app, 'victim.lock@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const [victimStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: victimUser.userId,
        employeeCode: 'EMP-VICTIM-LOCK',
        firstName: 'Victim',
        lastName: 'Target',
        email: 'victim.lock@clinic.example',
        jobTitle: 'Receptionist',
        isActive: true,
      })
      .returning();
    const [victimRoleRow] = await appDb.db
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(eq(userRoles.userId, victimUser.userId))
      .limit(1);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/reauthenticate',
          headers: adminActor.writeHeaders,
          payload: { password: STRONG_PASSWORD },
        })
      ).statusCode,
    ).toBe(200);

    const roleLockClient = await appDb.pool.connect();
    let actorOpsResolvedEarly = false;
    try {
      await roleLockClient.query('BEGIN');
      await roleLockClient.query("SELECT id FROM roles WHERE slug = 'admin' FOR UPDATE");
      await roleLockClient.query('DELETE FROM user_roles WHERE user_id = $1', [adminActor.userId]);

      const pendingRevoke = app
        .inject({
          method: 'DELETE',
          url: `/api/v1/users/${victimUser.userId}/roles/${victimRoleRow!.id}`,
          headers: adminActor.writeHeaders,
        })
        .then((res) => {
          actorOpsResolvedEarly = true;
          return res;
        });

      const pendingReset = app
        .inject({
          method: 'POST',
          url: `/api/v1/staff/${victimStaff!.id}/login/reset`,
          headers: adminActor.writeHeaders,
          payload: { email: 'hijack.victim@clinic.example' },
        })
        .then((res) => {
          actorOpsResolvedEarly = true;
          return res;
        });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(actorOpsResolvedEarly).toBe(false);

      await roleLockClient.query('COMMIT');
      const [revokeRes, resetRes] = await Promise.all([pendingRevoke, pendingReset]);
      expect(revokeRes.statusCode).toBe(403);
      expect(resetRes.statusCode).toBe(403);
    } finally {
      await roleLockClient.query('ROLLBACK').catch(() => {});
      roleLockClient.release();
    }

    // 6. Deactivation forwards ipAddress/userAgent/requestId to auth.user.disabled, and
    //    reactivation voids any pending auth_tokens and clears webauthn_challenges!
    const deactWithMeta = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${victimStaff!.id}/deactivate`,
      headers: {
        ...invitedAdminHeaders,
        'user-agent': 'DeactAuditClient/1.0',
      },
      payload: { reason: 'Meta forwarding check' },
    });
    expect(deactWithMeta.statusCode).toBe(200);

    const [disabledAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'auth.user.disabled'), eq(auditLogs.targetId, victimUser.userId)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(disabledAudit?.ipAddress).toBeTruthy();
    expect(disabledAudit?.userAgent).toBe('DeactAuditClient/1.0');
    expect(disabledAudit?.requestId).toBeTruthy();

    // Plant leftover pending tokens & WebAuthn challenge before reactivation
    await issueAuthToken(appDb.db, {
      userId: victimUser.userId,
      purpose: 'password_reset',
      ttlMs: 3600_000,
      now: getNow(),
    });
    await issueAuthToken(appDb.db, {
      userId: victimUser.userId,
      purpose: 'email_change',
      pendingEmail: 'stale.change@clinic.example',
      ttlMs: 3600_000,
      now: getNow(),
    });
    await storeWebAuthnChallenge(appDb.db, {
      userId: victimUser.userId,
      challenge: 'stale-reactivation-challenge',
      purpose: 'reauthenticate',
      now: getNow(),
    });

    const reactCleanRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${victimStaff!.id}/reactivate`,
      headers: invitedAdminHeaders,
      payload: { reason: 'Defense-in-depth cleanup' },
    });
    expect(reactCleanRes.statusCode).toBe(200);

    const remainingPendingTokens = await appDb.db
      .select()
      .from(authTokens)
      .where(and(eq(authTokens.userId, victimUser.userId), isNull(authTokens.usedAt)));
    expect(remainingPendingTokens).toHaveLength(0);

    const remainingChallenges = await appDb.db
      .select()
      .from(webauthnChallenges)
      .where(eq(webauthnChallenges.userId, victimUser.userId));
    expect(remainingChallenges).toHaveLength(0);
  }, 15_000);
});
