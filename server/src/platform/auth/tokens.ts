import { and, eq, isNull } from 'drizzle-orm';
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

  await executor
    .update(authTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(authTokens.userId, input.userId),
        eq(authTokens.purpose, input.purpose),
        isNull(authTokens.usedAt),
      ),
    );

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
