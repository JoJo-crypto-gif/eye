import type { Permission } from '@eye-clinic/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppConfig } from '../config/index.js';
import {
  branches,
  rolePermissions,
  roles,
  sessions,
  userRoles,
  users,
  type DbExecutor,
  type PlatformDb,
  type SessionMfaStatus,
  type SessionRow,
} from '../db/index.js';
import { generateOpaqueToken, hashToken } from './crypto.js';
import type { RoleAssignment } from './types.js';

export function getSessionCookieName(config: Pick<AppConfig, 'COOKIE_SECURE'>): string {
  return config.COOKIE_SECURE ? '__Host-eye_clinic_session' : 'eye_clinic_session';
}

export function setSessionCookie(
  reply: FastifyReply,
  rawToken: string,
  config: Pick<AppConfig, 'COOKIE_SECURE' | 'SESSION_MAX_AGE_MS'>,
): void {
  reply.setCookie(getSessionCookieName(config), rawToken, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(config.SESSION_MAX_AGE_MS / 1000),
  });
}

export function clearSessionCookie(
  reply: FastifyReply,
  config: Pick<AppConfig, 'COOKIE_SECURE'>,
): void {
  reply.clearCookie(getSessionCookieName(config), {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
  });
}

export type CreateSessionInput = {
  userId: string;
  mfaStatus: SessionMfaStatus;
  /**
   * Required fail-closed MFA verification timestamp: set ONLY when a second factor
   * (TOTP, recovery code, or user-verified passkey) was actually checked, or copied
   * verbatim during password-change session rotation. Never defaults.
   */
  mfaVerifiedAt: Date | null;
  ipAddress: string | null;
  userAgent: string | null;
  maxAgeMs: number;
  reauthenticatedAt?: Date | null;
  now?: Date;
};

