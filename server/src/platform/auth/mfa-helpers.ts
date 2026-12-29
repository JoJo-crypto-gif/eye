import { and, count, eq, isNull } from 'drizzle-orm';
import {
  roles,
  userPasskeys,
  userRecoveryCodes,
  userRoles,
  userTotp,
  type DbExecutor,
  type PlatformDb,
} from '../db/index.js';
import { generateRecoveryCodes } from './crypto.js';

export type UserMfaSummary = {
  totpEnabled: boolean;
  totpRow: {
    secretEncrypted: string;
    verifiedAt: Date | null;
    lastUsedStep: number | null;
  } | null;
  passkeyCount: number;
  mfaRequiredByRole: boolean;
};

export async function getUserMfaSummary(
  db: PlatformDb,
  userId: string,
  executor: DbExecutor = db,
): Promise<UserMfaSummary> {
  const [totpRows, passkeyCountRows, requiredRoleRows] = await Promise.all([
    executor
      .select({
        secretEncrypted: userTotp.secretEncrypted,
        verifiedAt: userTotp.verifiedAt,
        lastUsedStep: userTotp.lastUsedStep,
      })
      .from(userTotp)
      .where(eq(userTotp.userId, userId))
      .limit(1),
    executor
      .select({ total: count() })
      .from(userPasskeys)
      .where(eq(userPasskeys.userId, userId)),
    executor
      .select({ id: roles.id })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(and(eq(userRoles.userId, userId), eq(roles.requireMfa, true)))
      .limit(1),
  ]);

  const totpRow = totpRows[0] ?? null;
  const passkeyCount = Number(passkeyCountRows[0]?.total ?? 0);

  return {
    totpEnabled: totpRow?.verifiedAt != null,
    totpRow,
    passkeyCount,
    mfaRequiredByRole: requiredRoleRows.length > 0,
  };
}

/**
 * Generates and stores 10 fresh 80-bit recovery codes if the user currently has zero unused ones.
 * Returns plaintext codes ONCE for display, or `null` when unused codes already exist.
 */
export async function ensureRecoveryCodesIfEmpty(
  tx: DbExecutor,
  userId: string,
  now: Date,
): Promise<string[] | null> {
  const [remaining] = await tx
    .select({ total: count() })
    .from(userRecoveryCodes)
    .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));

  if (Number(remaining?.total ?? 0) > 0) {
    return null;
  }

  await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId));

  const generated = generateRecoveryCodes(10);
  await tx.insert(userRecoveryCodes).values(
    generated.map((entry) => ({
      userId,
      codeHash: entry.hash,
      createdAt: now,
    })),
  );

  return generated.map((entry) => entry.code);
}
