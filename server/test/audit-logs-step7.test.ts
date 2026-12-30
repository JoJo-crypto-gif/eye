import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADMIN_ROLE_SLUG,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuditLogEntry,
} from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { CSRF_HEADER_NAME, hashPassword } from '../src/platform/auth/index.js';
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
    CSRF_SECRET: 'phase3-step7-audit-log-csrf-secret-value-at-least-32-chars',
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

type SignedInActor = {
  userId: string;
  email: string;
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Phase 3 Step 7: read-only, paginated, branch-scoped audit log', () => {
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
      email,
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

  it('refuses anonymous and wrong roles (staff, branch_manager, custom role without audit.logs.read) and stays strictly read-only', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const [customNoAuditRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'hr_viewer_no_audit', name: 'HR Viewer No Audit', requireMfa: false })
      .returning();
    await appDb.db.insert(rolePermissions).values([
      { roleId: customNoAuditRole!.id, permission: HR_PERMISSIONS.STAFF_READ },
      { roleId: customNoAuditRole!.id, permission: PLATFORM_PERMISSIONS.AUTH_USERS_READ },
      { roleId: customNoAuditRole!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_READ },
    ]);

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const branchManager = await createAndSignIn(app, 'bm@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const staffActor = await createAndSignIn(app, 'staff@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const customActor = await createAndSignIn(app, 'custom@clinic.example', [
      { roleSlug: 'hr_viewer_no_audit', branchId: branchA!.id },
    ]);

    // Anonymous -> 401
    expect((await app.inject({ method: 'GET', url: '/api/v1/audit-logs' })).statusCode).toBe(401);

    // Wrong roles -> 403
    for (const actor of [branchManager, staffActor, customActor]) {
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/audit-logs',
            headers: { cookie: actor.cookie },
          })
        ).statusCode,
      ).toBe(403);
    }

    // Read-only: write/delete methods are not exposed (404)
    for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
      expect(
        (
          await app.inject({
            method,
            url: '/api/v1/audit-logs',
            headers: admin.writeHeaders,
            payload: method === 'DELETE' ? undefined : {},
          })
        ).statusCode,
      ).toBe(404);
    }
  });

  it('enforces branch isolation, Admin-only global entries, strict globalOnly parsing, and Admin-only ipAddress/userAgent', async () => {
    const app = await setupApp();
    const [branchA, branchB] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
      ])
      .returning();

    // Custom non-Admin role holding audit.logs.read across all branches
    const [regionalAuditorRole] = await appDb.db
      .insert(roles)
      .values({ slug: 'regional_auditor', name: 'Regional Auditor', requireMfa: false })
      .returning();
    await appDb.db.insert(rolePermissions).values({
      roleId: regionalAuditorRole!.id,
      permission: PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
    });

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const regionalAuditor = await createAndSignIn(app, 'auditor@clinic.example', [
      { roleSlug: 'regional_auditor', branchId: null },
    ]);

    // Seed explicit global, Branch A, and Branch B entries with sensitive IP & User-Agent
    await appDb.db.insert(auditLogs).values([
      {
        actorUserId: admin.userId,
        branchId: null,
        action: 'auth.role.created',
        targetType: 'role',
        outcome: 'success',
        metadata: { slug: 'custom_global' },
        ipAddress: '203.0.113.10',
        userAgent: 'AdminDesktopBrowser/9.0',
        requestId: 'req-global-1',
      },
      {
        actorUserId: hrA.userId,
        branchId: branchA!.id,
        action: 'hr.staff.created',
        targetType: 'staff',
        outcome: 'success',
        metadata: { employeeCode: 'EMP-A1' },
        ipAddress: '203.0.113.42',
        userAgent: 'ClinicWorkstation/2.0',
        requestId: 'req-branch-a-1',
      },
      {
        actorUserId: admin.userId,
        branchId: branchB!.id,
        action: 'hr.staff.created',
        targetType: 'staff',
        outcome: 'success',
        metadata: { employeeCode: 'EMP-B1' },
        ipAddress: '203.0.113.99',
        userAgent: 'NorthDeskBrowser/3.1',
        requestId: 'req-branch-b-1',
      },
    ]);

    // 1. HR-A sees ONLY Branch A entries, never Branch B or global entries
    const hrARes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { cookie: hrA.cookie },
    });
    expect(hrARes.statusCode).toBe(200);
    expect(hrARes.headers['cache-control']).toBe('no-store');
    const hrAItems = hrARes.json().items as AuditLogEntry[];
    expect(hrAItems.length).toBeGreaterThanOrEqual(1);
    expect(hrAItems.every((item) => item.branchId === branchA!.id)).toBe(true);
    expect(hrAItems.some((item) => item.action === 'auth.role.created')).toBe(false);
    expect(hrAItems.some((item) => item.requestId === 'req-branch-b-1')).toBe(false);

    // 2. HR-A is refused 403 for Branch B filter and for globalOnly=true
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/audit-logs?branchId=${branchB!.id}`,
          headers: { cookie: hrA.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?globalOnly=true',
          headers: { cookie: hrA.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // 3. Strict globalOnly parsing: "false" MUST parse as false (NEVER true!), invalid strings -> 400
    const hrAGlobalFalseRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?globalOnly=false',
      headers: { cookie: hrA.cookie },
    });
    expect(hrAGlobalFalseRes.statusCode).toBe(200);
    const hrAGlobalFalseItems = hrAGlobalFalseRes.json().items as AuditLogEntry[];
    expect(hrAGlobalFalseItems.every((item) => item.branchId === branchA!.id)).toBe(true);

    const adminGlobalFalseRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?globalOnly=false',
      headers: { cookie: admin.cookie },
    });
    expect(adminGlobalFalseRes.statusCode).toBe(200);
    const adminGlobalFalseItems = adminGlobalFalseRes.json().items as AuditLogEntry[];
    // Must include branch-scoped rows (NOT treated as globalOnly=true!)
    expect(adminGlobalFalseItems.some((item) => item.branchId === branchA!.id)).toBe(true);
    expect(adminGlobalFalseItems.some((item) => item.branchId === branchB!.id)).toBe(true);

    const adminGlobalTrueRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?globalOnly=true',
      headers: { cookie: admin.cookie },
    });
    expect(adminGlobalTrueRes.statusCode).toBe(200);
    const adminGlobalTrueItems = adminGlobalTrueRes.json().items as AuditLogEntry[];
    expect(adminGlobalTrueItems.length).toBeGreaterThanOrEqual(1);
    expect(adminGlobalTrueItems.every((item) => item.branchId === null)).toBe(true);

    for (const invalidGlobalOnly of ['yes', 'no', '1', '0', 'notabool']) {
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/audit-logs?globalOnly=${invalidGlobalOnly}`,
            headers: { cookie: admin.cookie },
          })
        ).statusCode,
      ).toBe(400);
    }

    // globalOnly=true + branchId is rejected 400
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/audit-logs?globalOnly=true&branchId=${branchA!.id}`,
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(400);

    // 4. Non-Admin with all-branches audit.logs.read STILL never sees branch_id IS NULL and gets 403 on globalOnly=true
    const regionalRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { cookie: regionalAuditor.cookie },
    });
    expect(regionalRes.statusCode).toBe(200);
    const regionalItems = regionalRes.json().items as AuditLogEntry[];
    expect(regionalItems.some((item) => item.requestId === 'req-branch-a-1')).toBe(true);
    expect(regionalItems.some((item) => item.requestId === 'req-branch-b-1')).toBe(true);
    expect(regionalItems.every((item) => item.branchId !== null)).toBe(true);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?globalOnly=true',
          headers: { cookie: regionalAuditor.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // 5. ipAddress and userAgent are returned to global Admins ONLY (null and absent for all non-Admins)
    const adminAllRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=hr.staff.created',
      headers: { cookie: admin.cookie },
    });
    expect(adminAllRes.statusCode).toBe(200);
    const adminBranchAEntry = (adminAllRes.json().items as AuditLogEntry[]).find(
      (item) => item.requestId === 'req-branch-a-1',
    );
    expect(adminBranchAEntry?.ipAddress).toBe('203.0.113.42');
    expect(adminBranchAEntry?.userAgent).toBe('ClinicWorkstation/2.0');

    // Non-Admins (both branch HR and all-branches Regional Auditor) receive null and zero raw IP/UA leakage
    for (const nonAdminRes of [hrARes, regionalRes]) {
      const items = nonAdminRes.json().items as AuditLogEntry[];
      expect(items.every((item) => item.ipAddress === null && item.userAgent === null)).toBe(true);
      const serialized = JSON.stringify(items);
      expect(serialized).not.toContain('203.0.113.42');
      expect(serialized).not.toContain('ClinicWorkstation/2.0');
      expect(serialized).not.toContain('203.0.113.99');
      expect(serialized).not.toContain('NorthDeskBrowser/3.1');
    }
  });

  it('shows staff branch transfers in both source and destination branch logs and redacts snapshot for source-branch-only non-Admins', async () => {
    const app = await setupApp();
    const [branchA, branchB, branchC] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
        { code: 'EAST', name: 'East Clinic', isActive: true },
      ])
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const hrB = await createAndSignIn(app, 'hr-b@clinic.example', [
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);
    const hrC = await createAndSignIn(app, 'hr-c@clinic.example', [
      { roleSlug: 'hr', branchId: branchC!.id },
    ]);
    const hrAB = await createAndSignIn(app, 'hr-ab@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);

    // Create Ada Lovelace at Branch A with distinct phone & email
    const createStaffRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: admin.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-TR-1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada.private@clinic.example',
        phone: '+1-555-867-5309',
        jobTitle: 'Optometrist',
      },
    });
    expect(createStaffRes.statusCode).toBe(201);
    const staffId = createStaffRes.json().id as string;

    // Transfer Ada from Branch A -> Branch B while also updating phone & email
    const transferRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffId}`,
      headers: {
        ...admin.writeHeaders,
        'user-agent': 'AdminTransferClient/1.0',
      },
      payload: {
        branchId: branchB!.id,
        email: 'ada.north@clinic.example',
        phone: '+1-555-999-0001',
      },
    });
    expect(transferRes.statusCode).toBe(200);

    // 1. Source-branch-only HR (Branch A) sees the transfer with ONLY staffName, fromBranchId, toBranchId
    const hrATransferRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=hr.staff.updated',
      headers: { cookie: hrA.cookie },
    });
    expect(hrATransferRes.statusCode).toBe(200);
    const hrAItems = hrATransferRes.json().items as AuditLogEntry[];
    expect(hrAItems).toHaveLength(1);
    const sourceEntry = hrAItems[0]!;
    expect(sourceEntry.targetId).toBe(staffId);
    expect(sourceEntry.transferFromBranch).toEqual({
      id: branchA!.id,
      code: 'MAIN',
      name: 'Main Clinic',
    });
    expect(sourceEntry.transferToBranch).toEqual({
      id: branchB!.id,
      code: 'NORTH',
      name: 'North Clinic',
    });
    expect(sourceEntry.metadata).toEqual({
      staffName: 'Ada Lovelace',
      fromBranchId: branchA!.id,
      toBranchId: branchB!.id,
    });
    expect('before' in sourceEntry.metadata).toBe(false);
    expect('after' in sourceEntry.metadata).toBe(false);
    expect('phone' in sourceEntry.metadata).toBe(false);
    expect('email' in sourceEntry.metadata).toBe(false);
    expect(sourceEntry.ipAddress).toBeNull();
    expect(sourceEntry.userAgent).toBeNull();

    const serializedSourceEntry = JSON.stringify(sourceEntry);
    expect(serializedSourceEntry).not.toContain('ada.private@clinic.example');
    expect(serializedSourceEntry).not.toContain('ada.north@clinic.example');
    expect(serializedSourceEntry).not.toContain('+1-555-867-5309');
    expect(serializedSourceEntry).not.toContain('+1-555-999-0001');
    expect(serializedSourceEntry).not.toContain('AdminTransferClient/1.0');

    // 2. Destination-branch HR (Branch B) sees the transfer WITH full before/after snapshot, still without IP/UA
    const hrBTransferRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=hr.staff.updated',
      headers: { cookie: hrB.cookie },
    });
    expect(hrBTransferRes.statusCode).toBe(200);
    const hrBItems = hrBTransferRes.json().items as AuditLogEntry[];
    expect(hrBItems).toHaveLength(1);
    expect(hrBItems[0]!.metadata).toMatchObject({
      transferred: true,
      fromBranchId: branchA!.id,
      toBranchId: branchB!.id,
      before: { email: 'ada.private@clinic.example', phone: '+1-555-867-5309' },
      after: { email: 'ada.north@clinic.example', phone: '+1-555-999-0001' },
    });
    expect(hrBItems[0]!.ipAddress).toBeNull();
    expect(hrBItems[0]!.userAgent).toBeNull();

    // 3. HR holding BOTH Branch A & Branch B has primary access to destination branch -> full snapshot, still no IP/UA
    const hrABTransferRes = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?action=hr.staff.updated&branchId=${branchA!.id}`,
      headers: { cookie: hrAB.cookie },
    });
    expect(hrABTransferRes.statusCode).toBe(200);
    const hrABItems = hrABTransferRes.json().items as AuditLogEntry[];
    expect(hrABItems).toHaveLength(1);
    expect('before' in hrABItems[0]!.metadata).toBe(true);
    expect('after' in hrABItems[0]!.metadata).toBe(true);
    expect(hrABItems[0]!.ipAddress).toBeNull();

    // 4. Unrelated third branch HR (Branch C) does NOT see the transfer
    const hrCTransferRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=hr.staff.updated',
      headers: { cookie: hrC.cookie },
    });
    expect(hrCTransferRes.statusCode).toBe(200);
    expect(hrCTransferRes.json().items).toHaveLength(0);

    // 5. Global Admin sees full snapshot + IP/UA when filtering by Branch A OR Branch B, and NOT Branch C
    for (const branchId of [branchA!.id, branchB!.id]) {
      const adminBranchRes = await app.inject({
        method: 'GET',
        url: `/api/v1/audit-logs?action=hr.staff.updated&branchId=${branchId}`,
        headers: { cookie: admin.cookie },
      });
      expect(adminBranchRes.statusCode).toBe(200);
      const items = adminBranchRes.json().items as AuditLogEntry[];
      expect(items).toHaveLength(1);
      expect('after' in items[0]!.metadata).toBe(true);
      expect(items[0]!.ipAddress).toBeTruthy();
      expect(items[0]!.userAgent).toBe('AdminTransferClient/1.0');
    }

    const adminBranchCRes = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?action=hr.staff.updated&branchId=${branchC!.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(adminBranchCRes.statusCode).toBe(200);
    expect(adminBranchCRes.json().items).toHaveLength(0);
  });

  it('includes the entire "to" calendar day, validates date ranges, and supports filtering and pagination', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);

    // Insert deterministic timestamps spanning June 14..16, including a microsecond timestamp
    // at 23:59:59.999500Z on June 15!
    await ownerDb.pool.query(
      `INSERT INTO audit_logs (actor_user_id, branch_id, action, target_type, outcome, metadata, request_id, created_at)
       VALUES
         ($1, $2, 'hr.staff.created', 'staff', 'success', '{}'::jsonb, 'day-14-late',  '2026-06-14T23:59:59.999000Z'::timestamptz),
         ($1, $2, 'hr.staff.created', 'staff', 'success', '{}'::jsonb, 'day-15-start', '2026-06-15T00:00:00.000000Z'::timestamptz),
         ($1, $2, 'hr.staff.updated', 'staff', 'failure', '{}'::jsonb, 'day-15-mid',   '2026-06-15T14:30:00.000000Z'::timestamptz),
         ($1, $2, 'hr.staff.updated', 'staff', 'denied',  '{}'::jsonb, 'day-15-end',   '2026-06-15T23:59:59.999500Z'::timestamptz),
         ($1, $2, 'hr.staff.created', 'staff', 'success', '{}'::jsonb, 'day-16-start', '2026-06-16T00:00:00.000000Z'::timestamptz)`,
      [admin.userId, branchA!.id],
    );

    // Whole-day query: from=2026-06-15&to=2026-06-15 MUST include start, mid, and 23:59:59.999500Z,
    // and strictly exclude June 14 23:59:59.999Z and June 16 00:00:00.000Z.
    const sameDayRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?from=2026-06-15&to=2026-06-15&targetType=staff',
      headers: { cookie: admin.cookie },
    });
    expect(sameDayRes.statusCode).toBe(200);
    const sameDayIds = (sameDayRes.json().items as AuditLogEntry[]).map((item) => item.requestId);
    expect(sameDayIds).toEqual(['day-15-end', 'day-15-mid', 'day-15-start']);

    // Inverted range and invalid calendar date return 400
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?from=2026-06-16&to=2026-06-15',
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?to=2026-02-30',
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(400);

    // Extreme out-of-range dates/datetimes must return 400 VALIDATION_ERROR (never 500)
    for (const badQuery of [
      'to=9999-12-31',
      'from=0000-01-01T00:00:00Z',
      'from=1969-12-31',
      'to=9999-01-01T00:00:00Z',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/audit-logs?${badQuery}`,
        headers: { cookie: admin.cookie },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }

    // Valid PostgreSQL-safe boundary (1970-01-01..9998-12-31) succeeds cleanly
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?from=1970-01-01&to=9998-12-31',
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(200);

    // Outcome + action + actorUserId filters + pagination
    const deniedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?outcome=denied&action=staff.updated&actorUserId=${admin.userId}`,
      headers: { cookie: admin.cookie },
    });
    expect(deniedRes.statusCode).toBe(200);
    expect((deniedRes.json().items as AuditLogEntry[]).map((i) => i.requestId)).toEqual([
      'day-15-end',
    ]);

    const page1 = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?from=2026-06-14&to=2026-06-16&targetType=staff&page=1&pageSize=2',
      headers: { cookie: admin.cookie },
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json().pagination).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect((page1.json().items as AuditLogEntry[]).map((i) => i.requestId)).toEqual([
      'day-16-start',
      'day-15-end',
    ]);

    const page3 = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?from=2026-06-14&to=2026-06-16&targetType=staff&page=3&pageSize=2',
      headers: { cookie: admin.cookie },
    });
    expect(page3.statusCode).toBe(200);
    expect((page3.json().items as AuditLogEntry[]).map((i) => i.requestId)).toEqual([
      'day-14-late',
    ]);
  });

  it('defines IS NOT NULL partial expression indexes and EXPLAIN (enable_seqscan off) uses them for transfer queries', async () => {
    // 1. Inspect pg_indexes directly to confirm predicate uses IS NOT NULL (not metadata ? 'key')
    const idxResult = await ownerDb.pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'audit_logs'
         AND indexname IN ('audit_logs_from_branch_idx', 'audit_logs_to_branch_idx')
       ORDER BY indexname`,
    );
    expect(idxResult.rows).toHaveLength(2);
    const fromIdx = idxResult.rows.find((row) => row.indexname === 'audit_logs_from_branch_idx')!;
    const toIdx = idxResult.rows.find((row) => row.indexname === 'audit_logs_to_branch_idx')!;

    expect(fromIdx.indexdef).toContain("metadata ->> 'fromBranchId'");
    expect(fromIdx.indexdef).toContain('IS NOT NULL');
    expect(fromIdx.indexdef).not.toContain('?');

    expect(toIdx.indexdef).toContain("metadata ->> 'toBranchId'");
    expect(toIdx.indexdef).toContain('IS NOT NULL');
    expect(toIdx.indexdef).not.toContain('?');

    // 2. Seed enough background rows in another branch + ANALYZE so the planner reflects real
    //    selectivity, and verify EXPLAIN with enable_seqscan = off uses both partial indexes
    //    for single-branch, multi-branch, and non-Admin (branch_id IS NOT NULL) transfer queries.
    const [branchA, branchB, branchC] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
        { code: 'EAST', name: 'East Clinic', isActive: true },
      ])
      .returning();

    await ownerDb.pool.query(
      `INSERT INTO audit_logs (branch_id, action, target_type, outcome, metadata)
       SELECT $1::uuid, 'hr.staff.created', 'staff', 'success', jsonb_build_object('employeeCode', 'EMP-' || g)
       FROM generate_series(1, 300) AS g`,
      [branchB!.id],
    );
    await appDb.db.insert(auditLogs).values({
      branchId: branchB!.id,
      action: 'hr.staff.updated',
      targetType: 'staff',
      outcome: 'success',
      metadata: { transferred: true, fromBranchId: branchA!.id, toBranchId: branchB!.id },
    });
    await ownerDb.pool.query('ANALYZE audit_logs');

    const client = await appDb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');

      // Single-branch non-Admin transfer match query (exact SQL shape emitted by AuditLogQueryService)
      const singlePlanRes = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (FORMAT TEXT)
         SELECT id
         FROM audit_logs
         WHERE branch_id IS NOT NULL
           AND (
             branch_id = $1
             OR (metadata ->> 'fromBranchId') = $2
             OR (metadata ->> 'toBranchId') = $3
           )`,
        [branchA!.id, branchA!.id, branchA!.id],
      );
      const singlePlanText = singlePlanRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(singlePlanText).toContain('audit_logs_from_branch_idx');
      expect(singlePlanText).toContain('audit_logs_to_branch_idx');
      expect(singlePlanText).not.toContain('Seq Scan on audit_logs');

      // Multi-branch non-Admin transfer match query (`IN (...)`)
      const multiPlanRes = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (FORMAT TEXT)
         SELECT id
         FROM audit_logs
         WHERE branch_id IS NOT NULL
           AND (
             branch_id IN ($1, $2)
             OR (metadata ->> 'fromBranchId') IN ($3, $4)
             OR (metadata ->> 'toBranchId') IN ($5, $6)
           )`,
        [branchA!.id, branchC!.id, branchA!.id, branchC!.id, branchA!.id, branchC!.id],
      );
      const multiPlanText = multiPlanRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(multiPlanText).toContain('audit_logs_from_branch_idx');
      expect(multiPlanText).toContain('audit_logs_to_branch_idx');
      expect(multiPlanText).not.toContain('Seq Scan on audit_logs');

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('prevents cross-branch and global role leakage in auth.user.reactivated and branch-scoped auth.user_role audit logs', async () => {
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

    const adminRole = await getRoleBySlug(ADMIN_ROLE_SLUG);
    const hrRole = await getRoleBySlug('hr');
    const bmRole = await getRoleBySlug('branch_manager');
    const staffRole = await getRoleBySlug('staff');

    // Create a user with a hidden global Admin role + a staff record at Branch A
    const targetUser = await createAndSignIn(app, 'dual.person@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);

    const createStaffRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: admin.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-LEAK-1',
        firstName: 'Hidden',
        lastName: 'Director',
        email: 'dual.person@clinic.example',
        jobTitle: 'Clinical Director',
      },
    });
    expect(createStaffRes.statusCode).toBe(201);
    const staffId = createStaffRes.json().id as string;
    await ownerDb.pool.query('UPDATE staff SET user_id = $1 WHERE id = $2', [
      targetUser.userId,
      staffId,
    ]);

    // 1. Branch-scoped role assign & revoke MUST NOT leak hidden global Admin permissions into
    //    beforePermissions / afterPermissions on Branch A audit logs.
    const assignBm = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${targetUser.userId}/roles`,
      headers: admin.writeHeaders,
      payload: { roleId: bmRole.id, branchId: branchA!.id },
    });
    expect(assignBm.statusCode).toBe(201);
    const bmAssignmentId = assignBm.json().assignment.id as string;

    const revokeBm = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${targetUser.userId}/roles/${bmAssignmentId}`,
      headers: admin.writeHeaders,
    });
    expect(revokeBm.statusCode).toBe(200);

    const hrRoleAuditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=auth.user_role',
      headers: { cookie: hrA.cookie },
    });
    expect(hrRoleAuditRes.statusCode).toBe(200);
    const roleEntries = hrRoleAuditRes.json().items as AuditLogEntry[];
    const assignedEntry = roleEntries.find((e) => e.action === 'auth.user_role.assigned');
    const revokedEntry = roleEntries.find((e) => e.action === 'auth.user_role.revoked');
    expect(assignedEntry).toBeDefined();
    expect(revokedEntry).toBeDefined();

    // Branch A beforePermissions before assigning branch_manager MUST be [] (NOT Admin's 10 perms!)
    expect(assignedEntry!.metadata.beforePermissions).toEqual([]);
    expect(assignedEntry!.metadata.afterPermissions).toEqual([
      PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
      PLATFORM_PERMISSIONS.AUTH_USERS_READ,
      HR_PERMISSIONS.STAFF_READ,
      PLATFORM_PERMISSIONS.BRANCHES_READ,
    ]);
    expect(revokedEntry!.metadata.beforePermissions).toEqual([
      PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
      PLATFORM_PERMISSIONS.AUTH_USERS_READ,
      HR_PERMISSIONS.STAFF_READ,
      PLATFORM_PERMISSIONS.BRANCHES_READ,
    ]);
    expect(revokedEntry!.metadata.afterPermissions).toEqual([]);
    expect(JSON.stringify(roleEntries)).not.toContain(PLATFORM_PERMISSIONS.BRANCHES_MANAGE);
    expect(JSON.stringify(roleEntries)).not.toContain(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE);

    // 2. Reactivation writes auth.user.reactivated at branchId: null (Admin-only) while
    //    hr.staff.reactivated stays branch-scoped with no cross-branch role list.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffId}/deactivate`,
          headers: admin.writeHeaders,
          payload: { reason: 'Temporary leave' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/staff/${staffId}/reactivate`,
          headers: admin.writeHeaders,
          payload: { reason: 'Returned' },
        })
      ).statusCode,
    ).toBe(200);

    const hrAfterReact = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=reactivated',
      headers: { cookie: hrA.cookie },
    });
    expect(hrAfterReact.statusCode).toBe(200);
    const hrReactItems = hrAfterReact.json().items as AuditLogEntry[];
    expect(hrReactItems.some((e) => e.action === 'hr.staff.reactivated')).toBe(true);
    expect(hrReactItems.some((e) => e.action === 'auth.user.reactivated')).toBe(false);
    expect(JSON.stringify(hrReactItems)).not.toContain(branchB!.id);

    const adminUserReact = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=auth.user.reactivated&globalOnly=true',
      headers: { cookie: admin.cookie },
    });
    expect(adminUserReact.statusCode).toBe(200);
    const adminReactItems = adminUserReact.json().items as AuditLogEntry[];
    expect(adminReactItems).toHaveLength(1);
    expect(adminReactItems[0]!.branchId).toBeNull();
    expect(adminReactItems[0]!.metadata.removedRoleCount).toBe(2);

    // 3. Read-time defense in depth: even for a legacy auth.user.reactivated row stored with
    //    branchId = branchA, a non-Admin at Branch A sees ONLY Branch A entries in removedRoles
    //    and never sees global (branchId: null) Admin or Branch B roles.
    await appDb.db.insert(auditLogs).values({
      actorUserId: admin.userId,
      branchId: branchA!.id,
      action: 'auth.user.reactivated',
      targetType: 'user',
      targetId: targetUser.userId,
      outcome: 'success',
      metadata: {
        staffId,
        email: 'dual.person@clinic.example',
        removedRoleCount: 3,
        removedRoles: [
          { roleId: adminRole.id, roleSlug: ADMIN_ROLE_SLUG, branchId: null },
          { roleId: hrRole.id, roleSlug: 'hr', branchId: branchB!.id },
          { roleId: staffRole.id, roleSlug: 'staff', branchId: branchA!.id },
        ],
      },
    });

    const hrLegacyReactRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=auth.user.reactivated',
      headers: { cookie: hrA.cookie },
    });
    expect(hrLegacyReactRes.statusCode).toBe(200);
    const hrLegacyItems = hrLegacyReactRes.json().items as AuditLogEntry[];
    expect(hrLegacyItems).toHaveLength(1);
    expect(hrLegacyItems[0]!.metadata.removedRoles).toEqual([
      { roleId: staffRole.id, roleSlug: 'staff', branchId: branchA!.id },
    ]);
    expect(hrLegacyItems[0]!.metadata.removedRoleCount).toBe(1);
    const serializedHrLegacy = JSON.stringify(hrLegacyItems[0]!.metadata);
    expect(serializedHrLegacy).not.toContain(ADMIN_ROLE_SLUG);
    expect(serializedHrLegacy).not.toContain(adminRole.id);
    expect(serializedHrLegacy).not.toContain(branchB!.id);

    // Global Admin still sees all 3 removedRoles on that same legacy row
    const adminLegacyReactRes = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?action=auth.user.reactivated&branchId=${branchA!.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(adminLegacyReactRes.statusCode).toBe(200);
    const adminLegacyItems = adminLegacyReactRes.json().items as AuditLogEntry[];
    expect(adminLegacyItems).toHaveLength(1);
    expect(adminLegacyItems[0]!.metadata.removedRoleCount).toBe(3);
    expect(adminLegacyItems[0]!.metadata.removedRoles).toHaveLength(3);
  });
});
