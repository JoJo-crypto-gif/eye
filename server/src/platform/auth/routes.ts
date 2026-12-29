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
};

export const authRoutesPlugin: FastifyPluginAsync<AuthRoutesOptions> = async (app, options) => {
  const { db, config, auditService, rateLimiter, emailService } = options;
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

      await rateLimiter.assertNotLimited(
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
        await rateLimiter.recordFailure(
          RATE_LIMIT_POLICIES.login,
          { ip: request.ip, accountKey: normalizedEmail },
          currentTime,
        );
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

      const mfaSummary = await getUserMfaSummary(db, user.id);
      const hasEnrolledMfa = mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0;

      const mfaStatus: SessionMfaStatus = hasEnrolledMfa
        ? 'pending_challenge'
        : mfaSummary.mfaRequiredByRole
          ? 'pending_setup'
          : 'verified';

      const { session, rawToken } = await createSession(db, {
        userId: user.id,
        mfaStatus,
        ipAddress: request.ip,
        userAgent,
        maxAgeMs: config.SESSION_MAX_AGE_MS,
        now: currentTime,
      });

      if (mfaStatus === 'verified') {
        await db
          .update(users)
          .set({ lastLoginAt: currentTime, updatedAt: currentTime })
          .where(eq(users.id, user.id));
      }

      await auditService.record({
        actorUserId: user.id,
        action: mfaStatus === 'verified' ? 'auth.login.succeeded' : 'auth.login.mfa_required',
        targetType: 'user',
        targetId: user.id,
        outcome: 'success',
        metadata: { mfaStatus },
        ipAddress: request.ip,
        userAgent,
        requestId: request.id,
      });

      setSessionCookie(reply, rawToken, config);

      const status =
        mfaStatus === 'verified'
          ? ('authenticated' as const)
          : mfaStatus === 'pending_challenge'
            ? ('mfa_challenge_required' as const)
            : ('mfa_setup_required' as const);

      return reply.status(200).send({
        status,
        user: { id: user.id, email: user.email },
        csrfToken: generateCsrfToken(session.id, config.CSRF_SECRET),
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

      await db.delete(sessions).where(eq(sessions.id, authSession.sessionId));

      await auditService.record({
        actorUserId: authSession.userId,
        action: 'auth.logout',
        targetType: 'user',
        targetId: authSession.userId,
        outcome: 'success',
        ipAddress: request.ip,
        userAgent,
        requestId: request.id,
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

      const deleted = await db
        .delete(sessions)
        .where(eq(sessions.userId, authSession.userId))
        .returning({ id: sessions.id });

      await auditService.record({
        actorUserId: authSession.userId,
        action: 'auth.logout_all',
        targetType: 'user',
        targetId: authSession.userId,
        outcome: 'success',
        metadata: { deletedSessions: deleted.length },
        ipAddress: request.ip,
        userAgent,
        requestId: request.id,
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

      const [user] = await db
        .select({
          id: users.id,
          email: users.email,
          isActive: users.isActive,
        })
        .from(users)
        .where(sql`lower(${users.email}) = ${normalizedEmail}`)
        .limit(1);

      if (user && user.isActive) {
        const issued = await issueAuthToken(db, {
          userId: user.id,
          purpose: 'password_reset',
          ttlMs: AUTH_TOKEN_TTL_MS,
          now: currentTime,
        });

        const resetUrl = `${config.APP_ORIGIN}/reset-password?token=${encodeURIComponent(issued.rawToken)}`;
        await emailService.send({
          to: user.email,
          category: 'password_reset',
          subject: 'Reset your Eye Clinic ERP password',
          text: `Use this one-time link to reset your password (expires in 1 hour): ${resetUrl}`,
        });

        await auditService.record({
          actorUserId: user.id,
          action: 'auth.password_reset.requested',
          targetType: 'user',
          targetId: user.id,
          outcome: 'success',
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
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
        const [claimed] = await tx
          .update(authTokens)
          .set({ usedAt: currentTime })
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
          .returning({
            id: authTokens.id,
            userId: authTokens.userId,
            purpose: authTokens.purpose,
          });

        if (!claimed) {
          throw AppError.validation('Invalid or expired token');
        }

        const [targetUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, claimed.userId))
          .limit(1);

        if (!targetUser || !targetUser.isActive) {
          throw AppError.forbidden('Account is disabled');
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

      await rateLimiter.assertNotLimited(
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
        await rateLimiter.recordFailure(
          RATE_LIMIT_POLICIES.reauth,
          { ip: request.ip, accountKey: principal.userId },
          currentTime,
        );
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
        await rateLimiter.recordFailure(
          RATE_LIMIT_POLICIES.reauth,
          { ip: request.ip, accountKey: principal.userId },
          currentTime,
        );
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

      const mfaSummary = await getUserMfaSummary(db, user.id);
      const hasMfaEnabled = mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0;
      let secondFactorUsed: 'none' | 'totp' | 'recovery_code' = 'none';

      if (hasMfaEnabled) {
        if (request.body.totpCode && mfaSummary.totpRow && mfaSummary.totpRow.verifiedAt !== null) {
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
            await rateLimiter.recordFailure(
              RATE_LIMIT_POLICIES.reauth,
              { ip: request.ip, accountKey: principal.userId },
              currentTime,
            );
            await auditService.record({
              actorUserId: principal.userId,
              action: 'auth.reauth.failed',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'failure',
              metadata: { reason: 'invalid_totp' },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized('Invalid second factor');
          }

          const updatedTotp = await db
            .update(userTotp)
            .set({ lastUsedStep: verification.timeStep, updatedAt: currentTime })
            .where(
              and(
                eq(userTotp.userId, user.id),
                or(
                  isNull(userTotp.lastUsedStep),
                  lt(userTotp.lastUsedStep, verification.timeStep),
                ),
              ),
            )
            .returning({ userId: userTotp.userId });

          if (updatedTotp.length === 0) {
            await rateLimiter.recordFailure(
              RATE_LIMIT_POLICIES.reauth,
              { ip: request.ip, accountKey: principal.userId },
              currentTime,
            );
            await auditService.record({
              actorUserId: principal.userId,
              action: 'auth.reauth.failed',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'failure',
              metadata: { reason: 'reused_totp' },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized('Invalid second factor');
          }

          secondFactorUsed = 'totp';
        } else if (request.body.recoveryCode) {
          let codeHash: string;
          try {
            codeHash = hashRecoveryCode(request.body.recoveryCode);
          } catch {
            await rateLimiter.recordFailure(
              RATE_LIMIT_POLICIES.reauth,
              { ip: request.ip, accountKey: principal.userId },
              currentTime,
            );
            await auditService.record({
              actorUserId: principal.userId,
              action: 'auth.reauth.failed',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'failure',
              metadata: { reason: 'invalid_recovery_code_format' },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized('Invalid second factor');
          }

          const claimedCode = await db
            .update(userRecoveryCodes)
            .set({ usedAt: currentTime })
            .where(
              and(
                eq(userRecoveryCodes.userId, user.id),
                eq(userRecoveryCodes.codeHash, codeHash),
                isNull(userRecoveryCodes.usedAt),
              ),
            )
            .returning({ id: userRecoveryCodes.id });

          if (claimedCode.length === 0) {
            await rateLimiter.recordFailure(
              RATE_LIMIT_POLICIES.reauth,
              { ip: request.ip, accountKey: principal.userId },
              currentTime,
            );
            await auditService.record({
              actorUserId: principal.userId,
              action: 'auth.reauth.failed',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'failure',
              metadata: { reason: 'invalid_recovery_code' },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized('Invalid second factor');
          }

          secondFactorUsed = 'recovery_code';
        } else {
          await rateLimiter.recordFailure(
            RATE_LIMIT_POLICIES.reauth,
            { ip: request.ip, accountKey: principal.userId },
            currentTime,
          );
          await auditService.record({
            actorUserId: principal.userId,
            action: 'auth.reauth.failed',
            targetType: 'user',
            targetId: principal.userId,
            outcome: 'failure',
            metadata: { reason: 'mfa_required' },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          });
          throw AppError.forbidden('Second factor required for re-authentication');
        }
      }

      await db
        .update(sessions)
        .set({ reauthenticatedAt: currentTime, updatedAt: currentTime })
        .where(eq(sessions.id, principal.sessionId));

      await auditService.record({
        actorUserId: principal.userId,
        action: 'auth.reauth.succeeded',
        targetType: 'user',
        targetId: principal.userId,
        outcome: 'success',
        metadata: { secondFactorUsed },
        ipAddress: request.ip,
        userAgent,
        requestId: request.id,
      });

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

      const { session: newSession, rawToken } = await db.transaction(async (tx) => {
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

        const rotated = await createSession(
          db,
          {
            userId: principal.userId,
            mfaStatus: 'verified',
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

      const [currentUser] = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, principal.userId))
        .limit(1);

      if (!currentUser) {
        throw AppError.unauthorized();
      }

      if (newEmail === currentUser.email.toLowerCase()) {
        throw AppError.validation('New email must be different from your current email');
      }

      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${newEmail}`)
        .limit(1);

      if (existing) {
        throw AppError.conflict('Email address is already in use');
      }

      const issued = await issueAuthToken(db, {
        userId: currentUser.id,
        purpose: 'email_change',
        pendingEmail: newEmail,
        ttlMs: AUTH_TOKEN_TTL_MS,
        now: currentTime,
      });

      const verifyUrl = `${config.APP_ORIGIN}/confirm-email?token=${encodeURIComponent(issued.rawToken)}`;
      await emailService.send({
        to: newEmail,
        category: 'email_change_verify',
        subject: 'Verify your new Eye Clinic ERP email address',
        text: `Confirm your new email address using this one-time link (expires in 1 hour): ${verifyUrl}`,
      });

      // Notify the current address immediately (never include the verification token).
      await emailService.send({
        to: currentUser.email,
        category: 'email_change_requested_notice',
        subject: 'Email change requested for your Eye Clinic ERP account',
        text: `A request was made to change your Eye Clinic ERP email address to ${newEmail}. Your email address has not changed yet. If you did not make this request, change your password and contact an administrator immediately.`,
      });

      await auditService.record({
        actorUserId: currentUser.id,
        action: 'auth.email_change.requested',
        targetType: 'user',
        targetId: currentUser.id,
        outcome: 'success',
        metadata: { newEmail },
        ipAddress: request.ip,
        userAgent,
        requestId: request.id,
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
        const [claimed] = await tx
          .update(authTokens)
          .set({ usedAt: currentTime })
          .where(
            and(
              eq(authTokens.tokenHash, tokenHash),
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

        const [targetUser] = await tx
          .select({
            id: users.id,
            email: users.email,
            isActive: users.isActive,
          })
          .from(users)
          .where(eq(users.id, claimed.userId))
          .limit(1);

        if (!targetUser || !targetUser.isActive) {
          throw AppError.forbidden('Account is disabled');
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
