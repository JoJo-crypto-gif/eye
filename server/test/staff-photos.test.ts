import { ADMIN_ROLE_SLUG, STAFF_PHOTO_MAX_UPLOAD_BYTES } from '@eye-clinic/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { staff, staffPhotos } from '../src/modules/hr/schema.js';
import {
  createSession,
  CSRF_HEADER_NAME,
  generateCsrfToken,
  getSessionCookieName,
  hashPassword,
} from '../src/platform/auth/index.js';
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
const TEST_CSRF_SECRET = 'staff-photos-csrf-secret-value-at-least-32-chars-long';
const STRONG_PASSWORD = 'Clinic-Strong-Password-2026!';

function makeConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_DATABASE_URL,
    CORS_ORIGIN: TEST_ORIGIN,
    APP_ORIGIN: TEST_ORIGIN,
    COOKIE_SECURE: 'false',
    CSRF_SECRET: TEST_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Expected Set-Cookie header');
  return raw.split(';', 1)[0]!;
}

async function makeJpegWithExif(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 640, height: 480, channels: 3, background: { r, g, b } },
  })
    .withMetadata({ exif: { IFD0: { Make: 'ClinicPhoneCamera' } } })
    .jpeg({ quality: 85 })
    .toBuffer();
}

type SignedInActor = {
  userId: string;
  cookie: string;
  csrfToken: string;
  writeHeaders: Record<string, string>;
};

