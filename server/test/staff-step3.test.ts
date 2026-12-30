import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff } from '../src/modules/hr/schema.js';
import { CSRF_HEADER_NAME, hashPassword } from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';
import {
  assertTestDatabaseUrl,
  auditLogs,
  branches,
  createDatabase,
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
    CSRF_SECRET: 'phase3-step3-staff-csrf-secret-value-at-least-32-chars',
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
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Phase 3 Step 3: HR staff records CRUD, branch isolation, transfers, and FOR SHARE locking', () => {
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

  it('creates and edits staff records with normalization, unique/inactive guards, CSRF/NUL protection, and audit entries', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);

    // 1. Create staff record without login (default userId = null)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'emp-001',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'Ada.Lovelace@Clinic.Example',
        phone: '+1 (555) 010-1001',
        jobTitle: 'Senior Optometrist',
        department: 'Clinical Optometry',
        hireDate: '2026-01-15',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created).toMatchObject({
      branchId: branchA!.id,
      branchCode: 'MAIN',
      branchName: 'Main Clinic',
      userId: null,
      employeeCode: 'EMP-001',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada.lovelace@clinic.example',
      phone: '+1 (555) 010-1001',
      jobTitle: 'Senior Optometrist',
      department: 'Clinical Optometry',
      hireDate: '2026-01-15',
      isActive: true,
      deactivatedAt: null,
      loginStatus: { state: 'none', userId: null, loginEmail: null },
    });

    // Verify creation audit record
    const [createdAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'hr.staff.created'), eq(auditLogs.targetId, created.id)))
      .limit(1);
    expect(createdAudit).toBeDefined();
    expect(createdAudit?.actorUserId).toBe(hrA.userId);
    expect(createdAudit?.branchId).toBe(branchA!.id);
    expect((createdAudit?.metadata as { after?: { employeeCode?: string } }).after?.employeeCode).toBe(
      'EMP-001',
    );

    // 2. Duplicate employeeCode & duplicate email -> 409 CONFLICT
    const dupCode = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-001',
        firstName: 'Grace',
        lastName: 'Hopper',
        jobTitle: 'Technician',
      },
    });
    expect(dupCode.statusCode).toBe(409);
    expect(dupCode.json().error.code).toBe('CONFLICT');

    const dupEmail = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-002',
        firstName: 'Grace',
        lastName: 'Hopper',
        email: 'ADA.LOVELACE@clinic.example',
        jobTitle: 'Technician',
      },
    });
    expect(dupEmail.statusCode).toBe(409);
    expect(dupEmail.json().error.message).toMatch(/email/i);

    // 3. Invalid calendar date, empty PATCH, NUL character, and missing CSRF
    const invalidDate = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-003',
        firstName: 'Alan',
        lastName: 'Turing',
        jobTitle: 'Analyst',
        hireDate: '2026-02-30',
      },
    });
    expect(invalidDate.statusCode).toBe(400);

    const emptyPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: hrA.writeHeaders,
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);

    const nulChar = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: hrA.writeHeaders,
      payload: {
        branchId: branchA!.id,
        employeeCode: 'EMP-004',
        firstName: 'Bad\u0000Name',
        lastName: 'User',
        jobTitle: 'Clerk',
      },
    });
    expect(nulChar.statusCode).toBe(400);

    const noCsrf = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: { origin: TEST_ORIGIN, cookie: hrA.cookie },
      payload: { jobTitle: 'Lead Optometrist' },
    });
    expect(noCsrf.statusCode).toBe(403);

    // 4. Edit staff record and clear optional fields to null
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: hrA.writeHeaders,
      payload: {
        jobTitle: 'Lead Optometrist',
        department: '   ',
        email: '',
        phone: null,
        hireDate: '',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json()).toMatchObject({
      id: created.id,
      jobTitle: 'Lead Optometrist',
      department: null,
      email: null,
      phone: null,
      hireDate: null,
    });

    const [updatedAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'hr.staff.updated'), eq(auditLogs.targetId, created.id)))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(updatedAudit).toBeDefined();
    expect(updatedAudit?.metadata).toMatchObject({
      transferred: false,
      before: { jobTitle: 'Senior Optometrist', department: 'Clinical Optometry' },
      after: { jobTitle: 'Lead Optometrist', department: null },
    });

    // 5. Refuses editing a deactivated staff member (409)
    await appDb.db
      .update(staff)
      .set({ isActive: false, deactivatedAt: new Date() })
      .where(eq(staff.id, created.id));

    const editInactive = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${created.id}`,
      headers: hrA.writeHeaders,
      payload: { jobTitle: 'Should Fail' },
    });
    expect(editInactive.statusCode).toBe(409);
    expect(editInactive.json().error.message).toMatch(/deactivated/i);
  });

  it('enforces branch isolation, Branch Manager read-only, Staff/anonymous refusals, search/pagination, and batched loginStatus', async () => {
    const app = await setupApp();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();
    const [branchB] = await appDb.db
      .insert(branches)
      .values({ code: 'NORTH', name: 'North Clinic', isActive: true })
      .returning();

    // Seed users in 3 login states: invited (no password), active (has password), disabled
    const [invitedUser] = await appDb.db
      .insert(users)
      .values({ email: 'invited@clinic.example', passwordHash: null, isActive: true })
      .returning();
    const [activeUser] = await appDb.db
      .insert(users)
      .values({ email: 'active@clinic.example', passwordHash, isActive: true })
      .returning();
    const [disabledUser] = await appDb.db
      .insert(users)
      .values({
        email: 'disabled@clinic.example',
        passwordHash,
        isActive: false,
        disabledAt: new Date(),
      })
      .returning();

    // Seed 4 Branch A staff covering all 4 login statuses + 1 Branch B staff
    const [staffNone] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'A-01',
        firstName: 'Ada',
        lastName: 'Adams',
        jobTitle: 'Receptionist',
        isActive: true,
      })
      .returning();
    await appDb.db.insert(staff).values([
      {
        branchId: branchA!.id,
        userId: invitedUser!.id,
        employeeCode: 'A-02',
        firstName: 'Ben',
        lastName: 'Brooks',
        email: 'invited@clinic.example',
        jobTitle: 'Optician',
        isActive: true,
      },
      {
        branchId: branchA!.id,
        userId: activeUser!.id,
        employeeCode: 'A-03',
        firstName: 'Cara',
        lastName: 'Chen',
        email: 'active@clinic.example',
        jobTitle: 'Optometrist',
        department: 'Retina',
        isActive: true,
      },
      {
        branchId: branchA!.id,
        userId: disabledUser!.id,
        employeeCode: 'A-04',
        firstName: 'Dan',
        lastName: 'Diaz',
        jobTitle: 'Assistant',
        isActive: false,
        deactivatedAt: new Date(),
      },
    ]);
    const [staffBranchB] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchB!.id,
        employeeCode: 'B-01',
        firstName: 'Eva',
        lastName: 'Evans',
        jobTitle: 'Branch Optometrist',
        isActive: true,
      })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: 'admin', branchId: null },
    ]);
    const hrA = await createAndSignIn(app, 'hr-a@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const bmA = await createAndSignIn(app, 'bm-a@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const staffActor = await createAndSignIn(app, 'staff@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);

    // 1. Anonymous -> 401
    expect((await app.inject({ method: 'GET', url: '/api/v1/staff' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/staff/${staffNone!.id}` })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: { origin: TEST_ORIGIN },
          payload: {
            branchId: branchA!.id,
            employeeCode: 'ANON-1',
            firstName: 'Anon',
            lastName: 'User',
            jobTitle: 'Clerk',
          },
        })
      ).statusCode,
    ).toBe(401);

    // 2. Staff role (0 permissions) -> 403 on all staff endpoints
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/staff',
          headers: { cookie: staffActor.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${staffNone!.id}`,
          headers: { cookie: staffActor.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: staffActor.writeHeaders,
          payload: {
            branchId: branchA!.id,
            employeeCode: 'STF-1',
            firstName: 'No',
            lastName: 'Access',
            jobTitle: 'Clerk',
          },
        })
      ).statusCode,
    ).toBe(403);

    // 3. Branch Manager at Branch A: read-only at Branch A, refused on Branch B & refused on writes
    const bmList = await app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      headers: { cookie: bmA.cookie },
    });
    expect(bmList.statusCode).toBe(200);
    expect(bmList.json().pagination.total).toBe(4);
    expect(
      bmList.json().items.map((item: { employeeCode: string; loginStatus: { state: string } }) => [
        item.employeeCode,
        item.loginStatus.state,
      ]),
    ).toEqual([
      ['A-01', 'none'],
      ['A-02', 'invited'],
      ['A-03', 'active'],
      ['A-04', 'disabled'],
    ]);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${staffNone!.id}`,
          headers: { cookie: bmA.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff?branchId=${branchB!.id}`,
          headers: { cookie: bmA.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${staffBranchB!.id}`,
          headers: { cookie: bmA.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: bmA.writeHeaders,
          payload: {
            branchId: branchA!.id,
            employeeCode: 'BM-NEW',
            firstName: 'Should',
            lastName: 'Fail',
            jobTitle: 'Clerk',
          },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffNone!.id}`,
          headers: bmA.writeHeaders,
          payload: { jobTitle: 'Should Fail' },
        })
      ).statusCode,
    ).toBe(403);

    // 4. HR at Branch A cannot list, read, create, or edit Branch B staff
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff?branchId=${branchB!.id}`,
          headers: { cookie: hrA.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${staffBranchB!.id}`,
          headers: { cookie: hrA.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: hrA.writeHeaders,
          payload: {
            branchId: branchB!.id,
            employeeCode: 'B-UNAUTH',
            firstName: 'Cross',
            lastName: 'Branch',
            jobTitle: 'Clerk',
          },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffBranchB!.id}`,
          headers: hrA.writeHeaders,
          payload: { jobTitle: 'Unauthorized Edit' },
        })
      ).statusCode,
    ).toBe(403);

    // 5. Global Admin search (full name + wildcard escape), active filter, branch filter, pagination
    const fullNameSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/staff?search=Cara%20Chen',
      headers: { cookie: admin.cookie },
    });
    expect(fullNameSearch.statusCode).toBe(200);
    expect(fullNameSearch.json().items.map((item: { employeeCode: string }) => item.employeeCode)).toEqual(
      ['A-03'],
    );

    const wildcardSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/staff?search=%25',
      headers: { cookie: admin.cookie },
    });
    expect(wildcardSearch.statusCode).toBe(200);
    expect(wildcardSearch.json().items).toHaveLength(0);

    const inactiveOnly = await app.inject({
      method: 'GET',
      url: '/api/v1/staff?isActive=false',
      headers: { cookie: admin.cookie },
    });
    expect(inactiveOnly.statusCode).toBe(200);
    expect(inactiveOnly.json().items.map((item: { employeeCode: string }) => item.employeeCode)).toEqual(
      ['A-04'],
    );

    const page1 = await app.inject({
      method: 'GET',
      url: '/api/v1/staff?page=1&pageSize=2',
      headers: { cookie: admin.cookie },
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json().pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 5,
      totalPages: 3,
    });
  });

  it('requires hr.staff.write at both branches to transfer staff and refuses inactive target branches (409)', async () => {
    const app = await setupApp();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();
    const [branchB] = await appDb.db
      .insert(branches)
      .values({ code: 'NORTH', name: 'North Clinic', isActive: true })
      .returning();
    const [inactiveBranch] = await appDb.db
      .insert(branches)
      .values({ code: 'CLOSED', name: 'Closed Annex', isActive: false })
      .returning();

    const [staffA] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'TR-01',
        firstName: 'Nadia',
        lastName: 'Patel',
        jobTitle: 'Optometrist',
        isActive: true,
      })
      .returning();

    const hrAOnly = await createAndSignIn(app, 'hr-a-only@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const hrBOnly = await createAndSignIn(app, 'hr-b-only@clinic.example', [
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);
    const hrABmB = await createAndSignIn(app, 'hr-a-bm-b@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
      { roleSlug: 'branch_manager', branchId: branchB!.id },
    ]);
    const hrBoth = await createAndSignIn(app, 'hr-both@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);
    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: 'admin', branchId: null },
    ]);

    // 1. HR at source only -> 403
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA!.id}`,
          headers: hrAOnly.writeHeaders,
          payload: { branchId: branchB!.id },
        })
      ).statusCode,
    ).toBe(403);

    // 2. HR at destination only -> 403
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA!.id}`,
          headers: hrBOnly.writeHeaders,
          payload: { branchId: branchB!.id },
        })
      ).statusCode,
    ).toBe(403);

    // 3. HR write at source + read-only Branch Manager at destination -> 403
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA!.id}`,
          headers: hrABmB.writeHeaders,
          payload: { branchId: branchB!.id },
        })
      ).statusCode,
    ).toBe(403);

    // 4. HR with write at BOTH branches -> 200 transfer & audited
    const transferred = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA!.id}`,
      headers: hrBoth.writeHeaders,
      payload: { branchId: branchB!.id },
    });
    expect(transferred.statusCode).toBe(200);
    expect(transferred.json()).toMatchObject({
      id: staffA!.id,
      branchId: branchB!.id,
      branchCode: 'NORTH',
      branchName: 'North Clinic',
    });

    const [transferAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'hr.staff.updated'), eq(auditLogs.targetId, staffA!.id)))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(transferAudit?.metadata).toMatchObject({
      transferred: true,
      fromBranchId: branchA!.id,
      toBranchId: branchB!.id,
    });

    // 5. Creating staff at an inactive branch -> 409 CONFLICT
    const createInactive = await app.inject({
      method: 'POST',
      url: '/api/v1/staff',
      headers: admin.writeHeaders,
      payload: {
        branchId: inactiveBranch!.id,
        employeeCode: 'INACT-1',
        firstName: 'Should',
        lastName: 'Fail',
        jobTitle: 'Clerk',
      },
    });
    expect(createInactive.statusCode).toBe(409);
    expect(createInactive.json().error.message).toMatch(/inactive/i);

    // 6. Transferring staff into an inactive branch -> 409 CONFLICT
    const moveInactive = await app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${staffA!.id}`,
      headers: admin.writeHeaders,
      payload: { branchId: inactiveBranch!.id },
    });
    expect(moveInactive.statusCode).toBe(409);
    expect(moveInactive.json().error.message).toMatch(/inactive/i);
  });

  it('acquires FOR SHARE on branch inside the same transaction so creating or moving staff cannot race with branch deactivation', async () => {
    const app = await setupApp();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();
    const [branchC] = await appDb.db
      .insert(branches)
      .values({ code: 'SOUTH', name: 'South Clinic', isActive: true })
      .returning();

    const [staffA] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'RACE-01',
        firstName: 'Sam',
        lastName: 'Rivera',
        jobTitle: 'Optician',
        isActive: true,
      })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', [
      { roleSlug: 'admin', branchId: null },
    ]);

    // Part A: Hold FOR UPDATE on Branch C (exactly as updateBranch does), launch POST /api/v1/staff,
    // verify POST blocks on FOR SHARE until we deactivate & commit Branch C, then returns 409.
    const lockClientA = await appDb.pool.connect();
    try {
      await lockClientA.query('BEGIN');
      await lockClientA.query('SELECT id FROM branches WHERE id = $1 FOR UPDATE', [branchC!.id]);

      let createSettledEarly = false;
      const createPromise = app
        .inject({
          method: 'POST',
          url: '/api/v1/staff',
          headers: admin.writeHeaders,
          payload: {
            branchId: branchC!.id,
            employeeCode: 'RACE-NEW',
            firstName: 'Blocked',
            lastName: 'Create',
            jobTitle: 'Technician',
          },
        })
        .then((res) => {
          createSettledEarly = true;
          return res;
        });

      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(createSettledEarly).toBe(false);

      await lockClientA.query('UPDATE branches SET is_active = false WHERE id = $1', [branchC!.id]);
      await lockClientA.query('COMMIT');

      const createRes = await createPromise;
      expect(createRes.statusCode).toBe(409);
      expect(createRes.json().error.message).toMatch(/inactive/i);
    } finally {
      await lockClientA.query('ROLLBACK').catch(() => {});
      lockClientA.release();
    }

    // Re-activate Branch C for Part B (branch transfer vs deactivation lock)
    await appDb.db
      .update(branches)
      .set({ isActive: true })
      .where(eq(branches.id, branchC!.id));

    const lockClientB = await appDb.pool.connect();
    try {
      await lockClientB.query('BEGIN');
      await lockClientB.query('SELECT id FROM branches WHERE id = $1 FOR UPDATE', [branchC!.id]);

      let transferSettledEarly = false;
      const transferPromise = app
        .inject({
          method: 'PATCH',
          url: `/api/v1/staff/${staffA!.id}`,
          headers: admin.writeHeaders,
          payload: { branchId: branchC!.id },
        })
        .then((res) => {
          transferSettledEarly = true;
          return res;
        });

      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(transferSettledEarly).toBe(false);

      await lockClientB.query('UPDATE branches SET is_active = false WHERE id = $1', [branchC!.id]);
      await lockClientB.query('COMMIT');

      const transferRes = await transferPromise;
      expect(transferRes.statusCode).toBe(409);
      expect(transferRes.json().error.message).toMatch(/inactive/i);

      const [stillAtA] = await appDb.db.select().from(staff).where(eq(staff.id, staffA!.id));
      expect(stillAtA?.branchId).toBe(branchA!.id);
    } finally {
      await lockClientB.query('ROLLBACK').catch(() => {});
      lockClientB.release();
    }

    // Part C: Simultaneous HTTP race between branch deactivation and staff creation —
    // exactly one succeeds and the other gets 409; never an active staff member in an inactive branch.
    await appDb.db
      .update(branches)
      .set({ isActive: true })
      .where(eq(branches.id, branchC!.id));

    const [deactivateRes, concurrentCreateRes] = await Promise.all([
      app.inject({
        method: 'PATCH',
        url: `/api/v1/branches/${branchC!.id}`,
        headers: admin.writeHeaders,
        payload: { isActive: false },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/staff',
        headers: admin.writeHeaders,
        payload: {
          branchId: branchC!.id,
          employeeCode: 'RACE-CONCURRENT',
          firstName: 'Concurrent',
          lastName: 'Hire',
          jobTitle: 'Nurse',
        },
      }),
    ]);

    const outcomes = [deactivateRes.statusCode, concurrentCreateRes.statusCode].sort();
    expect(outcomes.length).toBe(2);
    expect(outcomes).toContain(409);
    expect(outcomes[0] === 200 || outcomes[0] === 201).toBe(true);

    const [finalBranch] = await appDb.db
      .select()
      .from(branches)
      .where(eq(branches.id, branchC!.id));
    const activeStaffInC = await appDb.db
      .select()
      .from(staff)
      .where(and(eq(staff.branchId, branchC!.id), eq(staff.isActive, true)));

    if (!finalBranch?.isActive) {
      expect(activeStaffInC).toHaveLength(0);
    } else {
      expect(activeStaffInC).toHaveLength(1);
    }
  });
});
