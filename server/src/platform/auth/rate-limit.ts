import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { rateLimitBuckets, type PlatformDb } from '../db/index.js';
import { AppError } from '../http/errors.js';
import { hashToken } from './crypto.js';

export type RateLimitPolicy = {
  name: string;
  windowMs: number;
  ipMaxHits: number;
  accountMaxHits: number;
};

export const RATE_LIMIT_POLICIES = {
  login: {
    name: 'login',
    windowMs: 15 * 60 * 1000,
    ipMaxHits: 30,
    accountMaxHits: 10,
  },
  mfa: {
    name: 'mfa',
    windowMs: 15 * 60 * 1000,
    ipMaxHits: 30,
    accountMaxHits: 10,
  },
  passwordReset: {
    name: 'password_reset',
    windowMs: 60 * 60 * 1000,
    ipMaxHits: 20,
    accountMaxHits: 5,
  },
  reauth: {
    name: 'reauth',
    windowMs: 15 * 60 * 1000,
    ipMaxHits: 20,
    accountMaxHits: 8,
  },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitResult = {
  retryAfterSeconds: number;
  ipHits: number;
  accountHits: number | null;
};

export interface RateLimiter {
  consume(
    policy: RateLimitPolicy,
    target: { ip: string; accountKey?: string | null },
    now?: Date,
  ): Promise<RateLimitResult>;
  assertNotLimited(
    policy: RateLimitPolicy,
    target: { ip: string; accountKey?: string | null },
    now?: Date,
  ): Promise<void>;
  recordFailure(
    policy: RateLimitPolicy,
    target: { ip: string; accountKey?: string | null },
    now?: Date,
  ): Promise<RateLimitResult>;
  cleanupExpired(now?: Date): Promise<number>;
}

function buildIpBucketKey(policyName: string, ip: string): string {
  const normalizedIp = ip.trim().toLowerCase() || 'unknown';
  return `${policyName}:ip:${normalizedIp}`;
}

function buildAccountBucketKey(policyName: string, accountKey: string): string {
  // Hash account identifiers (e.g. emails) so raw PII is never stored in rate_limit_buckets.
  const normalized = accountKey.trim().toLowerCase();
  return `${policyName}:account:${hashToken(normalized)}`;
}

function computeRetryAfterSeconds(resetAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
}

async function getActiveBucket(
  db: PlatformDb,
  bucketKey: string,
  now: Date,
): Promise<{ hitCount: number; resetAt: Date } | null> {
  const [row] = await db
    .select({
      hitCount: rateLimitBuckets.hitCount,
      resetAt: rateLimitBuckets.resetAt,
    })
    .from(rateLimitBuckets)
    .where(and(eq(rateLimitBuckets.bucketKey, bucketKey), gt(rateLimitBuckets.resetAt, now)))
    .limit(1);

  return row ?? null;
}

async function incrementBucket(
  db: PlatformDb,
  bucketKey: string,
  windowMs: number,
  now: Date,
): Promise<{ hitCount: number; resetAt: Date }> {
  const nextResetAt = new Date(now.getTime() + windowMs);

  const [row] = await db
    .insert(rateLimitBuckets)
    .values({
      bucketKey,
      hitCount: 1,
      resetAt: nextResetAt,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: rateLimitBuckets.bucketKey,
      set: {
        hitCount: sql`CASE WHEN ${rateLimitBuckets.resetAt} <= ${now} THEN 1 ELSE ${rateLimitBuckets.hitCount} + 1 END`,
        resetAt: sql`CASE WHEN ${rateLimitBuckets.resetAt} <= ${now} THEN ${nextResetAt} ELSE ${rateLimitBuckets.resetAt} END`,
        updatedAt: now,
      },
    })
    .returning({
      hitCount: rateLimitBuckets.hitCount,
      resetAt: rateLimitBuckets.resetAt,
    });

  if (!row) {
    throw new Error('Rate limit upsert failed');
  }

  return row;
}

export function createRateLimiter(db: PlatformDb): RateLimiter {
  return {
    async consume(policy, target, now = new Date()): Promise<RateLimitResult> {
      const ipKey = buildIpBucketKey(policy.name, target.ip);
      const ipState = await incrementBucket(db, ipKey, policy.windowMs, now);

      // Requests blocked by the IP limit must NEVER count against the target account bucket.
      if (ipState.hitCount > policy.ipMaxHits) {
        throw AppError.rateLimited('Too many requests. Please try again later.', {
          retryAfterSeconds: computeRetryAfterSeconds(ipState.resetAt, now),
        });
      }

      let accountState: { hitCount: number; resetAt: Date } | null = null;
      if (target.accountKey && target.accountKey.trim().length > 0) {
        const accountKey = buildAccountBucketKey(policy.name, target.accountKey);
        accountState = await incrementBucket(db, accountKey, policy.windowMs, now);

        if (accountState.hitCount > policy.accountMaxHits) {
          throw AppError.rateLimited('Too many requests. Please try again later.', {
            retryAfterSeconds: computeRetryAfterSeconds(accountState.resetAt, now),
          });
        }
      }

      return {
        retryAfterSeconds: 0,
        ipHits: ipState.hitCount,
        accountHits: accountState?.hitCount ?? null,
      };
    },

    async assertNotLimited(policy, target, now = new Date()): Promise<void> {
      const ipKey = buildIpBucketKey(policy.name, target.ip);
      const ipState = await getActiveBucket(db, ipKey, now);

      if (ipState && ipState.hitCount >= policy.ipMaxHits) {
        throw AppError.rateLimited('Too many requests. Please try again later.', {
          retryAfterSeconds: computeRetryAfterSeconds(ipState.resetAt, now),
        });
      }

      if (target.accountKey && target.accountKey.trim().length > 0) {
        const accountKey = buildAccountBucketKey(policy.name, target.accountKey);
        const accountState = await getActiveBucket(db, accountKey, now);

        if (accountState && accountState.hitCount >= policy.accountMaxHits) {
          throw AppError.rateLimited('Too many requests. Please try again later.', {
            retryAfterSeconds: computeRetryAfterSeconds(accountState.resetAt, now),
          });
        }
      }
    },

    async recordFailure(policy, target, now = new Date()): Promise<RateLimitResult> {
      const ipKey = buildIpBucketKey(policy.name, target.ip);
      const ipState = await incrementBucket(db, ipKey, policy.windowMs, now);

      // Do not charge the account bucket if the IP has already exceeded its limit.
      if (ipState.hitCount > policy.ipMaxHits) {
        return {
          retryAfterSeconds: computeRetryAfterSeconds(ipState.resetAt, now),
          ipHits: ipState.hitCount,
          accountHits: null,
        };
      }

      let accountState: { hitCount: number; resetAt: Date } | null = null;
      if (target.accountKey && target.accountKey.trim().length > 0) {
        const accountKey = buildAccountBucketKey(policy.name, target.accountKey);
        accountState = await incrementBucket(db, accountKey, policy.windowMs, now);
      }

      const retryAfterSeconds =
        accountState !== null && accountState.hitCount > policy.accountMaxHits
          ? computeRetryAfterSeconds(accountState.resetAt, now)
          : 0;

      return {
        retryAfterSeconds,
        ipHits: ipState.hitCount,
        accountHits: accountState?.hitCount ?? null,
      };
    },

    async cleanupExpired(now = new Date()): Promise<number> {
      const deleted = await db
        .delete(rateLimitBuckets)
        .where(lt(rateLimitBuckets.resetAt, now))
        .returning({ bucketKey: rateLimitBuckets.bucketKey });
      return deleted.length;
    },
  };
}
