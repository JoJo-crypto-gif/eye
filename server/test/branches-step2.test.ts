import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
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
    CSRF_SECRET: 'phase3-step2-branches-csrf-secret-at-least-32-chars',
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

describe('Phase 3 Step 2: branches CRUD, branch-scoped access, deactivation guard, and role branch names', () => {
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
    roleSlug: string,
    branchId: string | null,
  ): Promise<SignedInActor> {
    const [roleRow] = await appDb.db
      .select()
      .from(roles)
      .where(eq(roles.slug, roleSlug))
      .limit(1);
    if (!roleRow) {
      throw new Error(`Role "${roleSlug}" not found`);
    }

    const [user] = await appDb.db
      .insert(users)
      .values({ email, passwordHash, isActive: true })
      .returning();

    await appDb.db.insert(userRoles).values({
      userId: user!.id,
      roleId: roleRow.id,
      branchId,
    });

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

  it('allows global Admin to create and edit branches with address/phone, enforces unique codes & CSRF, and writes audits', async () => {
    const app = await setupApp();
    const admin = await createAndSignIn(app, 'admin@clinic.example', 'admin', null);

    // 1. Create branch with lowercase code + address + phone -> uppercased, 201
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/branches',
      headers: admin.writeHeaders,
      payload: {
        code: 'main-01',
        name: 'Main Eye Clinic',
        address: '100 Vision Way, Suite 200',
        phone: '+1 (555) 010-2000',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.code).toBe('MAIN-01');
    expect(created.name).toBe('Main Eye Clinic');
    expect(created.address).toBe('100 Vision Way, Suite 200');
    expect(created.phone).toBe('+1 (555) 010-2000');
    expect(created.isActive).toBe(true);

    // Verify creation audit entry
    const [createdAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'platform.branch.created'), eq(auditLogs.targetId, created.id)),
      )
      .limit(1);
    expect(createdAudit).toBeDefined();
    expect(createdAudit?.actorUserId).toBe(admin.userId);
    expect(createdAudit?.branchId).toBe(created.id);
    expect((createdAudit?.metadata as { after?: { code?: string } }).after?.code).toBe('MAIN-01');

    // 2. Create second branch without optional address/phone
    const createSecond = await app.inject({
      method: 'POST',
      url: '/api/v1/branches',
      headers: admin.writeHeaders,
      payload: {
        code: 'north',
        name: 'North Clinic',
      },
    });
    expect(createSecond.statusCode).toBe(201);
    const second = createSecond.json();
    expect(second.code).toBe('NORTH');
    expect(second.address).toBeNull();
    expect(second.phone).toBeNull();

    // 3. Duplicate code (case-insensitive via normalization) -> 409
    const duplicateCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/branches',
      headers: admin.writeHeaders,
      payload: {
        code: 'MAIN-01',
        name: 'Duplicate Main',
      },
    });
    expect(duplicateCreate.statusCode).toBe(409);
    expect(duplicateCreate.json().error.code).toBe('CONFLICT');

    // 4. Missing CSRF token on POST -> 403
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/branches',
      headers: { origin: TEST_ORIGIN, cookie: admin.cookie },
      payload: { code: 'WEST', name: 'West Clinic' },
    });
    expect(noCsrf.statusCode).toBe(403);

    // 5. Validation errors: invalid code and empty PATCH payload -> 400
    const badCode = await app.inject({
      method: 'POST',
      url: '/api/v1/branches',
      headers: admin.writeHeaders,
      payload: { code: 'bad code!', name: 'Bad Code Clinic' },
    });
    expect(badCode.statusCode).toBe(400);

    const emptyPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${created.id}`,
      headers: admin.writeHeaders,
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);

    // 6. Edit branch: update name, clear optional address (empty string -> null) & phone (null)
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${created.id}`,
      headers: admin.writeHeaders,
      payload: {
        name: 'Main Optical Center',
        address: '   ',
        phone: null,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const updated = patchRes.json();
    expect(updated.name).toBe('Main Optical Center');
    expect(updated.address).toBeNull();
    expect(updated.phone).toBeNull();

    // Verify before/after audit metadata
    const [updatedAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'platform.branch.updated'), eq(auditLogs.targetId, created.id)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(updatedAudit).toBeDefined();
    expect(updatedAudit?.branchId).toBe(created.id);
    const meta = updatedAudit?.metadata as {
      before: { name: string; address: string | null; phone: string | null };
      after: { name: string; address: string | null; phone: string | null };
    };
    expect(meta.before.name).toBe('Main Eye Clinic');
    expect(meta.before.address).toBe('100 Vision Way, Suite 200');
    expect(meta.after.name).toBe('Main Optical Center');
    expect(meta.after.address).toBeNull();
    expect(meta.after.phone).toBeNull();

    // 7. Duplicate code on edit -> 409
    const duplicatePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${created.id}`,
      headers: admin.writeHeaders,
      payload: { code: 'north' },
    });
    expect(duplicatePatch.statusCode).toBe(409);
  });

  it('refuses deactivating a branch that has active staff (409) and succeeds once staff are inactive', async () => {
    const app = await setupApp();
    const admin = await createAndSignIn(app, 'admin@clinic.example', 'admin', null);

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const [activeStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'EMP-001',
        firstName: 'Ada',
        lastName: 'Lovelace',
        jobTitle: 'Optometrist',
        isActive: true,
      })
      .returning();

    // Attempt deactivation while active staff exist -> 409 CONFLICT
    const refused = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${branchA!.id}`,
      headers: admin.writeHeaders,
      payload: { isActive: false },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('CONFLICT');
    expect(refused.json().error.message).toMatch(/active staff/i);

    const [stillActive] = await appDb.db
      .select()
      .from(branches)
      .where(eq(branches.id, branchA!.id));
    expect(stillActive?.isActive).toBe(true);

    // Deactivate the staff member
    await appDb.db
      .update(staff)
      .set({ isActive: false, deactivatedAt: new Date() })
      .where(eq(staff.id, activeStaff!.id));

    // Deactivation now succeeds -> 200
    const deactivated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${branchA!.id}`,
      headers: admin.writeHeaders,
      payload: { isActive: false },
    });
    expect(deactivated.statusCode).toBe(200);
    expect(deactivated.json().isActive).toBe(false);

    // Admin can reactivate the branch -> 200
    const reactivated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/branches/${branchA!.id}`,
      headers: admin.writeHeaders,
      payload: { isActive: true },
    });
    expect(reactivated.statusCode).toBe(200);
    expect(reactivated.json().isActive).toBe(true);
  });

  it('refuses anonymous, Staff, HR, Branch Manager, and non-Admin roles with platform.branches.manage from creating or editing branches', async () => {
    const app = await setupApp();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    // Create a custom non-Admin role that explicitly holds platform.branches.manage
    const [customOpsRole] = await appDb.db
      .insert(roles)
      .values({
        slug: 'branch_ops',
        name: 'Branch Operations',
        isSystem: false,
        requireMfa: false,
      })
      .returning();
    await appDb.db.insert(rolePermissions).values([
      { roleId: customOpsRole!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_READ },
      { roleId: customOpsRole!.id, permission: PLATFORM_PERMISSIONS.BRANCHES_MANAGE },
    ]);

    // 1. Anonymous -> 401 on every endpoint
    expect((await app.inject({ method: 'GET', url: '/api/v1/branches' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/branches/${branchA!.id}` })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/branches',
          headers: { origin: TEST_ORIGIN },
          payload: { code: 'NEW', name: 'New Clinic' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/branches/${branchA!.id}`,
          headers: { origin: TEST_ORIGIN },
          payload: { name: 'Renamed' },
        })
      ).statusCode,
    ).toBe(401);

    // 2. Staff (0 permissions) -> 403 on read and write
    const staffActor = await createAndSignIn(app, 'staff@clinic.example', 'staff', branchA!.id);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/branches',
          headers: { cookie: staffActor.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/branches/${branchA!.id}`,
          headers: { cookie: staffActor.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // 3. HR, Branch Manager, branch-scoped branch_ops, AND all-branches branch_ops -> ALL refused 403 on POST/PATCH
    const nonAdminActors = [
      await createAndSignIn(app, 'hr@clinic.example', 'hr', branchA!.id),
      await createAndSignIn(app, 'bm@clinic.example', 'branch_manager', branchA!.id),
      await createAndSignIn(app, 'ops-branch@clinic.example', 'branch_ops', branchA!.id),
      await createAndSignIn(app, 'ops-global@clinic.example', 'branch_ops', null),
    ];

    for (const actor of nonAdminActors) {
      const postRes = await app.inject({
        method: 'POST',
        url: '/api/v1/branches',
        headers: actor.writeHeaders,
        payload: { code: 'UNAUTH', name: 'Unauthorized Branch' },
      });
      expect(postRes.statusCode).toBe(403);
      expect(postRes.json().error.code).toBe('FORBIDDEN');

      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/branches/${branchA!.id}`,
        headers: actor.writeHeaders,
        payload: { name: 'Unauthorized Rename' },
      });
      expect(patchRes.statusCode).toBe(403);
      expect(patchRes.json().error.code).toBe('FORBIDDEN');
    }
  });

  it('scopes branch reads to authorized branches, supports search/filter/pagination, and includes branchName in /auth/me', async () => {
    const app = await setupApp();

    const [mainBranch] = await appDb.db
      .insert(branches)
      .values({
        code: 'MAIN',
        name: 'Main Clinic',
        address: '100 Center Ave',
        phone: '+1 555-0100',
        isActive: true,
      })
      .returning();
    const [northBranch] = await appDb.db
      .insert(branches)
      .values({
        code: 'NORTH',
        name: 'North Clinic',
        address: '450 Oak Street',
        phone: '+1 555-0200',
        isActive: true,
      })
      .returning();
    const [westBranch] = await appDb.db
      .insert(branches)
      .values({
        code: 'WEST',
        name: 'West Annex',
        address: '900 West Rd',
        isActive: false,
      })
      .returning();

    const admin = await createAndSignIn(app, 'admin@clinic.example', 'admin', null);
    const hrMain = await createAndSignIn(app, 'hr-main@clinic.example', 'hr', mainBranch!.id);

    // 1. Branch-scoped HR sees ONLY Main Clinic in list and gets 403 on North Clinic detail
    const hrList = await app.inject({
      method: 'GET',
      url: '/api/v1/branches',
      headers: { cookie: hrMain.cookie },
    });
    expect(hrList.statusCode).toBe(200);
    expect(hrList.json().items.map((b: { id: string }) => b.id)).toEqual([mainBranch!.id]);
    expect(hrList.json().pagination.total).toBe(1);

    const hrDetailAllowed = await app.inject({
      method: 'GET',
      url: `/api/v1/branches/${mainBranch!.id}`,
      headers: { cookie: hrMain.cookie },
    });
    expect(hrDetailAllowed.statusCode).toBe(200);
    expect(hrDetailAllowed.json().name).toBe('Main Clinic');

    const hrDetailRefused = await app.inject({
      method: 'GET',
      url: `/api/v1/branches/${northBranch!.id}`,
      headers: { cookie: hrMain.cookie },
    });
    expect(hrDetailRefused.statusCode).toBe(403);

    // 2. Global Admin sees paginated, filtered, and searched results across all branches
    const page1 = await app.inject({
      method: 'GET',
      url: '/api/v1/branches?page=1&pageSize=2',
      headers: { cookie: admin.cookie },
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json().items.map((b: { name: string }) => b.name)).toEqual([
      'Main Clinic',
      'North Clinic',
    ]);
    expect(page1.json().pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 3,
      totalPages: 2,
    });

    const page2 = await app.inject({
      method: 'GET',
      url: '/api/v1/branches?page=2&pageSize=2',
      headers: { cookie: admin.cookie },
    });
    expect(page2.statusCode).toBe(200);
    expect(page2.json().items.map((b: { id: string }) => b.id)).toEqual([westBranch!.id]);

    const activeOnly = await app.inject({
      method: 'GET',
      url: '/api/v1/branches?isActive=true',
      headers: { cookie: admin.cookie },
    });
    expect(activeOnly.statusCode).toBe(200);
    expect(activeOnly.json().pagination.total).toBe(2);

    const inactiveOnly = await app.inject({
      method: 'GET',
      url: '/api/v1/branches?isActive=false',
      headers: { cookie: admin.cookie },
    });
    expect(inactiveOnly.statusCode).toBe(200);
    expect(inactiveOnly.json().items.map((b: { code: string }) => b.code)).toEqual(['WEST']);

    const searchByAddress = await app.inject({
      method: 'GET',
      url: '/api/v1/branches?search=Oak',
      headers: { cookie: admin.cookie },
    });
    expect(searchByAddress.statusCode).toBe(200);
    expect(searchByAddress.json().items.map((b: { code: string }) => b.code)).toEqual(['NORTH']);

    // Wildcard characters in search must be escaped, not match every row
    const wildcardSearch = await app.inject({
      method: 'GET',
      url: '/api/v1/branches?search=%25',
      headers: { cookie: admin.cookie },
    });
    expect(wildcardSearch.statusCode).toBe(200);
    expect(wildcardSearch.json().items).toHaveLength(0);

    // 3. /api/v1/auth/me includes branchName for branch-scoped roles and null for all-branches roles
    const hrMeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: hrMain.cookie },
    });
    expect(hrMeRes.statusCode).toBe(200);
    expect(hrMeRes.json().assignments).toEqual([
      expect.objectContaining({
        roleSlug: 'hr',
        branchId: mainBranch!.id,
        branchName: 'Main Clinic',
      }),
    ]);

    const adminMeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: admin.cookie },
    });
    expect(adminMeRes.statusCode).toBe(200);
    expect(adminMeRes.json().assignments).toEqual([
      expect.objectContaining({
        roleSlug: 'admin',
        branchId: null,
        branchName: null,
      }),
    ]);
  });
});
