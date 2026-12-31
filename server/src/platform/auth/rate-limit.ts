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
  passkeyOptions: {
    name: 'passkey_options',
    windowMs: 15 * 60 * 1000,
    ipMaxHits: 200,
    accountMaxHits: 200,
  },
  inviteResend: {
    name: 'invite_resend',
    windowMs: 60 * 60 * 1000,
    ipMaxHits: 30,
    accountMaxHits: 5,
  },
  staffPhotoUpload: {
    name: 'staff_photo_upload',
    windowMs: 15 * 60 * 1000,
    ipMaxHits: 120,
    accountMaxHits: 30,
  },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitResult = {
  retryAfterSeconds: number;
  ipHits: number;
  accountHits: number | null;
};

export interface RateLimitReservation {
  readonly ipHits: number;
  readonly accountHits: number | null;
  /**
   * Atomically reserves the account bucket on an existing IP reservation
   * (used by passwordless passkey login where the account is resolved after credential lookup).
   * If the account limit is reached, releases the IP reservation before throwing 429.
   */
  reserveAccount(accountKey: string): Promise<number>;
  /**
   * Gives back ONLY the single attempt reserved by this reservation (idempotent).
   * Call only when the credential/code verification succeeds.
   */
  release(): Promise<void>;
}

export interface RateLimiter {
  /**
   * Atomically reserves an attempt BEFORE verifying any password, TOTP, recovery code, or passkey.
   * Throws 429 RATE_LIMITED if IP or account limits are already at capacity without running verification.
   * On success, call `reservation.release()` to give back only this attempt.
   */
  reserve(
    policy: RateLimitPolicy,
    target: { ip: string; accountKey?: string | null },
    now?: Date,
  ): Promise<RateLimitReservation>;
  /**
   * Atomically consumes an attempt without releasing (for fixed-quota actions such as reset requests).
   */
  consume(
    policy: RateLimitPolicy,
    target: { ip: string; accountKey?: string | null },
    now?: Date,
  ): Promise<RateLimitResult>;
  /**
   * Read-only preflight check for endpoints that do not verify credentials (e.g. WebAuthn options fetch).
   */
  assertNotLimited(
    policy: RateLimitPolicy,
    target: { ip: string; accountKey?: string | null },
    now?: Date,
  ): Promise<void>;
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

/**
 * Atomically reserves one slot in `rate_limit_buckets` if the bucket is absent, expired,
 * or strictly below `maxHits`. Returns `null` without incrementing if capacity is already reached.
 */
async function tryReserveBucket(
  db: PlatformDb,
  bucketKey: string,
  maxHits: number,
  windowMs: number,
  now: Date,
): Promise<{ hitCount: number; resetAt: Date } | null> {
  if (maxHits <= 0) {
    return null;
  }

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
      setWhere: sql`${rateLimitBuckets.resetAt} <= ${now} OR ${rateLimitBuckets.hitCount} < ${maxHits}`,
    })
    .returning({
      hitCount: rateLimitBuckets.hitCount,
      resetAt: rateLimitBuckets.resetAt,
    });

  return row ?? null;
}

/**
 * Gives back ONLY a single reserved attempt within the exact window it was reserved in.
 * Matching `reset_at = reservedResetAt` prevents decrementing a newer window if the bucket rolled over.
 */
async function releaseBucket(
  db: PlatformDb,
  bucketKey: string,
  reservedResetAt: Date,
  now: Date,
): Promise<void> {
  await db
    .update(rateLimitBuckets)
    .set({
      hitCount: sql`GREATEST(0, ${rateLimitBuckets.hitCount} - 1)`,
      updatedAt: now,
    })
    .where(
      and(
        eq(rateLimitBuckets.bucketKey, bucketKey),
        eq(rateLimitBuckets.resetAt, reservedResetAt),
        gt(rateLimitBuckets.hitCount, 0),
      ),
    );
}

async function throwRateLimitedForBucket(
  db: PlatformDb,
  bucketKey: string,
  now: Date,
): Promise<never> {
  const active = await getActiveBucket(db, bucketKey, now);
  throw AppError.rateLimited('Too many requests. Please try again later.', {
    retryAfterSeconds: active ? computeRetryAfterSeconds(active.resetAt, now) : 1,
  });
}

export function createRateLimiter(db: PlatformDb): RateLimiter {
  const reserve: RateLimiter['reserve'] = async (
    policy,
    target,
    now = new Date(),
  ): Promise<RateLimitReservation> => {
    const ipKey = buildIpBucketKey(policy.name, target.ip);
    const ipState = await tryReserveBucket(db, ipKey, policy.ipMaxHits, policy.windowMs, now);

    // Requests blocked by the IP limit must NEVER count against the target account bucket.
    if (!ipState) {
      return throwRateLimitedForBucket(db, ipKey, now);
    }

    let ipReleased = false;
    let accountSlot: { bucketKey: string; resetAt: Date } | null = null;
    let accountHits: number | null = null;
    let accountReleased = false;
    let released = false;

    const releaseIpSlot = async () => {
      if (ipReleased) return;
      ipReleased = true;
      await releaseBucket(db, ipKey, ipState.resetAt, now);
    };

    const reserveAccountInternal = async (rawAccountKey: string): Promise<number> => {
      const trimmed = rawAccountKey.trim();
      if (trimmed.length === 0) {
        throw new Error('Account rate-limit key must be non-empty');
      }
      if (released) {
        throw new Error('Cannot reserve account bucket on an already released reservation');
      }
      if (accountSlot) {
        throw new Error('Account bucket is already reserved for this attempt');
      }

      const accountKey = buildAccountBucketKey(policy.name, trimmed);
      const accountState = await tryReserveBucket(
        db,
        accountKey,
        policy.accountMaxHits,
        policy.windowMs,
        now,
      );

      if (!accountState) {
        // Account limit exceeded: release the IP slot we just reserved so an account-locked
        // user does not exhaust a shared branch IP's capacity.
        await releaseIpSlot();
        return throwRateLimitedForBucket(db, accountKey, now);
      }

      accountSlot = { bucketKey: accountKey, resetAt: accountState.resetAt };
      accountHits = accountState.hitCount;
      return accountState.hitCount;
    };

    if (target.accountKey && target.accountKey.trim().length > 0) {
      await reserveAccountInternal(target.accountKey);
    }

    return {
      get ipHits() {
        return ipState.hitCount;
      },
      get accountHits() {
        return accountHits;
      },
      reserveAccount: reserveAccountInternal,
      async release(): Promise<void> {
        if (released) return;
        released = true;

        await releaseIpSlot();
        if (accountSlot && !accountReleased) {
          accountReleased = true;
          await releaseBucket(db, accountSlot.bucketKey, accountSlot.resetAt, now);
        }
      },
    };
  };

  return {
    reserve,

    async consume(policy, target, now = new Date()): Promise<RateLimitResult> {
      const reservation = await reserve(policy, target, now);
      return {
        retryAfterSeconds: 0,
        ipHits: reservation.ipHits,
        accountHits: reservation.accountHits,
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

    async cleanupExpired(now = new Date()): Promise<number> {
      const deleted = await db
        .delete(rateLimitBuckets)
        .where(lt(rateLimitBuckets.resetAt, now))
        .returning({ bucketKey: rateLimitBuckets.bucketKey });
      return deleted.length;
    },
  };
}
