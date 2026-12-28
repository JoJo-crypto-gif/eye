import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRateLimiter, type RateLimitPolicy } from '../src/platform/auth/index.js';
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

  it('blocks an IP spraying different accounts independently of per-account limits', async () => {
    const limiter = createRateLimiter(appDb.db);
    const now = new Date('2026-12-28T22:00:00.000Z');

    await limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'a@clinic.example' }, now);
    await limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'b@clinic.example' }, now);
    await limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'c@clinic.example' }, now);

    // 4th attempt from same IP trips ipMaxHits (3) even for a brand-new account
    await expect(
      limiter.consume(strictPolicy, { ip: '203.0.113.10', accountKey: 'd@clinic.example' }, now),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
    });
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

    // Once window expires, counter resets to 1
    const afterReset = await limiter.consume(
      strictPolicy,
      { ip: '203.0.113.20', accountKey: 'user@clinic.example' },
      tAfterWindow,
    );
    expect(afterReset.ipHits).toBe(1);
    expect(afterReset.accountHits).toBe(1);

    // Cleanup removes expired buckets
    const cleaned = await limiter.cleanupExpired(new Date(tAfterWindow.getTime() + 120_000));
    expect(cleaned).toBe(2);
  });
});
