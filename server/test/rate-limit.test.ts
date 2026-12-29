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

  it('atomically reserves under concurrency, releases only that attempt, and prevents IP-blocked requests from charging accounts', async () => {
    const limiter = createRateLimiter(appDb.db);
    const now = new Date('2026-12-28T22:00:00.000Z');

    // Repeated read-only assertNotLimited checks never consume capacity
    for (let i = 0; i < 10; i += 1) {
      await expect(
        limiter.assertNotLimited(
          strictPolicy,
          { ip: '203.0.113.50', accountKey: 'staff@clinic.example' },
          now,
        ),
      ).resolves.toBeUndefined();
    }

    // 1. Reserve 1 failed attempt (not released) + 1 successful attempt (released twice -> idempotent)
    await limiter.reserve(
      strictPolicy,
      { ip: '203.0.113.50', accountKey: 'staff@clinic.example' },
      now,
    );
    const successRes = await limiter.reserve(
      strictPolicy,
      { ip: '203.0.113.50', accountKey: 'staff@clinic.example' },
      now,
    );
    expect(successRes.ipHits).toBe(2);
    expect(successRes.accountHits).toBe(2);

    await successRes.release();
    // Double release MUST be idempotent and never decrement below the remaining 1 failure
    await successRes.release();

    const afterRelease = await appDb.db.select().from(rateLimitBuckets);
    const ipBucket = afterRelease.find((b) => b.bucketKey === 'login_test:ip:203.0.113.50');
    const accBucket = afterRelease.find(
      (b) => b.bucketKey === `login_test:account:${hashToken('staff@clinic.example')}`,
    );
    expect(ipBucket?.hitCount).toBe(1);
    expect(accBucket?.hitCount).toBe(1);

    // 2. Two more failed attempts exhaust ipMaxHits (3) on 203.0.113.50
    await limiter.reserve(strictPolicy, { ip: '203.0.113.50', accountKey: 'u2@clinic.example' }, now);
    await limiter.reserve(strictPolicy, { ip: '203.0.113.50', accountKey: 'u3@clinic.example' }, now);

    // IP is now blocked on assertNotLimited and reserve, and MUST NOT touch innocent@clinic.example
    await expect(
      limiter.assertNotLimited(
        strictPolicy,
        { ip: '203.0.113.50', accountKey: 'innocent@clinic.example' },
        now,
      ),
    ).rejects.toMatchObject({ statusCode: 429 });
    await expect(
      limiter.reserve(
        strictPolicy,
        { ip: '203.0.113.50', accountKey: 'innocent@clinic.example' },
        now,
      ),
    ).rejects.toMatchObject({ statusCode: 429 });

    const innocentKey = `login_test:account:${hashToken('innocent@clinic.example')}`;
    const bucketsAfterIpBlock = await appDb.db.select().from(rateLimitBuckets);
    expect(bucketsAfterIpBlock.some((b) => b.bucketKey === innocentKey)).toBe(false);

    // 3. Account-blocked reserve releases the IP slot it temporarily acquired
    const sharedBranchIp = '198.51.100.88';
    await limiter.reserve(strictPolicy, { ip: '198.51.100.1', accountKey: 'locked@clinic.example' }, now);
    await limiter.reserve(strictPolicy, { ip: '198.51.100.2', accountKey: 'locked@clinic.example' }, now);

    // Account is now at accountMaxHits (2); attempting from sharedBranchIp fails AND releases sharedBranchIp
    await expect(
      limiter.reserve(strictPolicy, { ip: sharedBranchIp, accountKey: 'locked@clinic.example' }, now),
    ).rejects.toMatchObject({ statusCode: 429 });

    const sharedIpBucket = (await appDb.db.select().from(rateLimitBuckets)).find(
      (b) => b.bucketKey === `login_test:ip:${sharedBranchIp}`,
    );
    expect(sharedIpBucket?.hitCount ?? 0).toBe(0);

    // 4. Releasing an attempt from an older window never decrements a rolled-over window
    const oldReservation = await limiter.reserve(
      strictPolicy,
      { ip: '198.51.100.99', accountKey: 'rollover@clinic.example' },
      now,
    );
    const nextWindow = new Date(now.getTime() + strictPolicy.windowMs + 1000);
    await limiter.reserve(
      strictPolicy,
      { ip: '198.51.100.99', accountKey: 'rollover@clinic.example' },
      nextWindow,
    );
    await oldReservation.release();

    const rolloverBucket = (await appDb.db.select().from(rateLimitBuckets)).find(
      (b) => b.bucketKey === `login_test:account:${hashToken('rollover@clinic.example')}`,
    );
    expect(rolloverBucket?.hitCount).toBe(1);

    // 5. 50 parallel reserves targeting one account never exceed accountMaxHits (2)
    const parallelResults = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) =>
        limiter.reserve(
          strictPolicy,
          { ip: `192.0.2.${(idx % 200) + 1}`, accountKey: 'parallel@clinic.example' },
          now,
        ),
      ),
    );
    const granted = parallelResults.filter((r) => r.status === 'fulfilled');
    const rejected = parallelResults.filter((r) => r.status === 'rejected');
    expect(granted).toHaveLength(strictPolicy.accountMaxHits);
    expect(rejected).toHaveLength(50 - strictPolicy.accountMaxHits);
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
