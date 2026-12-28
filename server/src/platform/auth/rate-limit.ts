import { lt, sql } from 'drizzle-orm';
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

      let accountState: { hitCount: number; resetAt: Date } | null = null;
      if (target.accountKey && target.accountKey.trim().length > 0) {
        const accountKey = buildAccountBucketKey(policy.name, target.accountKey);
        accountState = await incrementBucket(db, accountKey, policy.windowMs, now);
      }

      const ipExceeded = ipState.hitCount > policy.ipMaxHits;
      const accountExceeded =
        accountState !== null && accountState.hitCount > policy.accountMaxHits;

      if (ipExceeded || accountExceeded) {
        const resetMs = Math.max(
          ipExceeded ? ipState.resetAt.getTime() - now.getTime() : 0,
          accountExceeded && accountState ? accountState.resetAt.getTime() - now.getTime() : 0,
        );
        const retryAfterSeconds = Math.max(1, Math.ceil(resetMs / 1000));
        throw AppError.rateLimited('Too many requests. Please try again later.', {
          retryAfterSeconds,
        });
      }

      return {
        retryAfterSeconds: 0,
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