describe('Staff profile pictures: upload, sanitization, serving, deletion, RBAC, CSRF, and rate limits', () => {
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
      if (!roleRow) throw new Error(`Missing role ${assignment.roleSlug}`);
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
      sql`TRUNCATE TABLE staff_photos, staff, sessions, auth_tokens, user_totp, user_passkeys, user_recovery_codes, webauthn_challenges, rate_limit_buckets, user_roles, role_permissions, roles, audit_logs, users, branches RESTART IDENTITY CASCADE`,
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

  it('uploads, sanitizes, replaces, serves with security headers, audits, and deletes staff photos while enforcing branch/role/self RBAC and CSRF', async () => {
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
    const hrB = await createAndSignIn(app, 'hr-b@clinic.example', [
      { roleSlug: 'hr', branchId: branchB!.id },
    ]);
    const bmA = await createAndSignIn(app, 'bm-a@clinic.example', [
      { roleSlug: 'branch_manager', branchId: branchA!.id },
    ]);
    const staffSelf = await createAndSignIn(app, 'self-staff@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);
    const otherStaffUser = await createAndSignIn(app, 'other-staff@clinic.example', [
      { roleSlug: 'staff', branchId: branchA!.id },
    ]);

    const [targetStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        userId: staffSelf.userId,
        employeeCode: 'EMP-PHOTO-1',
        firstName: 'Nana',
        lastName: 'Owusu',
        email: 'self-staff@clinic.example',
        jobTitle: 'Optometrist',
        isActive: true,
      })
      .returning();

    const jpeg1 = await makeJpegWithExif(200, 75, 0);
    const jpeg2 = await makeJpegWithExif(15, 110, 80);

    // 1. Anonymous & MFA-pending -> 401
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/staff/${targetStaff!.id}/photo` })).statusCode,
    ).toBe(401);

    const pendingSession = await createSession(appDb.db, {
      userId: admin.userId,
      mfaStatus: 'pending_challenge',
      mfaVerifiedAt: null,
      ipAddress: '127.0.0.1',
      userAgent: 'mfa-pending-agent',
      maxAgeMs: 12 * 60 * 60 * 1000,
    });
    const pendingCookie = `${getSessionCookieName({ COOKIE_SECURE: false })}=${pendingSession.rawToken}`;
    const pendingCsrf = generateCsrfToken(pendingSession.session.id, TEST_CSRF_SECRET);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { cookie: pendingCookie },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: {
            origin: TEST_ORIGIN,
            cookie: pendingCookie,
            [CSRF_HEADER_NAME]: pendingCsrf,
            'content-type': 'image/jpeg',
          },
          payload: jpeg1,
        })
      ).statusCode,
    ).toBe(401);

    // 2. Wrong branch (hrB) and unrelated staff user get 403 BEFORE revealing whether a photo exists
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { cookie: hrB.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { cookie: otherStaffUser.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // Authorized reader gets 404 before any photo exists
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { cookie: hrA.cookie },
        })
      ).statusCode,
    ).toBe(404);

    // 3. Missing CSRF on PUT -> 403
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: {
            origin: TEST_ORIGIN,
            cookie: hrA.cookie,
            'content-type': 'image/jpeg',
          },
          payload: jpeg1,
        })
      ).statusCode,
    ).toBe(403);

    // 4. Unsupported Content-Type (SVG / JSON) -> 415; disguised SVG as image/png -> 400; oversized > 2 MB -> 413
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { ...hrA.writeHeaders, 'content-type': 'image/svg+xml' },
          payload: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        })
      ).statusCode,
    ).toBe(415);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { ...hrA.writeHeaders, 'content-type': 'image/png' },
          payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { ...hrA.writeHeaders, 'content-type': 'image/jpeg' },
          payload: Buffer.alloc(STAFF_PHOTO_MAX_UPLOAD_BYTES + 1024, 0xaa),
        })
      ).statusCode,
    ).toBe(413);

    // 5. Wrong roles (Branch Manager, wrong-branch HR, self Staff) refused on PUT -> 403
    for (const actor of [bmA, hrB, staffSelf]) {
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `/api/v1/staff/${targetStaff!.id}/photo`,
            headers: { ...actor.writeHeaders, 'content-type': 'image/jpeg' },
            payload: jpeg1,
          })
        ).statusCode,
      ).toBe(403);
    }

    // 6. Authorized HR A uploads photo -> 200 WebP metadata
    const uploadRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/staff/${targetStaff!.id}/photo`,
      headers: { ...hrA.writeHeaders, 'content-type': 'image/jpeg' },
      payload: jpeg1,
    });
    expect(uploadRes.statusCode).toBe(200);
    const meta1 = uploadRes.json();
    expect(meta1).toMatchObject({
      staffId: targetStaff!.id,
      contentType: 'image/webp',
    });
    expect(meta1.photoVersion).toMatch(/^[a-f0-9]{16}$/);

    // Directory list and detail expose photoVersion without binary bytes
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      headers: { cookie: hrA.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items[0].photoVersion).toBe(meta1.photoVersion);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/staff/${targetStaff!.id}`,
      headers: { cookie: bmA.cookie },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().photoVersion).toBe(meta1.photoVersion);

    // 7. Serve photo: Branch Manager A AND staffSelf (own photo!) get 200 WebP + security headers; EXIF stripped!
    for (const reader of [bmA, staffSelf]) {
      const getPhotoRes = await app.inject({
        method: 'GET',
        url: `/api/v1/staff/${targetStaff!.id}/photo`,
        headers: { cookie: reader.cookie },
      });
      expect(getPhotoRes.statusCode).toBe(200);
      expect(getPhotoRes.headers['content-type']).toBe('image/webp');
      expect(getPhotoRes.headers['x-content-type-options']).toBe('nosniff');
      expect(getPhotoRes.headers['content-disposition']).toBe('inline');
      expect(getPhotoRes.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(getPhotoRes.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(getPhotoRes.headers['cache-control']).toBe('no-store');
      expect(getPhotoRes.rawPayload.toString('latin1')).not.toContain('ClinicPhoneCamera');
      const servedMeta = await sharp(getPhotoRes.rawPayload).metadata();
      expect(servedMeta.format).toBe('webp');
      expect(servedMeta.exif).toBeUndefined();
    }

    // Wrong-branch HR and another Staff member STILL get 403
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { cookie: hrB.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { cookie: otherStaffUser.cookie },
        })
      ).statusCode,
    ).toBe(403);

    // 8. Replace photo -> new photoVersion, audit records replaced: true & previousSha256 (never bytes)
    const replaceRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/staff/${targetStaff!.id}/photo`,
      headers: { ...hrA.writeHeaders, 'content-type': 'image/jpeg' },
      payload: jpeg2,
    });
    expect(replaceRes.statusCode).toBe(200);
    expect(replaceRes.json().photoVersion).not.toBe(meta1.photoVersion);

    const [replaceAudit] = await appDb.db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, 'hr.staff.photo_updated'), eq(auditLogs.targetId, targetStaff!.id)),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(replaceAudit?.metadata).toMatchObject({
      contentType: 'image/webp',
      replaced: true,
    });
    expect((replaceAudit?.metadata as { previousSha256?: string }).previousSha256).toMatch(
      /^[a-f0-9]{64}$/,
    );

    // 9. Wrong roles refused on DELETE -> 403; authorized HR deletes -> 200 and subsequent GET -> 404
    for (const actor of [bmA, hrB, staffSelf]) {
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/v1/staff/${targetStaff!.id}/photo`,
            headers: actor.writeHeaders,
          })
        ).statusCode,
      ).toBe(403);
    }

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/staff/${targetStaff!.id}/photo`,
      headers: hrA.writeHeaders,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({
      staffId: targetStaff!.id,
      photoVersion: null,
      deleted: true,
    });

    expect(
      (await appDb.db.select().from(staffPhotos).where(eq(staffPhotos.staffId, targetStaff!.id)))
        .length,
    ).toBe(0);

    // 10. Deactivated staff refuses PUT & DELETE -> 409
    const deactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/${targetStaff!.id}/deactivate`,
      headers: hrA.writeHeaders,
      payload: {},
    });
    expect(deactRes.statusCode).toBe(200);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: { ...hrA.writeHeaders, 'content-type': 'image/jpeg' },
          payload: jpeg1,
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/staff/${targetStaff!.id}/photo`,
          headers: hrA.writeHeaders,
        })
      ).statusCode,
    ).toBe(409);
  });

  it('rate-limits repeated profile photo uploads per account', async () => {
    const app = await setupApp();
    const [branchA] = await appDb.db
      .insert(branches)
      .values({ code: 'MAIN', name: 'Main Clinic', isActive: true })
      .returning();

    const hrA = await createAndSignIn(app, 'hr-rl@clinic.example', [
      { roleSlug: 'hr', branchId: branchA!.id },
    ]);
    const [targetStaff] = await appDb.db
      .insert(staff)
      .values({
        branchId: branchA!.id,
        employeeCode: 'EMP-RL',
        firstName: 'Rate',
        lastName: 'Limited',
        jobTitle: 'Nurse',
        isActive: true,
      })
      .returning();

    const tinyPng = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 20, g: 23, b: 28 } },
    })
      .png()
      .toBuffer();

    for (let i = 0; i < 30; i += 1) {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/staff/${targetStaff!.id}/photo`,
        headers: { ...hrA.writeHeaders, 'content-type': 'image/png' },
        payload: tinyPng,
      });
      expect(res.statusCode).toBe(200);
    }

    const throttled = await app.inject({
      method: 'PUT',
      url: `/api/v1/staff/${targetStaff!.id}/photo`,
      headers: { ...hrA.writeHeaders, 'content-type': 'image/png' },
      payload: tinyPng,
    });
    expect(throttled.statusCode).toBe(429);
    expect(throttled.json().error.code).toBe('RATE_LIMITED');
  });
});
