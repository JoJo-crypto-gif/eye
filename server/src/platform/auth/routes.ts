import {
  authMeResponseSchema,
  changePasswordRequestSchema,
  changePasswordResponseSchema,
  confirmEmailChangeResponseSchema,
  confirmEmailChangeSchema,
  loginRequestSchema,
  loginResponseSchema,
  okMessageResponseSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  reauthenticateRequestSchema,
  reauthenticateResponseSchema,
  requestEmailChangeSchema,
} from '@eye-clinic/shared';
import { and, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { AuditService } from '../audit/index.js';
import type { AppConfig } from '../config/index.js';
import {
  authTokens,
  sessions,
  userRecoveryCodes,
  users,
  userTotp,
  type PlatformDb,
  type SessionMfaStatus,
} from '../db/index.js';
import type { EmailService } from '../email/index.js';
import { AppError } from '../http/errors.js';
import {
  decryptSecret,
  hashPassword,
  hashRecoveryCode,
  hashToken,
  verifyPassword,
} from './crypto.js';
import { generateCsrfToken } from './csrf.js';
import {
  requireAuthenticated,
  requireFreshReauthentication,
  requireSession,
} from './guards.js';
import { getUserMfaSummary } from './mfa-helpers.js';
import type { AuthTransactionTestHooks } from './types.js';
import { RATE_LIMIT_POLICIES, type RateLimiter } from './rate-limit.js';
import {
  clearSessionCookie,
  createSession,
  setSessionCookie,
} from './sessions.js';
import { issueAuthToken, voidPendingAuthTokens } from './tokens.js';
import { verifyTotpCode } from './totp.js';

const AUTH_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

let dummyPasswordHashPromise: Promise<string> | undefined;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword('dummy-timing-equalizer-password-value');
  }
  return dummyPasswordHashPromise;
}

function getUserAgent(header: string | string[] | undefined): string | null {
  return typeof header === 'string' && header.length > 0 ? header : null;
}

function isPgUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && (error as { code?: unknown }).code === '23505') {
    return true;
  }
  if ('cause' in error) {
    const cause = (error as { cause?: unknown }).cause;
    if (
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      (cause as { code?: unknown }).code === '23505'
    ) {
      return true;
    }
  }
  return false;
}

export type AuthRoutesOptions = {
  db: PlatformDb;
  config: AppConfig;
  auditService: AuditService;
  rateLimiter: RateLimiter;
  emailService: EmailService;
  now?: () => Date;
  testHooks?: AuthTransactionTestHooks;
};

