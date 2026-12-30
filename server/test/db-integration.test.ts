import { ADMIN_ROLE_SLUG } from '@eye-clinic/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { staff } from '../src/modules/hr/schema.js';
import { createAuditService } from '../src/platform/audit/index.js';
import { createPlatformUserService } from '../src/platform/auth/index.js';
import {
  assertTestDatabaseUrl,
  auditLogs,
  authTokens,
  branches,
  createDatabase,
  rateLimitBuckets,
  roles,
  runMigrations,
  sessions,
  userPasskeys,
  userRecoveryCodes,
  userRoles,
  userTotp,
  users,
  webauthnChallenges,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';

// Both test URLs must explicitly end with `_test` before touching PostgreSQL.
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

const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('database schema, non-owner role privileges, and admin protections (PostgreSQL 18)', () => {
  // App runtime connection uses the non-owner role (`eye_clinic_app`)
  let appDb: Database<PlatformSchema>;
  // Owner connection is used ONLY for migrations and isolated test resets
  let ownerDb: Database<PlatformSchema>;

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
    // Only the owner role resets the isolated `_test` database between test cases.
    await ownerDb.db.execute(
      sql`TRUNCATE TABLE staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );
  });

  afterAll(async () => {
    await appDb.close();
    await ownerDb.close();
  });

  it('runs application queries as non-owner role eye_clinic_app with native UUIDv7 primary keys', async () => {
    const roleCheck = await appDb.pool.query<{ current_user: string; tableowner: string }>(
      `SELECT current_user, (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'audit_logs') AS tableowner`,
    );
    expect(roleCheck.rows[0]!.current_user).toBe('eye_clinic_app');
    expect(roleCheck.rows[0]!.tableowner).toBe('eye_clinic');
    expect(roleCheck.rows[0]!.current_user).not.toBe(roleCheck.rows[0]!.tableowner);

    const [branch] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic' })
      .returning();

    expect(branch).toBeDefined();
    expect(branch!.id).toMatch(UUID_V7_REGEX);
  });

  it('fails closed on sessions.mfa_status (no default) and enforces Phase 2 auth table constraints and non-owner grants', async () => {
    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'mfa-test@clinic.example' })
      .returning();

    // 1. Inserting a session without mfa_status must fail at PostgreSQL level (no default!)
    await expect(
      appDb.pool.query(
        `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + interval '1 hour')`,
        [user!.id, 'no-mfa-status-token'],
      ),
    ).rejects.toThrow();

    // 2. Invalid mfa_status value is rejected by CHECK constraint
    await expect(
      appDb.pool.query(
        `INSERT INTO sessions (user_id, token_hash, mfa_status, expires_at) VALUES ($1, $2, 'bypassed', NOW() + interval '1 hour')`,
        [user!.id, 'bad-mfa-status-token'],
      ),
    ).rejects.toThrow();

    // 3. auth_tokens CHECK requires pending_email iff purpose = 'email_change'
    await expect(
      appDb.db.insert(authTokens).values({
        userId: user!.id,
        purpose: 'email_change',
        tokenHash: 'missing-pending-email',
        pendingEmail: null,
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    ).rejects.toThrow();

    await expect(
      appDb.db.insert(authTokens).values({
        userId: user!.id,
        purpose: 'password_reset',
        tokenHash: 'unexpected-pending-email',
        pendingEmail: 'new@clinic.example',
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    ).rejects.toThrow();

    // 4. Non-owner eye_clinic_app can operate on all 6 new Phase 2 tables
    const [emailToken] = await appDb.db
      .insert(authTokens)
      .values({
        userId: user!.id,
        purpose: 'email_change',
        tokenHash: 'valid-email-change-hash',
        pendingEmail: 'new-address@clinic.example',
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    expect(emailToken!.id).toMatch(UUID_V7_REGEX);

    await appDb.db.insert(userTotp).values({
      userId: user!.id,
      secretEncrypted: 'v1:iv:tag:cipher',
      lastUsedStep: 59900000,
    });

    const [passkey] = await appDb.db
      .insert(userPasskeys)
      .values({
        userId: user!.id,
        credentialId: 'cred-1',
        publicKey: 'pk-base64url',
        counter: 1,
        transports: ['internal'],
        deviceType: 'multiDevice',
        backedUp: true,
        label: 'Work Laptop',
      })
      .returning();
    expect(passkey!.id).toMatch(UUID_V7_REGEX);

    const [recovery] = await appDb.db
      .insert(userRecoveryCodes)
      .values({
        userId: user!.id,
        codeHash: 'recovery-hash-1',
      })
      .returning();
    expect(recovery!.id).toMatch(UUID_V7_REGEX);

    const [challenge] = await appDb.db
      .insert(webauthnChallenges)
      .values({
        userId: user!.id,
        challenge: 'challenge-random-1',
        purpose: 'register',
        expiresAt: new Date(Date.now() + 300_000),
      })
      .returning();
    expect(challenge!.id).toMatch(UUID_V7_REGEX);

    await appDb.db.insert(rateLimitBuckets).values({
      bucketKey: 'login:ip:127.0.0.1',
      hitCount: 1,
      resetAt: new Date(Date.now() + 60_000),
    });
  });

  it('enforces UNIQUE NULLS NOT DISTINCT and no-self-assignment on user_roles', async () => {
    const [adminUser] = await appDb.db
      .insert(users)
      .values({ email: 'admin@clinic.example' })
      .returning();
    const [targetUser] = await appDb.db
      .insert(users)
      .values({ email: 'doctor@clinic.example' })
      .returning();
    const [role] = await appDb.db
      .insert(roles)
      .values({ slug: 'doctor', name: 'Doctor' })
      .returning();

    await appDb.db.insert(userRoles).values({
      userId: targetUser!.id,
      roleId: role!.id,
      branchId: null,
      assignedBy: adminUser!.id,
    });

    await expect(
      appDb.db.insert(userRoles).values({
        userId: targetUser!.id,
        roleId: role!.id,
        branchId: null,
        assignedBy: adminUser!.id,
      }),
    ).rejects.toThrow();

    await expect(
      appDb.db.insert(userRoles).values({
        userId: adminUser!.id,
        roleId: role!.id,
        branchId: null,
        assignedBy: adminUser!.id,
      }),
    ).rejects.toThrow();
  });

  it('enforces case-insensitive unique user emails and 1-to-0..1 staff-user link', async () => {
    const [branch] = await appDb.db
      .insert(branches)
      .values({ code: 'NORTH', name: 'North Branch' })
      .returning();

    const [user] = await appDb.db
      .insert(users)
      .values({ email: 'Jane.Doe@clinic.example' })
      .returning();

    await expect(
      appDb.db.insert(users).values({ email: 'jane.doe@clinic.example' }),
    ).rejects.toThrow();

    const [noLoginStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branch!.id,
        employeeCode: 'EMP-001',
        firstName: 'Sam',
        lastName: 'Support',
        jobTitle: 'Technician',
      })
      .returning();
    expect(noLoginStaff!.userId).toBeNull();

    await appDb.db.insert(staff).values({
      branchId: branch!.id,
      userId: user!.id,
      employeeCode: 'EMP-002',
      firstName: 'Jane',
      lastName: 'Doe',
      jobTitle: 'Optometrist',
    });

    await expect(
      appDb.db.insert(staff).values({
        branchId: branch!.id,
        userId: user!.id,
        employeeCode: 'EMP-003',
        firstName: 'Duplicate',
        lastName: 'Link',
        jobTitle: 'Nurse',
      }),
    ).rejects.toThrow();
  });

  it('prevents the non-owner app role from UPDATE, DELETE, TRUNCATE, or DDL on audit_logs', async () => {
    const auditService = createAuditService(appDb.db);
    const entry = await auditService.record({
      action: 'auth.login.failed',
      outcome: 'failure',
      metadata: {
        email: 'user@clinic.example',
        password: 'do-not-store-me',
        nested: { token: 'raw-token' },
      },
    });

    expect(entry.id).toMatch(UUID_V7_REGEX);
    expect(entry.metadata).toEqual({
      email: 'user@clinic.example',
      password: '[REDACTED]',
      nested: { token: '[REDACTED]' },
    });

    await expect(
      appDb.db.update(auditLogs).set({ action: 'tampered' }).where(eq(auditLogs.id, entry.id)),
    ).rejects.toThrow();

    await expect(appDb.db.delete(auditLogs).where(eq(auditLogs.id, entry.id))).rejects.toThrow();

    await expect(appDb.db.execute(sql`TRUNCATE TABLE audit_logs`)).rejects.toThrow();

    await expect(
      appDb.db.execute(sql`DROP TRIGGER audit_logs_append_only_trg ON audit_logs`),
    ).rejects.toThrow();

    await expect(
      ownerDb.db
        .update(auditLogs)
        .set({ action: 'owner-tamper' })
        .where(eq(auditLogs.id, entry.id)),
    ).rejects.toThrow();
    await expect(ownerDb.db.delete(auditLogs).where(eq(auditLogs.id, entry.id))).rejects.toThrow();
  });

  it('disables a regular user, deletes all their sessions, and writes an audit entry', async () => {
    const auditService = createAuditService(appDb.db);
    const platformUserService = createPlatformUserService(appDb.db, auditService);

    const [actor] = await appDb.db
      .insert(users)
      .values({ email: 'hr@clinic.example' })
      .returning();
    const [target] = await appDb.db
      .insert(users)
      .values({ email: 'departing@clinic.example' })
      .returning();

    await appDb.db.insert(sessions).values([
      {
        userId: target!.id,
        tokenHash: 'hash-session-1',
        mfaStatus: 'verified',
        expiresAt: new Date(Date.now() + 3600_000),
      },
      {
        userId: target!.id,
        tokenHash: 'hash-session-2',
        mfaStatus: 'verified',
        expiresAt: new Date(Date.now() + 3600_000),
      },
    ]);

    const result = await platformUserService.disableUserAndDeleteSessions(target!.id, actor!.id, {
      reason: 'staff_deactivated',
    });

    expect(result).toEqual({ disabled: true, deletedSessions: 2 });

    const [updatedUser] = await appDb.db.select().from(users).where(eq(users.id, target!.id));
    expect(updatedUser!.isActive).toBe(false);
    expect(updatedUser!.disabledAt).not.toBeNull();

    const remainingSessions = await appDb.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, target!.id));
    expect(remainingSessions).toHaveLength(0);

    const auditEntries = await appDb.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, target!.id));
    expect(auditEntries.some((row) => row.action === 'auth.user.disabled')).toBe(true);
  });

  it('enforces that only an Admin can disable an Admin and never the last active Admin', async () => {
    const auditService = createAuditService(appDb.db);
    const platformUserService = createPlatformUserService(appDb.db, auditService);

    const [adminRole] = await appDb.db
      .insert(roles)
      .values({ slug: ADMIN_ROLE_SLUG, name: 'Administrator', isSystem: true })
      .returning();

    const [hrUser] = await appDb.db
      .insert(users)
      .values({ email: 'hr-only@clinic.example' })
      .returning();
    const [admin1] = await appDb.db
      .insert(users)
      .values({ email: 'admin1@clinic.example', passwordHash: 'test-hash-admin1' })
      .returning();
    const [admin2] = await appDb.db
      .insert(users)
      .values({ email: 'admin2@clinic.example', passwordHash: 'test-hash-admin2' })
      .returning();

    await appDb.db.insert(userRoles).values([
      { userId: admin1!.id, roleId: adminRole!.id, branchId: null, assignedBy: null },
      { userId: admin2!.id, roleId: adminRole!.id, branchId: null, assignedBy: admin1!.id },
    ]);

    await appDb.db.insert(sessions).values({
      userId: admin2!.id,
      tokenHash: 'admin2-session',
      mfaStatus: 'verified',
      expiresAt: new Date(Date.now() + 3600_000),
    });

    await expect(
      platformUserService.disableUserAndDeleteSessions(admin2!.id, hrUser!.id),
    ).rejects.toThrow(/Only an Admin can disable an Admin/);

    await expect(
      platformUserService.disableUserAndDeleteSessions(admin2!.id, null),
    ).rejects.toThrow(/Only an Admin can disable an Admin/);

    const disableSecond = await platformUserService.disableUserAndDeleteSessions(
      admin2!.id,
      admin1!.id,
    );
    expect(disableSecond).toEqual({ disabled: true, deletedSessions: 1 });

    await expect(
      platformUserService.disableUserAndDeleteSessions(admin1!.id, admin2!.id),
    ).rejects.toThrow(/Only an Admin can disable an Admin/);

    await expect(
      platformUserService.disableUserAndDeleteSessions(admin1!.id, admin1!.id),
    ).rejects.toThrow(/last active Admin/i);

    const [stillActiveAdmin] = await appDb.db
      .select()
      .from(users)
      .where(eq(users.id, admin1!.id));
    expect(stillActiveAdmin!.isActive).toBe(true);
  });
});
