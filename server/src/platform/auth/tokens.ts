import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  authTokens,
  type AuthTokenPurpose,
  type DbExecutor,
  type PlatformDb,
} from '../db/index.js';
import { generateOpaqueToken } from './crypto.js';

export type IssueAuthTokenInput = {
  userId: string;
  purpose: AuthTokenPurpose;
  pendingEmail?: string | null;
  ttlMs: number;
  now?: Date;
};

export type IssuedAuthToken = {
  id: string;
  rawToken: string;
  expiresAt: Date;
};

/**
 * Voids all unused auth tokens for a user matching any of the given purposes.
 */
export async function voidPendingAuthTokens(
  db: PlatformDb,
  userId: string,
  purposes: readonly AuthTokenPurpose[],
  now: Date = new Date(),
  executor: DbExecutor = db,
): Promise<number> {
  if (purposes.length === 0) return 0;

  const voided = await executor
    .update(authTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(authTokens.userId, userId),
        inArray(authTokens.purpose, [...purposes]),
        isNull(authTokens.usedAt),
      ),
    )
    .returning({ id: authTokens.id });

  return voided.length;
}

/**
 * Issues a single-use opaque auth token (storing only its SHA-256 hash) after
 * invalidating any prior unused tokens for the same `(userId, purpose)`.
 */
export async function issueAuthToken(
  db: PlatformDb,
  input: IssueAuthTokenInput,
  executor: DbExecutor = db,
): Promise<IssuedAuthToken> {
  const now = input.now ?? new Date();
  const pendingEmail =
    input.purpose === 'email_change' ? (input.pendingEmail ?? null) : null;

  if (input.purpose === 'email_change' && !pendingEmail) {
    throw new Error('pendingEmail is required for email_change tokens');
  }

  await voidPendingAuthTokens(db, input.userId, [input.purpose], now, executor);

  const { raw, hash } = generateOpaqueToken(32);
  const expiresAt = new Date(now.getTime() + input.ttlMs);

  const [row] = await executor
    .insert(authTokens)
    .values({
      userId: input.userId,
      purpose: input.purpose,
      tokenHash: hash,
      pendingEmail,
      expiresAt,
      createdAt: now,
    })
    .returning({ id: authTokens.id });

  if (!row) {
    throw new Error('Failed to insert auth token');
  }

  return {
    id: row.id,
    rawToken: raw,
    expiresAt,
  };
}