export const authRoutesPlugin: FastifyPluginAsync<AuthRoutesOptions> = async (app, options) => {
  const { db, config, auditService, rateLimiter, emailService, testHooks } = options;
  const now = options.now ?? (() => new Date());
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // 1. POST /api/v1/auth/login
  typedApp.post(
    '/api/v1/auth/login',
    {
      schema: {
        body: loginRequestSchema,
        response: {
          200: loginResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const normalizedEmail = request.body.email.trim().toLowerCase();
      const userAgent = getUserAgent(request.headers['user-agent']);

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.login,
        { ip: request.ip, accountKey: normalizedEmail },
        currentTime,
      );

      const [user] = await db
        .select({
          id: users.id,
          email: users.email,
          passwordHash: users.passwordHash,
          isActive: users.isActive,
        })
        .from(users)
        .where(sql`lower(${users.email}) = ${normalizedEmail}`)
        .limit(1);

      let validCredentials = false;
      if (user && user.isActive && user.passwordHash !== null) {
        validCredentials = await verifyPassword(user.passwordHash, request.body.password);
      } else {
        // Equalize timing for unknown, disabled, or passwordless accounts
        await verifyPassword(await getDummyPasswordHash(), request.body.password);
      }

      if (!user || !validCredentials) {
        await auditService.record({
          actorUserId: user?.id ?? null,
          action: 'auth.login.failed',
          targetType: user ? 'user' : null,
          targetId: user?.id ?? null,
          outcome: 'failure',
          metadata: {
            email: normalizedEmail,
            reason: !user
              ? 'unknown_email'
              : !user.isActive
                ? 'account_disabled'
                : user.passwordHash === null
                  ? 'password_not_set'
                  : 'invalid_password',
          },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Invalid email or password');
      }

      if (testHooks?.onBeforeSessionTransaction) {
        await testHooks.onBeforeSessionTransaction({
          flow: 'password_login',
          userId: user.id,
        });
      }

      // Create the session inside a transaction that locks the user row FOR SHARE,
      // re-verifies the user is still active and credentials are unchanged, and reads
      // MFA status inside the same transaction so concurrent deactivation, password reset,
      // login reset, or require_mfa changes serialize safely.
      const loginTxResult = await db.transaction(async (tx) => {
        const [currentUser] = await tx
          .select({
            id: users.id,
            email: users.email,
            passwordHash: users.passwordHash,
            isActive: users.isActive,
          })
          .from(users)
          .where(eq(users.id, user.id))
          .for('share');

        if (!currentUser || !currentUser.isActive) {
          return { ok: false as const, reason: 'account_disabled' };
        }

        if (
          currentUser.passwordHash === null ||
          currentUser.passwordHash !== user.passwordHash ||
          currentUser.email.toLowerCase() !== normalizedEmail
        ) {
          return { ok: false as const, reason: 'credentials_changed' };
        }

        const mfaSummary = await getUserMfaSummary(db, currentUser.id, tx);
        const hasEnrolledMfa = mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0;

        const mfaStatus: SessionMfaStatus = hasEnrolledMfa
          ? 'pending_challenge'
          : mfaSummary.mfaRequiredByRole
            ? 'pending_setup'
            : 'verified';

        const { session, rawToken } = await createSession(
          db,
          {
            userId: currentUser.id,
            mfaStatus,
            mfaVerifiedAt: null,
            ipAddress: request.ip,
            userAgent,
            maxAgeMs: config.SESSION_MAX_AGE_MS,
            now: currentTime,
          },
          tx,
        );

        await auditService.record(
          {
            actorUserId: currentUser.id,
            action: mfaStatus === 'verified' ? 'auth.login.succeeded' : 'auth.login.mfa_required',
            targetType: 'user',
            targetId: currentUser.id,
            outcome: 'success',
            metadata: { mfaStatus },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        if (testHooks?.onInsideSessionTransaction) {
          await testHooks.onInsideSessionTransaction({
            flow: 'password_login',
            userId: currentUser.id,
          });
        }

        return {
          ok: true as const,
          userId: currentUser.id,
          email: currentUser.email,
          mfaStatus,
          session,
          rawToken,
        };
      });

      if (!loginTxResult.ok) {
        await auditService.record({
          actorUserId: user.id,
          action: 'auth.login.failed',
          targetType: 'user',
          targetId: user.id,
          outcome: 'failure',
          metadata: {
            email: normalizedEmail,
            reason: loginTxResult.reason,
          },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Invalid email or password');
      }

      // Update lastLoginAt outside the FOR SHARE transaction so concurrent logins for the
      // same user never deadlock upgrading FOR SHARE -> UPDATE.
      if (loginTxResult.mfaStatus === 'verified') {
        await db
          .update(users)
          .set({ lastLoginAt: currentTime, updatedAt: currentTime })
          .where(and(eq(users.id, loginTxResult.userId), eq(users.isActive, true)));
      }

      await reservation.release();
      setSessionCookie(reply, loginTxResult.rawToken, config);

      const status =
        loginTxResult.mfaStatus === 'verified'
          ? ('authenticated' as const)
          : loginTxResult.mfaStatus === 'pending_challenge'
            ? ('mfa_challenge_required' as const)
            : ('mfa_setup_required' as const);

      return reply.status(200).send({
        status,
        user: { id: loginTxResult.userId, email: loginTxResult.email },
        csrfToken: generateCsrfToken(loginTxResult.session.id, config.CSRF_SECRET),
      });
    },
  );

  // 2. POST /api/v1/auth/logout
  typedApp.post(
    '/api/v1/auth/logout',
    {
      preHandler: requireSession,
      schema: {
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      await db.transaction(async (tx) => {
        // Lock the user row before deleting the session so logout serializes with any
        // concurrent rotation (e.g. MFA verification or password change) on this session.
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, authSession.userId))
          .for('update');

        await tx.delete(sessions).where(eq(sessions.id, authSession.sessionId));

        await auditService.record(
          {
            actorUserId: authSession.userId,
            action: 'auth.logout',
            targetType: 'user',
            targetId: authSession.userId,
            outcome: 'success',
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );
      });

      clearSessionCookie(reply, config);
      return reply.status(200).send({ message: 'Logged out' });
    },
  );

  // 3. POST /api/v1/auth/logout-all
  typedApp.post(
    '/api/v1/auth/logout-all',
    {
      preHandler: requireSession,
      schema: {
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      await db.transaction(async (tx) => {
        // Lock the user row FOR UPDATE before deleting all sessions so an in-flight
        // login (holding users FOR SHARE) cannot commit a session that survives logout-all.
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, authSession.userId))
          .for('update');

        const deleted = await tx
          .delete(sessions)
          .where(eq(sessions.userId, authSession.userId))
          .returning({ id: sessions.id });

        await auditService.record(
          {
            actorUserId: authSession.userId,
            action: 'auth.logout_all',
            targetType: 'user',
            targetId: authSession.userId,
            outcome: 'success',
            metadata: { deletedSessions: deleted.length },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );
      });

      clearSessionCookie(reply, config);
      return reply.status(200).send({ message: 'Logged out of all sessions' });
    },
  );

  // 4. GET /api/v1/auth/me
  typedApp.get(
    '/api/v1/auth/me',
    {
      preHandler: requireSession,
      schema: {
        response: {
          200: authMeResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;

      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');

      const [user] = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, authSession.userId))
        .limit(1);

      if (!user) {
        throw AppError.unauthorized();
      }

      const mfaSummary = await getUserMfaSummary(db, user.id);

      let reauthenticatedUntil: string | null = null;
      if (authSession.reauthenticatedAt) {
        const untilMs = authSession.reauthenticatedAt.getTime() + config.REAUTH_WINDOW_MS;
        if (untilMs > currentTime.getTime() && authSession.reauthenticatedAt.getTime() <= currentTime.getTime()) {
          reauthenticatedUntil = new Date(untilMs).toISOString();
        }
      }

      const assignments = request.principal
        ? request.principal.assignments.map((assignment) => ({
            roleId: assignment.roleId,
            roleSlug: assignment.roleSlug,
            branchId: assignment.branchId,
            branchName: assignment.branchName,
            permissions: [...assignment.permissions],
          }))
        : [];

      return reply.status(200).send({
        authenticated: true,
        mfaStatus: authSession.mfaStatus,
        user: { id: user.id, email: user.email },
        assignments,
        mfa: {
          totpEnabled: mfaSummary.totpEnabled,
          passkeyCount: mfaSummary.passkeyCount,
          mfaRequiredByRole: mfaSummary.mfaRequiredByRole,
          sessionMfaVerified: authSession.mfaVerifiedAt !== null,
        },
        reauthenticatedUntil,
        csrfToken: generateCsrfToken(authSession.sessionId, config.CSRF_SECRET),
      });
    },
  );

  // 5. POST /api/v1/auth/password-reset/request
  typedApp.post(
    '/api/v1/auth/password-reset/request',
    {
      schema: {
        body: passwordResetRequestSchema,
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const normalizedEmail = request.body.email.trim().toLowerCase();
      const userAgent = getUserAgent(request.headers['user-agent']);

      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.passwordReset,
        { ip: request.ip, accountKey: normalizedEmail },
        currentTime,
      );

      const issuedReset = await db.transaction(async (tx) => {
        // Lock the matching user row FOR UPDATE so password-reset issuance cannot race
        // with deactivation, login reset, or email changes (lock order: users -> auth_tokens).
        const [user] = await tx
          .select({
            id: users.id,
            email: users.email,
            isActive: users.isActive,
          })
          .from(users)
          .where(sql`lower(${users.email}) = ${normalizedEmail}`)
          .for('update')
          .limit(1);

        if (!user || !user.isActive || user.email.trim().toLowerCase() !== normalizedEmail) {
          return null;
        }

        const issued = await issueAuthToken(
          db,
          {
            userId: user.id,
            purpose: 'password_reset',
            ttlMs: AUTH_TOKEN_TTL_MS,
            now: currentTime,
          },
          tx,
        );

        await auditService.record(
          {
            actorUserId: user.id,
            action: 'auth.password_reset.requested',
            targetType: 'user',
            targetId: user.id,
            outcome: 'success',
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return {
          email: user.email,
          rawToken: issued.rawToken,
        };
      });

      if (issuedReset) {
        const resetUrl = `${config.APP_ORIGIN}/reset-password?token=${encodeURIComponent(issuedReset.rawToken)}`;
        await emailService.send({
          to: issuedReset.email,
          category: 'password_reset',
          subject: 'Reset your Eye Clinic ERP password',
          text: `Use this one-time link to reset your password (expires in 1 hour): ${resetUrl}`,
        });
      }

      // Generic response prevents account enumeration.
      return reply.status(200).send({
        message: 'If an account exists for that email, a password reset link has been sent.',
      });
    },
  );

  // 6. POST /api/v1/auth/password-reset/confirm (never removes or bypasses MFA)
  typedApp.post(
    '/api/v1/auth/password-reset/confirm',
    {
      schema: {
        body: passwordResetConfirmSchema,
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const userAgent = getUserAgent(request.headers['user-agent']);

      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.passwordReset,
        { ip: request.ip },
        currentTime,
      );

      const newPasswordHash = await hashPassword(request.body.newPassword);
      const tokenHash = hashToken(request.body.token);

      await db.transaction(async (tx) => {
        // 1. Read-only lookup of the token's userId BEFORE acquiring any write lock on
        //    auth_tokens (global lock order: roles -> staff -> branches -> users -> auth_tokens).
        const [tokenPreview] = await tx
          .select({
            id: authTokens.id,
            userId: authTokens.userId,
          })
          .from(authTokens)
          .where(
            and(
              eq(authTokens.tokenHash, tokenHash),
              or(
                eq(authTokens.purpose, 'password_reset'),
                eq(authTokens.purpose, 'set_password'),
              ),
              isNull(authTokens.usedAt),
              gt(authTokens.expiresAt, currentTime),
            ),
          )
          .limit(1);

        if (!tokenPreview) {
          throw AppError.validation('Invalid or expired token');
        }

        // 2. Lock the target user row FOR UPDATE BEFORE claiming auth_tokens so concurrent
        //    deactivation, login reset, or email swap never deadlock (40P01) with reset confirm.
        const [targetUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, tokenPreview.userId))
          .for('update');

        if (!targetUser || !targetUser.isActive) {
          throw AppError.forbidden('Account is disabled');
        }

        // 3. Atomically claim the token under the users FOR UPDATE lock.
        const [claimed] = await tx
          .update(authTokens)
          .set({ usedAt: currentTime })
          .where(
            and(
              eq(authTokens.id, tokenPreview.id),
              eq(authTokens.tokenHash, tokenHash),
              eq(authTokens.userId, targetUser.id),
              or(
                eq(authTokens.purpose, 'password_reset'),
                eq(authTokens.purpose, 'set_password'),
              ),
              isNull(authTokens.usedAt),
              gt(authTokens.expiresAt, currentTime),
            ),
          )
          .returning({
            id: authTokens.id,
            userId: authTokens.userId,
            purpose: authTokens.purpose,
          });

        if (!claimed) {
          throw AppError.validation('Invalid or expired token');
        }

        await tx
          .update(users)
          .set({ passwordHash: newPasswordHash, updatedAt: currentTime })
          .where(eq(users.id, targetUser.id));

        // Void any other pending email-change, reset, or set-password tokens.
        const voidedTokens = await voidPendingAuthTokens(
          db,
          targetUser.id,
          ['email_change', 'password_reset', 'set_password'],
          currentTime,
          tx,
        );

        // Revoke all existing sessions. MFA tables (user_totp, user_passkeys,
        // user_recovery_codes, roles.require_mfa) are intentionally untouched.
        const deletedSessions = await tx
          .delete(sessions)
          .where(eq(sessions.userId, targetUser.id))
          .returning({ id: sessions.id });

        await auditService.record(
          {
            actorUserId: targetUser.id,
            action:
              claimed.purpose === 'set_password'
                ? 'auth.password_set.completed'
                : 'auth.password_reset.completed',
            targetType: 'user',
            targetId: targetUser.id,
            outcome: 'success',
            metadata: { deletedSessions: deletedSessions.length, voidedTokens },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );
      });

      clearSessionCookie(reply, config);
      return reply.status(200).send({ message: 'Password has been updated' });
    },
  );

  // 7. POST /api/v1/auth/reauthenticate (requires second factor if MFA is enabled)
  typedApp.post(
    '/api/v1/auth/reauthenticate',
    {
      preHandler: requireAuthenticated,
      schema: {
        body: reauthenticateRequestSchema,
        response: {
          200: reauthenticateResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const principal = request.principal!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.reauth,
        { ip: request.ip, accountKey: principal.userId },
        currentTime,
      );

      const [user] = await db
        .select({
          id: users.id,
          passwordHash: users.passwordHash,
          isActive: users.isActive,
        })
        .from(users)
        .where(eq(users.id, principal.userId))
        .limit(1);

      if (!user || !user.isActive || user.passwordHash === null) {
        await auditService.record({
          actorUserId: principal.userId,
          action: 'auth.reauth.failed',
          targetType: 'user',
          targetId: principal.userId,
          outcome: 'failure',
          metadata: { reason: 'account_unavailable' },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Invalid credentials');
      }

      const passwordValid = await verifyPassword(user.passwordHash, request.body.password);
      if (!passwordValid) {
        await auditService.record({
          actorUserId: principal.userId,
          action: 'auth.reauth.failed',
          targetType: 'user',
          targetId: principal.userId,
          outcome: 'failure',
          metadata: { reason: 'invalid_password' },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Invalid credentials');
      }

      type ReauthTxFailure = {
        ok: false;
        reason: string;
        status: 'unauthorized_session' | 'unauthorized_credentials' | 'unauthorized_factor' | 'forbidden_mfa';
      };
      type ReauthTxOutcome =
        | ReauthTxFailure
        | { ok: true; secondFactorUsed: 'none' | 'totp' | 'recovery_code' };

      class ReauthRollback extends Error {
        readonly outcome: ReauthTxFailure;
        constructor(outcome: ReauthTxFailure) {
          super(outcome.reason);
          this.outcome = outcome;
        }
      }

      let txOutcome: ReauthTxOutcome;
      try {
        txOutcome = await db.transaction(async (tx): Promise<ReauthTxOutcome> => {
          const [currentUser] = await tx
            .select({
              id: users.id,
              passwordHash: users.passwordHash,
              isActive: users.isActive,
            })
            .from(users)
            .where(eq(users.id, principal.userId))
            .for('share');

          if (
            !currentUser ||
            !currentUser.isActive ||
            currentUser.passwordHash === null ||
            currentUser.passwordHash !== user.passwordHash
          ) {
            throw new ReauthRollback({
              ok: false,
              reason: 'credentials_changed',
              status: 'unauthorized_credentials',
            });
          }

          const mfaSummary = await getUserMfaSummary(db, currentUser.id, tx);
          const hasMfaEnabled = mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0;
          let secondFactorUsed: 'none' | 'totp' | 'recovery_code' = 'none';

          if (hasMfaEnabled) {
            if (
              request.body.totpCode &&
              mfaSummary.totpRow &&
              mfaSummary.totpRow.verifiedAt !== null
            ) {
              const decryptedSecret = decryptSecret(
                mfaSummary.totpRow.secretEncrypted,
                config.MFA_ENCRYPTION_KEY,
              );
              const verification = await verifyTotpCode({
                token: request.body.totpCode,
                secret: decryptedSecret,
                afterTimeStep: mfaSummary.totpRow.lastUsedStep,
                nowMs: currentTime.getTime(),
              });

              if (!verification.valid) {
                throw new ReauthRollback({
                  ok: false,
                  reason: 'invalid_totp',
                  status: 'unauthorized_factor',
                });
              }

              const updatedTotp = await tx
                .update(userTotp)
                .set({ lastUsedStep: verification.timeStep, updatedAt: currentTime })
                .where(
                  and(
                    eq(userTotp.userId, currentUser.id),
                    isNotNull(userTotp.verifiedAt),
                    eq(userTotp.secretEncrypted, mfaSummary.totpRow.secretEncrypted),
                    or(
                      isNull(userTotp.lastUsedStep),
                      lt(userTotp.lastUsedStep, verification.timeStep),
                    ),
                  ),
                )
                .returning({ userId: userTotp.userId });

              if (updatedTotp.length === 0) {
                throw new ReauthRollback({
                  ok: false,
                  reason: 'reused_totp',
                  status: 'unauthorized_factor',
                });
              }

              secondFactorUsed = 'totp';
            } else if (request.body.recoveryCode) {
              let codeHash: string;
              try {
                codeHash = hashRecoveryCode(request.body.recoveryCode);
              } catch {
                throw new ReauthRollback({
                  ok: false,
                  reason: 'invalid_recovery_code_format',
                  status: 'unauthorized_factor',
                });
              }

              const claimedCode = await tx
                .update(userRecoveryCodes)
                .set({ usedAt: currentTime })
                .where(
                  and(
                    eq(userRecoveryCodes.userId, currentUser.id),
                    eq(userRecoveryCodes.codeHash, codeHash),
                    isNull(userRecoveryCodes.usedAt),
                  ),
                )
                .returning({ id: userRecoveryCodes.id });

              if (claimedCode.length === 0) {
                throw new ReauthRollback({
                  ok: false,
                  reason: 'invalid_recovery_code',
                  status: 'unauthorized_factor',
                });
              }

              secondFactorUsed = 'recovery_code';
            } else {
              throw new ReauthRollback({
                ok: false,
                reason: 'mfa_required',
                status: 'forbidden_mfa',
              });
            }
          }

          const updatedSession = await tx
            .update(sessions)
            .set({
              reauthenticatedAt: currentTime,
              ...(secondFactorUsed !== 'none' ? { mfaVerifiedAt: currentTime } : {}),
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(sessions.id, principal.sessionId),
                eq(sessions.userId, currentUser.id),
                eq(sessions.mfaStatus, 'verified'),
                isNull(sessions.revokedAt),
              ),
            )
            .returning({ id: sessions.id });

          if (updatedSession.length === 0) {
            throw new ReauthRollback({
              ok: false,
              reason: 'session_revoked',
              status: 'unauthorized_session',
            });
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              action: 'auth.reauth.succeeded',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'success',
              metadata: { secondFactorUsed },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            },
            tx,
          );

          return { ok: true, secondFactorUsed };
        });
      } catch (err) {
        if (err instanceof ReauthRollback) {
          txOutcome = err.outcome;
        } else {
          throw err;
        }
      }

      if (!txOutcome.ok) {
        await auditService.record({
          actorUserId: principal.userId,
          action: 'auth.reauth.failed',
          targetType: 'user',
          targetId: principal.userId,
          outcome: 'failure',
          metadata: { reason: txOutcome.reason },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        if (txOutcome.status === 'forbidden_mfa') {
          throw AppError.forbidden('Second factor required for re-authentication');
        }
        if (txOutcome.status === 'unauthorized_session') {
          throw AppError.unauthorized();
        }
        if (txOutcome.status === 'unauthorized_credentials') {
          throw AppError.unauthorized('Invalid credentials');
        }
        throw AppError.unauthorized('Invalid second factor');
      }

      await reservation.release();

      return reply.status(200).send({
        reauthenticatedUntil: new Date(currentTime.getTime() + config.REAUTH_WINDOW_MS).toISOString(),
      });
    },
  );

  // 8. POST /api/v1/auth/password/change
  typedApp.post(
    '/api/v1/auth/password/change',
    {
      preHandler: [
        requireAuthenticated,
        requireFreshReauthentication(config.REAUTH_WINDOW_MS, now),
      ],
      schema: {
        body: changePasswordRequestSchema,
        response: {
          200: changePasswordResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const principal = request.principal!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      const newPasswordHash = await hashPassword(request.body.newPassword);

      if (testHooks?.onBeforeSessionTransaction) {
        await testHooks.onBeforeSessionTransaction({
          flow: 'password_change',
          userId: principal.userId,
        });
      }

      const { session: newSession, rawToken } = await db.transaction(async (tx) => {
        // Lock the user row FOR UPDATE and verify the user is still active AND the calling
        // verified session still exists before overwriting the password or rotating sessions.
        const [lockedUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, principal.userId))
          .for('update');

        if (!lockedUser || !lockedUser.isActive) {
          throw AppError.unauthorized();
        }

        const [currentSession] = await tx
          .select({
            id: sessions.id,
            mfaVerifiedAt: sessions.mfaVerifiedAt,
            expiresAt: sessions.expiresAt,
          })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, principal.sessionId),
              eq(sessions.userId, principal.userId),
              eq(sessions.mfaStatus, 'verified'),
              isNull(sessions.revokedAt),
            ),
          )
          .limit(1);

        if (!currentSession || currentSession.expiresAt.getTime() <= currentTime.getTime()) {
          throw AppError.unauthorized();
        }

        const mfaSummary = await getUserMfaSummary(db, principal.userId, tx);
        if (mfaSummary.mfaRequiredByRole && currentSession.mfaVerifiedAt === null) {
          throw AppError.unauthorized();
        }

        await tx
          .update(users)
          .set({ passwordHash: newPasswordHash, updatedAt: currentTime })
          .where(eq(users.id, principal.userId));

        // Void pending email-change, reset, and set-password tokens on password change.
        const voidedTokens = await voidPendingAuthTokens(
          db,
          principal.userId,
          ['email_change', 'password_reset', 'set_password'],
          currentTime,
          tx,
        );

        const deleted = await tx
          .delete(sessions)
          .where(eq(sessions.userId, principal.userId))
          .returning({ id: sessions.id });

        // Session rotation copies mfa_verified_at verbatim and never fabricates one.
        const rotated = await createSession(
          db,
          {
            userId: principal.userId,
            mfaStatus: 'verified',
            mfaVerifiedAt: currentSession.mfaVerifiedAt,
            ipAddress: request.ip,
            userAgent,
            maxAgeMs: config.SESSION_MAX_AGE_MS,
            reauthenticatedAt: null,
            now: currentTime,
          },
          tx,
        );

        await auditService.record(
          {
            actorUserId: principal.userId,
            action: 'auth.password.changed',
            targetType: 'user',
            targetId: principal.userId,
            outcome: 'success',
            metadata: { deletedSessions: deleted.length, voidedTokens },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        if (testHooks?.onInsideSessionTransaction) {
          await testHooks.onInsideSessionTransaction({
            flow: 'password_change',
            userId: principal.userId,
          });
        }

        return rotated;
      });

      setSessionCookie(reply, rawToken, config);
      return reply.status(200).send({
        message: 'Password updated',
        csrfToken: generateCsrfToken(newSession.id, config.CSRF_SECRET),
      });
    },
  );

  // 9. POST /api/v1/auth/email/change/request
  typedApp.post(
    '/api/v1/auth/email/change/request',
    {
      preHandler: [
        requireAuthenticated,
        requireFreshReauthentication(config.REAUTH_WINDOW_MS, now),
      ],
      schema: {
        body: requestEmailChangeSchema,
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const principal = request.principal!;
      const userAgent = getUserAgent(request.headers['user-agent']);
      const newEmail = request.body.newEmail.trim().toLowerCase();

      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.reauth,
        { ip: request.ip, accountKey: principal.userId },
        currentTime,
      );

      const issuedChange = await db.transaction(async (tx) => {
        // Lock the calling user row FOR UPDATE before checking status, session validity,
        // and issuing the email_change token (lock order: users -> auth_tokens).
        const [currentUser] = await tx
          .select({ id: users.id, email: users.email, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, principal.userId))
          .for('update');

        if (!currentUser || !currentUser.isActive) {
          throw AppError.unauthorized();
        }

        const [activeSession] = await tx
          .select({ id: sessions.id, expiresAt: sessions.expiresAt })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, principal.sessionId),
              eq(sessions.userId, currentUser.id),
              eq(sessions.mfaStatus, 'verified'),
              isNull(sessions.revokedAt),
            ),
          )
          .limit(1);

        if (!activeSession || activeSession.expiresAt.getTime() <= currentTime.getTime()) {
          throw AppError.unauthorized();
        }

        if (newEmail === currentUser.email.trim().toLowerCase()) {
          throw AppError.validation('New email must be different from your current email');
        }

        const [existing] = await tx
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.email}) = ${newEmail}`)
          .limit(1);

        if (existing) {
          throw AppError.conflict('Email address is already in use');
        }

        const issued = await issueAuthToken(
          db,
          {
            userId: currentUser.id,
            purpose: 'email_change',
            pendingEmail: newEmail,
            ttlMs: AUTH_TOKEN_TTL_MS,
            now: currentTime,
          },
          tx,
        );

        await auditService.record(
          {
            actorUserId: currentUser.id,
            action: 'auth.email_change.requested',
            targetType: 'user',
            targetId: currentUser.id,
            outcome: 'success',
            metadata: { newEmail },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return {
          currentEmail: currentUser.email,
          rawToken: issued.rawToken,
        };
      });

      const verifyUrl = `${config.APP_ORIGIN}/confirm-email?token=${encodeURIComponent(issuedChange.rawToken)}`;
      await emailService.send({
        to: newEmail,
        category: 'email_change_verify',
        subject: 'Verify your new Eye Clinic ERP email address',
        text: `Confirm your new email address using this one-time link (expires in 1 hour): ${verifyUrl}`,
      });

      // Notify the current address immediately (never include the verification token).
      await emailService.send({
        to: issuedChange.currentEmail,
        category: 'email_change_requested_notice',
        subject: 'Email change requested for your Eye Clinic ERP account',
        text: `A request was made to change your Eye Clinic ERP email address to ${newEmail}. Your email address has not changed yet. If you did not make this request, change your password and contact an administrator immediately.`,
      });

      return reply.status(200).send({
        message: 'Verification link sent to your new email address.',
      });
    },
  );

  // 10. POST /api/v1/auth/email/change/confirm
  typedApp.post(
    '/api/v1/auth/email/change/confirm',
    {
      schema: {
        body: confirmEmailChangeSchema,
        response: {
          200: confirmEmailChangeResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const userAgent = getUserAgent(request.headers['user-agent']);

      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.passwordReset,
        { ip: request.ip },
        currentTime,
      );

      const tokenHash = hashToken(request.body.token);

      const { oldEmail, newEmail } = await db.transaction(async (tx) => {
        // 1. Read-only lookup of token's userId BEFORE locking auth_tokens
        //    (global lock order: roles -> staff -> branches -> users -> auth_tokens).
        const [tokenPreview] = await tx
          .select({
            id: authTokens.id,
            userId: authTokens.userId,
          })
          .from(authTokens)
          .where(
            and(
              eq(authTokens.tokenHash, tokenHash),
              eq(authTokens.purpose, 'email_change'),
              isNull(authTokens.usedAt),
              gt(authTokens.expiresAt, currentTime),
              isNotNull(authTokens.pendingEmail),
            ),
          )
          .limit(1);

        if (!tokenPreview) {
          throw AppError.validation('Invalid or expired verification token');
        }

        // 2. Lock target user FOR UPDATE BEFORE claiming auth_tokens to prevent 40P01
        //    deadlocks with deactivation or login reset and to re-verify active status.
        const [targetUser] = await tx
          .select({
            id: users.id,
            email: users.email,
            isActive: users.isActive,
          })
          .from(users)
          .where(eq(users.id, tokenPreview.userId))
          .for('update');

        if (!targetUser || !targetUser.isActive) {
          throw AppError.forbidden('Account is disabled');
        }

        // 3. Atomically claim the token under the users FOR UPDATE lock.
        const [claimed] = await tx
          .update(authTokens)
          .set({ usedAt: currentTime })
          .where(
            and(
              eq(authTokens.id, tokenPreview.id),
              eq(authTokens.tokenHash, tokenHash),
              eq(authTokens.userId, targetUser.id),
              eq(authTokens.purpose, 'email_change'),
              isNull(authTokens.usedAt),
              gt(authTokens.expiresAt, currentTime),
              isNotNull(authTokens.pendingEmail),
            ),
          )
          .returning({
            userId: authTokens.userId,
            pendingEmail: authTokens.pendingEmail,
          });

        if (!claimed || !claimed.pendingEmail) {
          throw AppError.validation('Invalid or expired verification token');
        }

        try {
          await tx
            .update(users)
            .set({ email: claimed.pendingEmail, updatedAt: currentTime })
            .where(eq(users.id, targetUser.id));
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            throw AppError.conflict('Email address is already in use');
          }
          throw error;
        }

        await auditService.record(
          {
            actorUserId: targetUser.id,
            action: 'auth.email.changed',
            targetType: 'user',
            targetId: targetUser.id,
            outcome: 'success',
            metadata: {
              oldEmail: targetUser.email,
              newEmail: claimed.pendingEmail,
            },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return { oldEmail: targetUser.email, newEmail: claimed.pendingEmail };
      });

      await emailService.send({
        to: oldEmail,
        category: 'email_change_notice',
        subject: 'Your Eye Clinic ERP email address was changed',
        text: `The email address for your Eye Clinic ERP account was changed from ${oldEmail} to ${newEmail}. If you did not make this change, contact an administrator immediately.`,
      });

      return reply.status(200).send({
        email: newEmail,
        message: 'Email address updated.',
      });
    },
  );
};
