import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { staff } from '../src/modules/hr/schema.js';
import { createAuditService } from '../src/platform/audit/index.js';
import { createPlatformUserService } from '../src/platform/auth/index.js';
import {
  auditLogs,
  branches,
  createDatabase,
  rolePermissions,
  roles,
  runMigrations,
  sessions,
  userRoles,
  users,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://eye_clinic:eye_clinic_dev@127.0.0.1:5433/eye_clinic_test';

const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('database schema, migrations, and audit immutability (PostgreSQL 18)', () => {
  let database: Database<PlatformSchema>;

  beforeAll(async () => {
    await runMigrations(TEST_DATABASE_URL);
    database = createDatabase(
      {
        DATABASE_URL: TEST_DATABASE_URL,
        DB_POOL_MAX: 5,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
  });

  beforeEach(async () => {
    // Reset the isolated test database cleanly between test cases.
    // Row-level UPDATE/DELETE on audit_logs remains strictly blocked by trigger.
    await database.db.execute(
      sql`TRUNCATE TABLE staff, sessions, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
    );
  });

  afterAll(async () => {
    await database.close();
  });

  it('generates native PostgreSQL 18 UUIDv7 primary keys', async () => {
    const [branch] = await database.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic' })
      .returning();

    expect(branch).toBeDefined();
    expect(branch!.id).toMatch(UUID_V7_REGEX);
  });

  it('enforces UNIQUE NULLS NOT DISTINCT and no-self-assignment on user_roles', async () => {
    const [adminUser] = await database.db
      .insert(users)
      .values({ email: 'admin@clinic.example' })
      .returning();
    const [targetUser] = await database.db
      .insert(users)
      .values({ email: 'doctor@clinic.example' })
      .returning();
    const [role] = await database.db
      .insert(roles)
      .values({ slug: 'doctor', name: 'Doctor' })
      .returning();

    // First all-branches assignment succeeds
    await database.db.insert(userRoles).values({
      userId: targetUser!.id,
      roleId: role!.id,
      branchId: null,
      assignedBy: adminUser!.id,
    });

    // Duplicate all-branches assignment (branch_id IS NULL) is rejected
    await expect(
      database.db.insert(userRoles).values({
        userId: targetUser!.id,
        roleId: role!.id,
        branchId: null,
        assignedBy: adminUser!.id,
      }),
    ).rejects.toThrow();

    // Self-assignment (assigned_by = user_id) is rejected by CHECK constraint
    await expect(
      database.db.insert(userRoles).values({
        userId: adminUser!.id,
        roleId: role!.id,
        branchId: null,
        assignedBy: adminUser!.id,
      }),
    ).rejects.toThrow();
  });

  it('enforces case-insensitive unique user emails and 1-to-0..1 staff-user link', async () => {
    const [branch] = await database.db
      .insert(branches)
      .values({ code: 'NORTH', name: 'North Branch' })
      .returning();

    const [user] = await database.db
      .insert(users)
      .values({ email: 'Jane.Doe@clinic.example' })
      .returning();

    // Case-insensitive duplicate user email rejected
    await expect(
      database.db.insert(users).values({ email: 'jane.doe@clinic.example' }),
    ).rejects.toThrow();

    // Staff without a login (default: userId = null) is allowed
    const [noLoginStaff] = await database.db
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

    // Staff linked to a user succeeds
    await database.db.insert(staff).values({
      branchId: branch!.id,
      userId: user!.id,
      employeeCode: 'EMP-002',
      firstName: 'Jane',
      lastName: 'Doe',
      jobTitle: 'Optometrist',
    });

    // Second staff linked to the same user is rejected by UNIQUE(user_id)
    await expect(
      database.db.insert(staff).values({
        branchId: branch!.id,
        userId: user!.id,
        employeeCode: 'EMP-003',
        firstName: 'Duplicate',
        lastName: 'Link',
        jobTitle: 'Nurse',
      }),
    ).rejects.toThrow();
  });

  it('enforces append-only audit_logs at the database layer and redacts sensitive metadata', async () => {
    const auditService = createAuditService(database.db);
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

    // UPDATE must be rejected by PostgreSQL trigger
    await expect(
      database.db
        .update(auditLogs)
        .set({ action: 'tampered' })
        .where(eq(auditLogs.id, entry.id)),
    ).rejects.toThrow();

    // DELETE must be rejected by PostgreSQL trigger
    await expect(
      database.db.delete(auditLogs).where(eq(auditLogs.id, entry.id)),
    ).rejects.toThrow();
  });

  it('disables a user, deletes all their sessions, and writes an audit entry via PlatformUserService', async () => {
    const auditService = createAuditService(database.db);
    const platformUserService = createPlatformUserService(database.db, auditService);

    const [actor] = await database.db
      .insert(users)
      .values({ email: 'hr@clinic.example' })
      .returning();
    const [target] = await database.db
      .insert(users)
      .values({ email: 'departing@clinic.example' })
      .returning();

    await database.db.insert(sessions).values([
      {
        userId: target!.id,
        tokenHash: 'hash-session-1',
        expiresAt: new Date(Date.now() + 3600_000),
      },
      {
        userId: target!.id,
        tokenHash: 'hash-session-2',
        expiresAt: new Date(Date.now() + 3600_000),
      },
    ]);

    const result = await platformUserService.disableUserAndDeleteSessions(
      target!.id,
      actor!.id,
      { reason: 'staff_deactivated' },
    );

    expect(result).toEqual({ disabled: true, deletedSessions: 2 });

    const [updatedUser] = await database.db
      .select()
      .from(users)
      .where(eq(users.id, target!.id));
    expect(updatedUser!.isActive).toBe(false);
    expect(updatedUser!.disabledAt).not.toBeNull();

    const remainingSessions = await database.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, target!.id));
    expect(remainingSessions).toHaveLength(0);

    const auditEntries = await database.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, target!.id));
    expect(auditEntries.some((row) => row.action === 'auth.user.disabled')).toBe(true);
  });
});
