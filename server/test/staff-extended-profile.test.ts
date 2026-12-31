import { ADMIN_ROLE_SLUG, HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import {
  STAFF_MANAGER_GRAPH_LOCK_KEY,
  STAFF_MANAGER_GRAPH_LOCK_NS,
} from '../src/modules/hr/staff-service.js';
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
import { seedStartingRolesFromMigrations } from './helpers/seed-roles.js';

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
const FIXED_NOW = new Date('2026-06-15T12:00:00.000Z');

function makeConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_DATABASE_URL,
    CORS_ORIGIN: TEST_ORIGIN,
    APP_ORIGIN: TEST_ORIGIN,
    COOKIE_SECURE: 'false',
    CSRF_SECRET: 'staff-extended-profile-csrf-secret-value-at-least-32-chars',
    MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Expected Set-Cookie header');
  return raw.split(';', 1)[0]!;
}

async function waitForPostgresLockWaiters(
  ownerDb: Database<PlatformSchema>,
  expectedWaiters: number,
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
    `Expected at least ${expectedWaiters} PostgreSQL lock waiter(s), but timed out`,
  );
}

type SignedInActor = {
  userId: string;
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Extended staff profile fields, hr.staff.sensitive.read permission, and reporting managers', () => {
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
      now: () => FIXED_NOW,
    });
    appToClose = app;
    return app;
  }

  async function createAndSignIn(
    app: FastifyInstance,
    email: string,
    assignments: Array<{ roleSlug: string; branchId: string | null }>,
  ): Promise<SignedInActor> {
    const allRoles = await appDb.db.select().from(roles);
    const roleBySlug = new Map(allRoles.map((row) => [row.slug, row]));

    const [user] = await appDb.db
      .insert(users)
      .values({ email, passwordHash, isActive: true })
      .returning();

    for (const assignment of assignments) {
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
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );
    await seedStartingRolesFromMigrations(ownerDb);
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

  it('enforces hr.staff.sensitive.read for viewing and editing sensitive fields, hides them in directory list/search, and masks them in audit logs', async () => {
    const app = await setupApp();
    const [branchA, branchB] = await appDb.db
      .insert(branches)
      .values([
        { code: 'MAIN', name: 'Main Clinic', isActive: true },
        { code: 'NORTH', name: 'North Clinic', isActive: true },
      ])
      .returning();

    // Custom operational HR Clerk role: has hr.staff.read + hr.staff.write, NO hr.staff.sensitive.read
    const [clerkRole] = await appDb.db
      .insert(roles)
      .values({
        slug: 'hr_clerk',
        name: 'HR Clerk',
        description: 'Operational staff writer without sensitive PII access',
        isSystem: false,
        requireMfa: false,
      })
      .returning();
    await appDb.db.insert(rolePermissions).values([
      { roleId: clerkRole!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_READ },
      { roleId: clerkRole!.id, permission: HR_PERMISSIONS.STAFF_READ },
      { roleId: clerkRole!.id, permission: HR_PERMISSIONS.STAFF_WRITE },
    ]);

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: ADMIN_ROLE_SLUG, branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const bmA = await createAndSignIn(app, 'bm-a@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const clerkA = await createAndSignIn(app, 'clerk-a@clinic.example', [
      { roleSlug: 'hr_clerk', branchId: branchA!.id },
    ]);

    // 1. HR Manager (seeded with hr.staff.sensitive.read) creates staff with full operational + sensitive details
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-SENS-1',
        firstName: 'Kwame',
        middleName: 'Kofi',
        lastName: 'Mensah',
        email: 'kwame@clinic.example',
        phone: '+233 20 555 0101',
        jobTitle: 'Ophthalmologist',
        department: 'Retina Clinic',
        employmentType: 'locum',
        hireDate: '2026-01-10',
        probationEndDate: '2026-04-10',
        emergencyContactName: 'Ama Mensah',
        emergencyContactRelationship: 'Spouse',
        emergencyContactPhone: '+233 20 555 0199',
        dateOfBirth: '1988-09-21',
        gender: 'male',
        residentialAddress: '14 Cantonments Rd, Accra',
        personalEmail: 'kwame.personal@example.org',
        nationalIdNumber: 'GHA-728391045-6',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created).toMatchObject({
      middleName: 'Kofi',
      employmentType: 'locum',
      probationEndDate: '2026-04-10',
      emergencyContactName: 'Ama Mensah',
      emergencyContactRelationship: 'Spouse',
      emergencyContactPhone: '+233 20 555 0199',
      canReadSensitive: true,
      dateOfBirth: '1988-09-21',
      gender: 'male',
      residentialAddress: '14 Cantonments Rd, Accra',
      personalEmail: 'kwame.personal@example.org',
      nationalIdNumber: 'GHA-728391045-6',
    });

    // 2. Branch Manager (no hr.staff.sensitive.read) sees operational & emergency contact, NOT sensitive fields
    const bmDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/staff/${created.id}`,
      headers: { cookie: bmA.cookie },
    });
    expect(bmDetailRes.statusCode).toBe(200);
    expect(bmDetailRes.json()).toMatchObject({
      firstName: 'Kwame',
      middleName: 'Kofi',
      employmentType: 'locum',
      emergencyContactName: 'Ama Mensah',
      emergencyContactPhone: '+233 20 555 0199',
      canReadSensitive: false,
      dateOfBirth: null,
      gender: null,
      residentialAddress: null,
      personalEmail: null,
      nationalIdNumber: null,
    });

    // 3. Clinic Admin decides to grant hr.staff.sensitive.read to Branch Manager via Roles API -> immediately visible
    const [bmRole] = await appDb.db
      .select()
      .from(roles)
      .where(eq(roles.slug, 'branch_manager'))
      .limit(1);
    const grantBmRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/roles/${bmRole!.id}`,
      headers: admin.writeHeaders,
      payload: {
        permissions: [
          PLATFORM_PERMISSIONS.BRANCHES_READ,
          HR_PERMISSIONS.STAFF_READ,
          HR_PERMISSIONS.STAFF_SENSITIVE_READ,
          PLATFORM_PERMISSIONS.AUTH_USERS_READ,
          PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
        ],
      },
    });
    expect(grantBmRes.statusCode).toBe(200);

    const bmAfterGrant = await app.inject({
      method: 'GET',
      url: `/api/v1/staff/${created.id}`,
      headers: { cookie: bmA.cookie },
    });
    expect(bmAfterGrant.statusCode).toBe(200);
    expect(bmAfterGrant.json()).toMatchObject({
      canReadSensitive: true,
      dateOfBirth: '1988-09-21',
      gender: 'male',
      residentialAddress: '14 Cantonments Rd, Accra',
      personalEmail: 'kwame.personal@example.org',
      nationalIdNumber: 'GHA-728391045-6',
    });

    // 4. Operational HR Clerk (hr.staff.write without hr.staff.sensitive.read):
    //    - Refused (403) when setting sensitive fields on create
    const clerkCreateSens = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: clerkA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-CLERK-DENY',
        firstName: 'Test',
        lastName: 'Clerk',
        jobTitle: 'Assistant',
        nationalIdNumber: 'GHA-000000000-1',
      },
    });
    expect(clerkCreateSens.statusCode).toBe(403);

    //    - Refused (403) when modifying or clearing (null) sensitive fields on PATCH
    const clerkPatchClear = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: clerkA.writeHeaders,
      payload: { nationalIdNumber: null },
    });
    expect(clerkPatchClear.statusCode).toBe(403);

    const clerkPatchDob = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: clerkA.writeHeaders,
      payload: { dateOfBirth: '1991-01-01' },
    });
    expect(clerkPatchDob.statusCode).toBe(403);

    //    - Allowed (200) to edit operational fields without touching sensitive fields; DB values remain intact!
    const clerkPatchOp = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: clerkA.writeHeaders,
      payload: { jobTitle: 'Lead Ophthalmologist', employmentType: 'full_time' },
    });
    expect(clerkPatchOp.statusCode).toBe(200);
    expect(clerkPatchOp.json()).toMatchObject({
      jobTitle: 'Lead Ophthalmologist',
      employmentType: 'full_time',
      canReadSensitive: false,
      nationalIdNumber: null,
    });

    const [dbRowAfterClerk] = await appDb.db
      .select()
      .from(staff)
      .where(eq(staff.id, created.id))
      .limit(1);
    expect(dbRowAfterClerk?.nationalIdNumber).toBe('GHA-728391045-6');
    expect(dbRowAfterClerk?.dateOfBirth).toBe('1988-09-21');
    expect(dbRowAfterClerk?.residentialAddress).toBe('14 Cantonments Rd, Accra');

    // 5. Bulk GET /api/v1/staff NEVER exposes sensitive fields (even to Admin) & ?search= cannot probe them
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      headers: { cookie: admin.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listItem = listRes.json().items[0] as Record<string, unknown>;
    expect(listItem.nationalIdNumber).toBeUndefined();
    expect(listItem.dateOfBirth).toBeUndefined();
    expect(listItem.gender).toBeUndefined();
    expect(listItem.residentialAddress).toBeUndefined();
    expect(listItem.personalEmail).toBeUndefined();
    expect(listItem.employmentType).toBe('full_time');
    expect(listItem.middleName).toBe('Kofi');

    for (const sensitiveProbe of ['728391045', 'kwame.personal@example.org', 'Cantonments']) {
      const probeRes = await app.inject({
        method: 'GET',
        url: `/api/v1/staff?search=${encodeURIComponent(sensitiveProbe)}`,
        headers: { cookie: admin.cookie },
      });
      expect(probeRes.statusCode).toBe(200);
      expect(probeRes.json().items).toHaveLength(0);
    }

    // Middle name IS searchable operationally
    const middleSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/staff?search=Kofi',
      headers: { cookie: admin.cookie },
    });
    expect(middleSearch.statusCode).toBe(200);
    expect(middleSearch.json().items).toHaveLength(1);

    // 6. Audit logs record only boolean presence (hasNationalId) and omit ALL characters of sensitive fields
    const sensitiveUpdateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: hrA.writeHeaders,
      payload: { nationalIdNumber: 'GHA-999999999-8', personalEmail: 'new.personal@example.org' },
    });
    expect(sensitiveUpdateRes.statusCode).toBe(200);

    const audits = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, created.id))
      .orderBy(desc(auditLogs.createdAt));
    expect(audits.length).toBeGreaterThanOrEqual(2);

    const serializedAudits = JSON.stringify(audits);
    expect(serializedAudits).not.toContain('GHA-728391045-6');
    expect(serializedAudits).not.toContain('45-6');
    expect(serializedAudits).not.toContain('GHA-999999999-8');
    expect(serializedAudits).not.toContain('99-8');
    expect(serializedAudits).not.toContain('nationalIdMasked');
    expect(serializedAudits).not.toContain('1988-09-21');
    expect(serializedAudits).not.toContain('14 Cantonments Rd, Accra');
    expect(serializedAudits).not.toContain('kwame.personal@example.org');
    expect(serializedAudits).not.toContain('new.personal@example.org');

    const latestAuditMeta = audits[0]!.metadata as {
      before?: { hasNationalId?: boolean; hasPersonalEmail?: boolean; nationalIdMasked?: unknown };
      after?: { hasNationalId?: boolean; hasPersonalEmail?: boolean; nationalIdMasked?: unknown };
      sensitiveFieldsChanged?: string[];
    };
    expect(latestAuditMeta.before?.hasNationalId).toBe(true);
    expect(latestAuditMeta.after?.hasNationalId).toBe(true);
    expect(latestAuditMeta.before?.nationalIdMasked).toBeUndefined();
    expect(latestAuditMeta.after?.nationalIdMasked).toBeUndefined();
    expect(latestAuditMeta.after?.hasPersonalEmail).toBe(true);
    expect(latestAuditMeta.sensitiveFieldsChanged?.sort()).toEqual([
      'nationalIdNumber',
      'personalEmail',
    ]);

    // 7. Source-branch transfer redaction still strips all snapshots (including emergency contact)
    const transferRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: admin.writeHeaders,
      payload: { branchId: branchB!.id },
    });
    expect(transferRes.statusCode).toBe(200);

    const hrAAuditRes = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?action=hr.staff.updated&branchId=${branchA!.id}`,
      headers: { cookie: hrA.cookie },
    });
    expect(hrAAuditRes.statusCode).toBe(200);
    const transferLog = (hrAAuditRes.json().items as Array<{ metadata: Record<string, unknown> }>).find(
      (item) => item.metadata.fromBranchId === branchA!.id && item.metadata.toBranchId === branchB!.id,
    );
    expect(transferLog).toBeDefined();
    expect(transferLog?.metadata).toEqual({
      staffName: 'Kwame Mensah',
      fromBranchId: branchA!.id,
      toBranchId: branchB!.id,
    });
  });

  it('enforces reporting manager branch scope, active status, self/cycle prevention, and date/emergency validation', async () => {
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

    // Seed branch B manager (unauthorized for hrA)
    const [branchBManager] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchB!.id,
        employeeCode: 'EMP-B-MGR',
        firstName: 'North',
        lastName: 'Director',
        jobTitle: 'Director',
        isActive: true,
      })
      .returning();

    // Create hierarchy A -> B -> C in Branch A
    const resA = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-A',
        firstName: 'Alice',
        lastName: 'Director',
        jobTitle: 'Medical Director',
      },
    });
    expect(resA.statusCode).toBe(201);
    const staffA = resA.json();

    const resB = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-B',
        firstName: 'Bob',
        lastName: 'Lead',
        jobTitle: 'Lead Optometrist',
        managerStaffId: staffA.id,
      },
    });
    expect(resB.statusCode).toBe(201);
    const staffB = resB.json();
    expect(staffB.manager).toMatchObject({
      id: staffA.id,
      employeeCode: 'EMP-A',
      firstName: 'Alice',
      lastName: 'Director',
      isActive: true,
    });

    const resC = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-C',
        firstName: 'Clara',
        lastName: 'Junior',
        jobTitle: 'Optometrist',
        managerStaffId: staffB.id,
      },
    });
    expect(resC.statusCode).toBe(201);
    const staffC = resC.json();

    // 1. Self-manager refused (400)
    const selfMgr = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA.id}`,
      headers: hrA.writeHeaders,
      payload: { managerStaffId: staffA.id },
    });
    expect(selfMgr.statusCode).toBe(400);

    // 2. Direct 2-node cycle (A -> B when B -> A) refused (400)
    const cycle2 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA.id}`,
      headers: hrA.writeHeaders,
      payload: { managerStaffId: staffB.id },
    });
    expect(cycle2.statusCode).toBe(400);
    expect(cycle2.json().error.message).toMatch(/circular/i);

    // 3. 3-node cycle (A -> C when C -> B -> A) refused (400)
    const cycle3 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA.id}`,
      headers: hrA.writeHeaders,
      payload: { managerStaffId: staffC.id },
    });
    expect(cycle3.statusCode).toBe(400);
    expect(cycle3.json().error.message).toMatch(/circular/i);

    // 4. Unauthorized branch manager refused (403 for hrA, allowed for Admin)
    const crossBranchMgr = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA.id}`,
      headers: hrA.writeHeaders,
      payload: { managerStaffId: branchBManager!.id },
    });
    expect(crossBranchMgr.statusCode).toBe(403);

    const adminCrossBranch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA.id}`,
      headers: admin.writeHeaders,
      payload: { managerStaffId: branchBManager!.id },
    });
    expect(adminCrossBranch.statusCode).toBe(200);
    expect(adminCrossBranch.json().manager).toMatchObject({
      id: branchBManager!.id,
      canView: true,
    });

    // Branch A HR viewing Staff A sees manager.canView = false (cross-branch manager)
    // while still able to edit unrelated fields (both omitting and echoing unchanged managerStaffId)
    const hrAViewCrossMgr = await app.inject({
      method: 'GET',
      url: `/api/v1/staff/${staffA.id}`,
      headers: { cookie: hrA.cookie },
    });
    expect(hrAViewCrossMgr.statusCode).toBe(200);
    expect(hrAViewCrossMgr.json().manager).toMatchObject({
      id: branchBManager!.id,
      canView: false,
    });

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA.id}`,
          headers: hrA.writeHeaders,
          payload: { phone: '+233 20 555 1111' },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA.id}`,
          headers: hrA.writeHeaders,
          payload: { jobTitle: 'Chief Medical Director', managerStaffId: branchBManager!.id },
        })
      ).statusCode,
    ).toBe(200);

    // Assigning a DIFFERENT unauthorized Branch B manager is still refused (403)
    const [branchBManager2] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchB!.id,
        employeeCode: 'EMP-B-MGR2',
        firstName: 'North',
        lastName: 'Deputy',
        jobTitle: 'Deputy Director',
        isActive: true,
      })
      .returning();
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA.id}`,
          headers: hrA.writeHeaders,
          payload: { managerStaffId: branchBManager2!.id },
        })
      ).statusCode,
    ).toBe(403);

    // 5. Deactivating manager B keeps C's reference (showing isActive: false, canView: true),
    //    allows editing unrelated fields on C (both omitting and echoing unchanged managerStaffId),
    //    and refuses assigning B as a NEW manager (409).
    const deactB = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${staffB.id}/deactivate`,
      headers: hrA.writeHeaders,
      payload: {},
    });
    expect(deactB.statusCode).toBe(200);

    const getCAfter = await app.inject({
      method: 'GET',
      url: `/api/v1/staff/${staffC.id}`,
      headers: { cookie: hrA.cookie },
    });
    expect(getCAfter.statusCode).toBe(200);
    expect(getCAfter.json().manager).toMatchObject({
      id: staffB.id,
      isActive: false,
      canView: true,
    });

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffC.id}`,
          headers: hrA.writeHeaders,
          payload: { phone: '+233 20 555 2222' },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffC.id}`,
          headers: hrA.writeHeaders,
          payload: { jobTitle: 'Senior Optometrist', managerStaffId: staffB.id },
        })
      ).statusCode,
    ).toBe(200);

    // Assigning a deactivated manager to another staff record is still refused (409)
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA.id}`,
          headers: hrA.writeHeaders,
          payload: { managerStaffId: staffB.id },
        })
      ).statusCode,
    ).toBe(409);

    const assignInactiveMgr = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-D',
        firstName: 'David',
        lastName: 'Nurse',
        jobTitle: 'Nurse',
        managerStaffId: staffB.id,
      },
    });
    expect(assignInactiveMgr.statusCode).toBe(409);

    // 6. Date of birth future / pre-1900 validation (FIXED_NOW is 2026-06-15)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: hrA.writeHeaders,
          payload: {
            branchId: branchA!.id,
            employeeCode: 'EMP-FUTURE',
            firstName: 'Future',
            lastName: 'Person',
            jobTitle: 'Intern',
            dateOfBirth: '2026-06-16',
          },
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: hrA.writeHeaders,
          payload: {
            branchId: branchA!.id,
            employeeCode: 'EMP-OLD',
            firstName: 'Old',
            lastName: 'Person',
            jobTitle: 'Intern',
            dateOfBirth: '1899-12-31',
          },
        })
      ).statusCode,
    ).toBe(400);

    // 7. Probation end date < hire date rejected on create AND partial PATCH
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: hrA.writeHeaders,
          payload: {
            branchId: branchA!.id,
            employeeCode: 'EMP-PROB',
            firstName: 'Prob',
            lastName: 'Check',
            jobTitle: 'Nurse',
            hireDate: '2026-05-01',
            probationEndDate: '2026-04-30',
          },
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffC.id}`,
          headers: hrA.writeHeaders,
          payload: { hireDate: '2026-05-01' },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffC.id}`,
          headers: hrA.writeHeaders,
          payload: { probationEndDate: '2026-04-15' },
        })
      ).statusCode,
    ).toBe(400);

    // 8. Emergency contact completeness on create & partial PATCH, plus clearing all 3 together
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffC.id}`,
          headers: hrA.writeHeaders,
          payload: { emergencyContactName: 'Only Name' },
        })
      ).statusCode,
    ).toBe(400);

    const setEmergency = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffC.id}`,
      headers: hrA.writeHeaders,
      payload: {
        emergencyContactName: 'Valid Contact',
        emergencyContactRelationship: 'Sister',
        emergencyContactPhone: '+233 20 555 0900',
      },
    });
    expect(setEmergency.statusCode).toBe(200);

    // Clearing only phone while name stays set -> 400
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffC.id}`,
          headers: hrA.writeHeaders,
          payload: { emergencyContactPhone: null },
        })
      ).statusCode,
    ).toBe(400);

    // Clearing all 3 together -> 200
    const clearEmergency = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffC.id}`,
      headers: hrA.writeHeaders,
      payload: {
        emergencyContactName: null,
        emergencyContactRelationship: null,
        emergencyContactPhone: null,
      },
    });
    expect(clearEmergency.statusCode).toBe(200);
    expect(clearEmergency.json()).toMatchObject({
      emergencyContactName: null,
      emergencyContactRelationship: null,
      emergencyContactPhone: null,
    });
  });

  it('prevents concurrent 4-node reporting manager cycles (B -> C and D -> A on A -> B, C -> D) via advisory lock serialization', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-cycle@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);

    // Seed two disjoint chains: A -> B (A reports to B) and C -> D (C reports to D)
    const [staffB, staffD] = await appDb.db
      .insert(staff)
      .values([
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-CYC-B',
          firstName: 'Node',
          lastName: 'B',
          jobTitle: 'Lead',
          isActive: true,
        },
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-CYC-D',
          firstName: 'Node',
          lastName: 'D',
          jobTitle: 'Lead',
          isActive: true,
        },
      ])
      .returning();

    const [staffA, staffC] = await appDb.db
      .insert(staff)
      .values([
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-CYC-A',
          firstName: 'Node',
          lastName: 'A',
          jobTitle: 'Clinician',
          managerStaffId: staffB!.id,
          isActive: true,
        },
        {
          branchId: branchA!.id,
          employeeCode: 'EMP-CYC-C',
          firstName: 'Node',
          lastName: 'C',
          jobTitle: 'Clinician',
          managerStaffId: staffD!.id,
          isActive: true,
        },
      ])
      .returning();

    // Hold the manager graph advisory lock on a separate connection so both disjoint
    // updates enter their transactions simultaneously and block at the exact same gate.
    const gateClient = await ownerDb.pool.connect();
    try {
      await gateClient.query('BEGIN');
      await gateClient.query('SELECT pg_advisory_xact_lock($1::int4, $2::int4)', [
        STAFF_MANAGER_GRAPH_LOCK_NS,
        STAFF_MANAGER_GRAPH_LOCK_KEY,
      ]);

      const pendingBtoC = app.inject({
        method: 'PATCH',
        url: `/api/v1/staff/${staffB!.id}`,
        headers: hrA.writeHeaders,
        payload: { managerStaffId: staffC!.id },
      });
      const pendingDtoA = app.inject({
        method: 'PATCH',
        url: `/api/v1/staff/${staffD!.id}`,
        headers: hrA.writeHeaders,
        payload: { managerStaffId: staffA!.id },
      });

      await waitForPostgresLockWaiters(ownerDb, 2);
      await gateClient.query('ROLLBACK');

      const [resBtoC, resDtoA] = await Promise.all([pendingBtoC, pendingDtoA]);
      const statuses = [resBtoC.statusCode, resDtoA.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 400]);

      const failedRes = resBtoC.statusCode === 400 ? resBtoC : resDtoA;
      expect(failedRes.json().error.message).toMatch(/circular/i);

      // Verify persisted graph has no 4-node cycle: strictly one edge was written
      const [rowB] = await appDb.db.select().from(staff).where(eq(staff.id, staffB!.id)).limit(1);
      const [rowD] = await appDb.db.select().from(staff).where(eq(staff.id, staffD!.id)).limit(1);
      const hasBtoC = rowB?.managerStaffId === staffC!.id;
      const hasDtoA = rowD?.managerStaffId === staffA!.id;
      expect(hasBtoC !== hasDtoA).toBe(true);
    } finally {
      await gateClient.query('ROLLBACK').catch(() => {});
      gateClient.release();
    }
  });
});
