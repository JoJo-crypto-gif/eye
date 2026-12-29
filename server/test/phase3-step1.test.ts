import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_PERMISSIONS,
  PERMISSION_CATALOG,
  STARTING_ROLE_DEFINITIONS,
  STARTING_ROLE_SLUGS,
} from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createAuditService } from '../src/platform/audit/index.js';
import { bootstrapFirstAdmin, hashPassword } from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';
import {
  assertTestDatabaseUrl,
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
    CSRF_SECRET: 'phase3-step1-csrf-secret-value-at-least-32-chars-long',
    MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Expected Set-Cookie header');
  return raw.split(';', 1)[0]!;
}

async function applySeedMigration0006(ownerDb: Database<PlatformSchema>): Promise<void> {
  const rawSql = await fs.readFile(MIGRATION_0006_PATH, 'utf8');
  const statements = rawSql
    .split('--> statement-breakpoint')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const stmt of statements) {
    await ownerDb.pool.query(stmt);
  }
}

describe('Phase 3 Step 1: seeded starting roles migration and permissions catalogue API', () => {
  let appDb: Database<PlatformSchema>;
  let ownerDb: Database<PlatformSchema>;
  let appToClose: FastifyInstance | undefined;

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

  it('seeds all starting roles and permissions idempotently on both a fresh DB and an existing pre-bootstrapped DB', async () => {
    // 1. Fresh DB seed
    await applySeedMigration0006(ownerDb);

    const seededRoles = await appDb.db.select().from(roles);
    expect(seededRoles.map((r) => r.slug).sort()).toEqual(
      [
        STARTING_ROLE_SLUGS.ADMIN,
        STARTING_ROLE_SLUGS.BRANCH_MANAGER,
        STARTING_ROLE_SLUGS.HR,
        STARTING_ROLE_SLUGS.STAFF,
      ].sort(),
    );

    for (const expected of STARTING_ROLE_DEFINITIONS) {
      const dbRole = seededRoles.find((r) => r.slug === expected.slug);
      expect(dbRole).toBeDefined();
      expect(dbRole!.isSystem).toBe(expected.isSystem);
      expect(dbRole!.requireMfa).toBe(expected.requireMfa);

      const perms = await appDb.db
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(eq(rolePermissions.roleId, dbRole!.id));
      expect(perms.map((p) => p.permission).sort()).toEqual([...expected.permissions].sort());
    }

    // Re-running migration 0006 on the already-seeded DB succeeds without duplicates or errors
    await applySeedMigration0006(ownerDb);
    expect(await appDb.db.select().from(roles)).toHaveLength(4);

    // 2. Existing DB scenario: cli:create-admin ran BEFORE migration 0006, admin.require_mfa was enabled,
    //    and a custom role already existed.
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );

    const auditService = createAuditService(appDb.db);
    await bootstrapFirstAdmin(appDb.db, auditService, {
      email: 'existing-admin@clinic.example',
      password: STRONG_PASSWORD,
    });

    await appDb.db
      .update(roles)
      .set({ requireMfa: true })
      .where(eq(roles.slug, STARTING_ROLE_SLUGS.ADMIN));

    await appDb.db
      .insert(roles)
      .values({ slug: 'optometrist', name: 'Optometrist', isSystem: false, requireMfa: false });

    await applySeedMigration0006(ownerDb);

    const afterExisting = await appDb.db.select().from(roles);
    expect(afterExisting.map((r) => r.slug).sort()).toEqual([
      'admin',
      'branch_manager',
      'hr',
      'optometrist',
      'staff',
    ]);

    const existingAdmin = afterExisting.find((r) => r.slug === 'admin')!;
    // Existing require_mfa setting MUST be preserved (ON CONFLICT DO NOTHING)
    expect(existingAdmin.requireMfa).toBe(true);

    const existingAdminPerms = await appDb.db
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, existingAdmin.id));
    expect(existingAdminPerms.map((p) => p.permission).sort()).toEqual([...ALL_PERMISSIONS].sort());
  });

  it('serves GET /api/v1/permissions only to roles with auth.roles.read and refuses anonymous and Staff users', async () => {
    await applySeedMigration0006(ownerDb);
    const app = await setupApp();

    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic' })
      .returning();
    const seededRoles = await appDb.db.select().from(roles);
    const roleBySlug = new Map(seededRoles.map((r) => [r.slug, r]));
    const passwordHash = await hashPassword(STRONG_PASSWORD);

    const createUserWithRole = async (email: string, roleSlug: string, branchId: string | null) => {
      const [user] = await appDb.db
        .insert(users)
        .values({ email, passwordHash, isActive: true })
        .returning();
      await appDb.db.insert(userRoles).values({
        userId: user!.id,
        roleId: roleBySlug.get(roleSlug)!.id,
        branchId,
      });
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN },
        payload: { email, password: STRONG_PASSWORD },
      });
      expect(loginRes.statusCode).toBe(200);
      return extractCookiePair(loginRes.headers['set-cookie']);
    };

    // 1. Anonymous -> 401
    expect((await app.inject({ method: 'GET', url: '/api/v1/permissions' })).statusCode).toBe(401);

    // 2. Staff Member (0 permissions — wrong role) -> 403
    const staffCookie = await createUserWithRole('staff@clinic.example', 'staff', branchA!.id);
    const staffRes = await app.inject({
      method: 'GET',
      url: '/api/v1/permissions',
      headers: { cookie: staffCookie },
    });
    expect(staffRes.statusCode).toBe(403);
    expect(staffRes.json().error.code).toBe('FORBIDDEN');

    // 3. Branch Manager, HR Manager, and Admin all hold auth.roles.read -> 200
    for (const [email, slug, branchId] of [
      ['bm@clinic.example', 'branch_manager', branchA!.id],
      ['hr@clinic.example', 'hr', branchA!.id],
      ['admin@clinic.example', 'admin', null],
    ] as const) {
      const cookie = await createUserWithRole(email, slug, branchId);
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/permissions',
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().permissions).toEqual([...PERMISSION_CATALOG]);
    }
  });
});
