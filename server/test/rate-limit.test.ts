import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRateLimiter, hashToken, type RateLimitPolicy } from '../src/platform/auth/index.js';
import {
  assertTestDatabaseUrl,
  createDatabase,
  rateLimitBuckets,
  runMigrations,
  type Database,
  type PlatformSchema,
} from '../src/platform/db/index.js';
import * as platformSchema from '../src/platform/db/schema/index.js';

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

const strictPolicy: RateLimitPolicy = {
  name: 'login_test',
  windowMs: 60_000,
  ipMaxHits: 3,
  accountMaxHits: 2,
};

describe('PostgreSQL stateless rate limiter (by IP and by account)', () => {
  let appDb: Database<PlatformSchema>;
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
        DB_POOL_MAX: 2,
        DB_POOL_IDLE_TIMEOUT_MS: 10000,
        DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
        DB_STATEMENT_TIMEOUT_MS: 10000,
      },
      platformSchema,
    );
  });

  beforeEach(async () => {
    await ownerDb.db.execute(sql`TRUNCATE TABLE rate_limit_buckets`);
  });

  afterAll(async () => {
    await appDb.close();
    await ownerDb.close();
  });

  it('blocks an account targeted across rotating IPs and never stores plaintext emails', async () => {
    const limiter = createRateLimiter(appDb.db);
    const now = new Date('2026-12-28T22:00:00.000Z');

    await limiter.consume(strictPolicy, { ip: '198.51.100.1', accountKey: 'Victim@Clinic.Example' }, now);
    await limiter.consume(strictPolicy, { ip: '198.51.100.2', accountKey: 'victim@clinic.example' }, now);

    // 3rd attempt from yet another IP still trips accountMaxHits (2)
    await expect(
      limiter.consume(strictPolicy, { ip: '198.51.100.3', accountKey: 'victim@clinic.example' }, now),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
    });

    // Verify raw email is NOT stored in bucket_key
    const buckets = await appDb.db.select().from(rateLimitBuckets);
    expect(buckets.some((b) => b.bucketKey.toLowerCase().includes('victim@clinic.example'))).toBe(
      false,
    );
  });

  it('blocks an IP spraying different accounts independently and does NOT charge the account when blocked by IP', async () => {
    const limiter = createRateLimiter(appDb.db);
    const now = new Date('2026-12-28T22:00:00.000Z');

    await limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'a@clinic.example' }, now);
    await limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'b@clinic.example' }, now);
    await limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'c@clinic.example' }, now);

    // 4th and 5th attempts from same IP are blocked by ipMaxHits (3)
    await expect(
      limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'victim@clinic.example' }, now),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
    });
    await expect(
      limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'victim@clinic.example' }, now),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
    });

    // Victim's account bucket MUST NOT have been created/incremented by IP-blocked requests
    const victimKey = `login_test:account:${hashToken('victim@clinic.example')}`;
    const buckets = await appDb.db.select().from(rateLimitBuckets);
    expect(buckets.some((b) => b.bucketKey === victimKey)).toBe(false);

    // Victim can still proceed normally from another IP
    const allowedFromOtherIp = await limiter.consume(
      strictPolicy,
      { ip: '198.51.100.77', accountKey: 'victim@clinic.example' },
      now,
    );
    expect(allowedFromOtherIp.accountHits).toBe(1);
  });

  it('does not consume limits on assertNotLimited and blocks IP-over-limit failures from charging account bucket', async () => {
    const limiter = createRateLimiter(appDb.db);
    const now = new Date('2026-12-28T22:00:00.000Z');

    // Repeated checks with no failures never trip the limit
    for (let i = 0; i < 10; i += 1) {
      await expect(
        limiter.assertNotLimited(
          strictPolicy,
          { ip: '203.0.113.50', accountKey: 'staff@clinic.example' },
          now,
        ),
      ).resolves.toBeUndefined();
    }

    // 3 failures from 203.0.113.50 exhaust ipMaxHits (3)
    await limiter.recordFailure(strictPolicy, { ip: '203.0.113.50', accountKey: 'u1@clinic.example' }, now);
    await limiter.recordFailure(strictPolicy, { ip: '203.0.113.50', accountKey: 'u2@clinic.example' }, now);
    await limiter.recordFailure(strictPolicy, { ip: '203.0.113.50', accountKey: 'u3@clinic.example' }, now);

    // Now IP is blocked on assertNotLimited
    await expect(
      limiter.assertNotLimited(
        strictPolicy,
        { ip: '203.0.113.50', accountKey: 'innocent@clinic.example' },
        now,
      ),
    ).rejects.toMatchObject({ statusCode: 429 });

    // Even if recordFailure is called while IP is already over limit, account bucket is NOT charged
    const blockedFailure = await limiter.recordFailure(
      strictPolicy,
      { ip: '203.0.113.50', accountKey: 'innocent@clinic.example' },
      now,
    );
    expect(blockedFailure.accountHits).toBeNull();

    const innocentKey = `login_test:account:${hashToken('innocent@clinic.example')}`;
    const buckets = await appDb.db.select().from(rateLimitBuckets);
    expect(buckets.some((b) => b.bucketKey === innocentKey)).toBe(false);
  });

  it('resets counters automatically after window expires and prunes expired buckets', async () => {
    const limiter = createRateLimiter(appDb.db);
    const t0 = new Date('2026-12-28T22:00:00.000Z');
    const tAfterWindow = new Date(t0.getTime() + 61_000);

    await limiter.consume(strictPolicy, { ip: '203.0.113.20', accountKey: 'user@clinic.example' }, t0);
    await limiter.consume(strictPolicy, { ip: '203.0.113.20', accountKey: 'user@clinic.example' }, t0);
    await expect(
      limiter.consume(strictPolicy, { ip: '203.0.113.20', accountKey: 'user@clinic.example' }, t0),
    ).rejects.toMatchObject({ statusCode: 429 });

    const afterReset = await limiter.consume(
      strictPolicy,
      { ip: '203.0.113.20', accountKey: 'user@clinic.example' },
      tAfterWindow,
    );
    expect(afterReset.ipHits).toBe(1);
    expect(afterReset.accountHits).toBe(1);

    const cleaned = await limiter.cleanupExpired(new Date(tAfterWindow.getTime() + 120_000));
    expect(cleaned).toBe(2);
  });
});