export async function createSession(
  db: PlatformDb,
  input: CreateSessionInput,
  executor: DbExecutor = db,
): Promise<{ session: SessionRow; rawToken: string }> {
  const now = input.now ?? new Date();
  const { raw, hash } = generateOpaqueToken(32);
  const expiresAt = new Date(now.getTime() + input.maxAgeMs);

  const [session] = await executor
    .insert(sessions)
    .values({
      userId: input.userId,
      tokenHash: hash,
      mfaStatus: input.mfaStatus,
      mfaVerifiedAt: input.mfaVerifiedAt,
      expiresAt,
      lastSeenAt: now,
      reauthenticatedAt: input.reauthenticatedAt ?? null,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!session) {
    throw new Error('Failed to create session');
  }

  return { session, rawToken: raw };
}

/**
 * Loads all role assignments, permissions, and whether any assigned role requires MFA
 * in a single joined query (no N+1).
 */
async function loadUserAssignmentsWithMfaRequirement(
  db: PlatformDb,
  userId: string,
  executor: DbExecutor = db,
): Promise<{ assignments: RoleAssignment[]; requiresMfa: boolean }> {
  const rows = await executor
    .select({
      assignmentId: userRoles.id,
      roleId: roles.id,
      roleSlug: roles.slug,
      requireMfa: roles.requireMfa,
      branchId: userRoles.branchId,
      branchName: branches.name,
      permission: rolePermissions.permission,
    })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .leftJoin(branches, eq(branches.id, userRoles.branchId))
    .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .where(eq(userRoles.userId, userId));

  let requiresMfa = false;
  const grouped = new Map<
    string,
    {
      roleId: string;
      roleSlug: string;
      branchId: string | null;
      branchName: string | null;
      permissions: Permission[];
    }
  >();

  for (const row of rows) {
    if (row.requireMfa) {
      requiresMfa = true;
    }
    let entry = grouped.get(row.assignmentId);
    if (!entry) {
      entry = {
        roleId: row.roleId,
        roleSlug: row.roleSlug,
        branchId: row.branchId,
        branchName: row.branchName,
        permissions: [],
      };
      grouped.set(row.assignmentId, entry);
    }
    if (row.permission !== null) {
      entry.permissions.push(row.permission);
    }
  }

  return { assignments: [...grouped.values()], requiresMfa };
}

/**
 * Loads all role assignments and permissions for a user in a single joined query (no N+1).
 */
export async function loadUserAssignments(
  db: PlatformDb,
  userId: string,
  executor: DbExecutor = db,
): Promise<RoleAssignment[]> {
  const { assignments } = await loadUserAssignmentsWithMfaRequirement(db, userId, executor);
  return assignments;
}

export type SessionResolverOptions = {
  db: PlatformDb;
  config: Pick<AppConfig, 'COOKIE_SECURE' | 'SESSION_IDLE_TIMEOUT_MS'>;
  now?: () => Date;
};

/**
 * Registers the root `onRequest` session resolver (MUST run after `@fastify/cookie`
 * and `registerAuthContext`, and BEFORE the central `preValidation` CSRF guard).
 *
 * Security invariants enforced before populating `request.authSession`:
 * 1. Valid SHA-256 token hash match in Postgres.
 * 2. Session is not revoked (`revoked_at IS NULL`).
 * 3. Absolute max lifetime not exceeded (`expires_at > now`).
 * 4. Idle timeout not exceeded (`last_seen_at + SESSION_IDLE_TIMEOUT_MS > now`).
 * 5. Linked user is active (`users.is_active = true`).
 *
 * `request.principal` is ONLY populated when `mfa_status === 'verified'`.
 */
export function registerSessionResolver(
  app: FastifyInstance,
  options: SessionResolverOptions,
): void {
  const { db, config } = options;
  const now = options.now ?? (() => new Date());
  const cookieName = getSessionCookieName(config);

  app.addHook('onRequest', async (request) => {
    const rawToken = request.cookies?.[cookieName];
    if (!rawToken || rawToken.trim().length === 0) {
      return;
    }

    const tokenHash = hashToken(rawToken);
    const currentTime = now();

    const [row] = await db
      .select({
        sessionId: sessions.id,
        userId: sessions.userId,
        mfaStatus: sessions.mfaStatus,
        mfaVerifiedAt: sessions.mfaVerifiedAt,
        expiresAt: sessions.expiresAt,
        lastSeenAt: sessions.lastSeenAt,
        revokedAt: sessions.revokedAt,
        reauthenticatedAt: sessions.reauthenticatedAt,
        email: users.email,
        isActive: users.isActive,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1);

    if (!row) {
      return;
    }

    if (row.revokedAt !== null) {
      return;
    }

    if (row.expiresAt.getTime() <= currentTime.getTime()) {
      return;
    }

    if (row.lastSeenAt.getTime() + config.SESSION_IDLE_TIMEOUT_MS <= currentTime.getTime()) {
      return;
    }

    if (!row.isActive) {
      return;
    }

    let loadedAssignments: RoleAssignment[] | null = null;
    if (row.mfaStatus === 'verified') {
      const { assignments, requiresMfa } = await loadUserAssignmentsWithMfaRequirement(
        db,
        row.userId,
      );
      // Dual-defense MFA invariant: reject any 'verified' session that lacks mfa_verified_at
      // when the user holds any role with require_mfa = true.
      if (requiresMfa && row.mfaVerifiedAt === null) {
        return;
      }
      loadedAssignments = assignments;
    }

    // Slide idle timeout without extending absolute expires_at.
    const updated = await db
      .update(sessions)
      .set({
        lastSeenAt: currentTime,
        updatedAt: currentTime,
      })
      .where(and(eq(sessions.id, row.sessionId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });

    if (updated.length === 0) {
      return;
    }

    request.authSession = {
      sessionId: row.sessionId,
      userId: row.userId,
      mfaStatus: row.mfaStatus,
      mfaVerifiedAt: row.mfaVerifiedAt,
      reauthenticatedAt: row.reauthenticatedAt,
    };

    if (row.mfaStatus === 'verified' && loadedAssignments !== null) {
      request.principal = {
        userId: row.userId,
        email: row.email,
        sessionId: row.sessionId,
        assignments: loadedAssignments,
      };
    }
  });
}
