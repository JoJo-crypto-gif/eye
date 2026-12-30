import {
  adminResetMfaRequestSchema,
  adminResetMfaResponseSchema,
  loginResponseSchema,
  mfaVerifyRequestSchema,
  okMessageResponseSchema,
  passkeyListResponseSchema,
  passkeyOptionsResponseSchema,
  passkeyRegisterVerifyRequestSchema,
  passkeyRegisterVerifyResponseSchema,
  passkeyVerifyRequestSchema,
  reauthenticateResponseSchema,
  recoveryCodesRegenerateResponseSchema,
  recoveryCodesStatusResponseSchema,
  totpConfirmRequestSchema,
  totpConfirmResponseSchema,
  totpSetupResponseSchema,
} from '@eye-clinic/shared';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, count, eq, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuditService } from '../audit/index.js';
import type { AppConfig } from '../config/index.js';
import {
  sessions,
  userPasskeys,
  userRecoveryCodes,
  users,
  userTotp,
  webauthnChallenges,
  type PlatformDb,
} from '../db/index.js';
import { AppError } from '../http/errors.js';
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
} from './crypto.js';
import { generateCsrfToken } from './csrf.js';
import {
  requireAuthenticated,
  requireFreshReauthentication,
  requireGlobalAdmin,
  requireMfaSetupAllowed,
  requirePendingChallengeSession,
} from './guards.js';
import { ensureRecoveryCodesIfEmpty, getUserMfaSummary } from './mfa-helpers.js';
import {
  claimWebAuthnChallenge,
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  extractChallengeFromClientDataJSON,
  storeWebAuthnChallenge,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from './passkeys.js';
import { RATE_LIMIT_POLICIES, type RateLimiter } from './rate-limit.js';
import { createSession, setSessionCookie } from './sessions.js';
import { buildTotpUri, generateTotpSecret, verifyTotpCode } from './totp.js';
import type { AuthTransactionTestHooks } from './types.js';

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

function extractClientDataJson(response: Record<string, unknown>): string | undefined {
  const inner = response.response;
  if (typeof inner === 'object' && inner !== null && 'clientDataJSON' in inner) {
    const value = (inner as { clientDataJSON?: unknown }).clientDataJSON;
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

function extractCredentialId(response: Record<string, unknown>): string | null {
  return typeof response.id === 'string' && response.id.length > 0 ? response.id : null;
}

const passkeyIdParamsSchema = z.object({
  passkeyId: z.string().uuid(),
});

export type MfaRoutesOptions = {
  db: PlatformDb;
  config: AppConfig;
  auditService: AuditService;
  rateLimiter: RateLimiter;
  allowedOrigins: readonly string[];
  now?: () => Date;
  testHooks?: AuthTransactionTestHooks;
};

const PENDING_SETUP_ALREADY_ENROLLED_MESSAGE =
  'MFA is already configured; sign in again to complete MFA verification';

export const mfaRoutesPlugin: FastifyPluginAsync<MfaRoutesOptions> = async (app, options) => {
  const { db, config, auditService, rateLimiter, allowedOrigins, testHooks } = options;
  const now = options.now ?? (() => new Date());
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // ── TOTP ────────────────────────────────────────────────────────────────────

  typedApp.post(
    '/api/v1/auth/mfa/totp/setup',
    {
      preHandler: requireMfaSetupAllowed(config.REAUTH_WINDOW_MS, now),
      schema: {
        response: {
          200: totpSetupResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');

      const secret = generateTotpSecret();
      const secretEncrypted = encryptSecret(secret, config.MFA_ENCRYPTION_KEY);

      const user = await db.transaction(async (tx) => {
        const [lockedUser] = await tx
          .select({ id: users.id, email: users.email, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, authSession.userId))
          .for('update');

        if (!lockedUser || !lockedUser.isActive) {
          throw AppError.unauthorized();
        }

        const mfaSummary = await getUserMfaSummary(db, lockedUser.id, tx);
        if (
          authSession.mfaStatus === 'pending_setup' &&
          (mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0)
        ) {
          throw AppError.forbidden(PENDING_SETUP_ALREADY_ENROLLED_MESSAGE);
        }

        if (mfaSummary.totpEnabled) {
          throw AppError.conflict('TOTP is already enabled');
        }

        await tx
          .insert(userTotp)
          .values({
            userId: lockedUser.id,
            secretEncrypted,
            verifiedAt: null,
            lastUsedStep: null,
            createdAt: currentTime,
            updatedAt: currentTime,
          })
          .onConflictDoUpdate({
            target: userTotp.userId,
            set: {
              secretEncrypted,
              verifiedAt: null,
              lastUsedStep: null,
              updatedAt: currentTime,
            },
            setWhere: isNull(userTotp.verifiedAt),
          });

        await auditService.record(
          {
            actorUserId: lockedUser.id,
            action: 'auth.mfa.totp_setup_started',
            targetType: 'user',
            targetId: lockedUser.id,
            outcome: 'success',
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return lockedUser;
      });

      const otpauthUri = buildTotpUri({
        issuer: config.WEBAUTHN_RP_NAME,
        email: user.email,
        secret,
      });

      return reply.status(200).send({ secret, otpauthUri });
    },
  );

  typedApp.post(
    '/api/v1/auth/mfa/totp/confirm',
    {
      preHandler: requireMfaSetupAllowed(config.REAUTH_WINDOW_MS, now),
      schema: {
        body: totpConfirmRequestSchema,
        response: {
          200: totpConfirmResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.mfa,
        { ip: request.ip, accountKey: authSession.userId },
        currentTime,
      );

      if (authSession.mfaStatus === 'pending_setup') {
        const preSummary = await getUserMfaSummary(db, authSession.userId);
        if (preSummary.totpEnabled || preSummary.passkeyCount > 0) {
          throw AppError.forbidden(PENDING_SETUP_ALREADY_ENROLLED_MESSAGE);
        }
      }

      const [totpRow] = await db
        .select({
          secretEncrypted: userTotp.secretEncrypted,
          verifiedAt: userTotp.verifiedAt,
        })
        .from(userTotp)
        .where(eq(userTotp.userId, authSession.userId))
        .limit(1);

      if (!totpRow) {
        throw AppError.validation('No TOTP setup in progress');
      }

      if (totpRow.verifiedAt !== null) {
        throw AppError.conflict('TOTP is already enabled');
      }

      const secret = decryptSecret(totpRow.secretEncrypted, config.MFA_ENCRYPTION_KEY);
      const verification = await verifyTotpCode({
        token: request.body.code,
        secret,
        nowMs: currentTime.getTime(),
      });

      if (!verification.valid) {
        await auditService.record({
          actorUserId: authSession.userId,
          action: 'auth.mfa.totp_confirm_failed',
          targetType: 'user',
          targetId: authSession.userId,
          outcome: 'failure',
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Invalid TOTP code');
      }

      const result = await db.transaction(async (tx) => {
        const [lockedUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, authSession.userId))
          .for('update');

        if (!lockedUser || !lockedUser.isActive) {
          throw AppError.unauthorized();
        }

        const mfaSummary = await getUserMfaSummary(db, authSession.userId, tx);
        const hadAnyMfaBefore = mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0;

        if (authSession.mfaStatus === 'pending_setup' && hadAnyMfaBefore) {
          throw AppError.forbidden(PENDING_SETUP_ALREADY_ENROLLED_MESSAGE);
        }

        const [stillActiveSession] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, authSession.sessionId),
              eq(sessions.userId, authSession.userId),
              eq(sessions.mfaStatus, authSession.mfaStatus),
              isNull(sessions.revokedAt),
            ),
          )
          .limit(1);

        if (!stillActiveSession) {
          throw AppError.unauthorized();
        }

        const updatedTotp = await tx
          .update(userTotp)
          .set({
            verifiedAt: currentTime,
            lastUsedStep: verification.timeStep,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(userTotp.userId, authSession.userId),
              isNull(userTotp.verifiedAt),
              eq(userTotp.secretEncrypted, totpRow.secretEncrypted),
            ),
          )
          .returning({ userId: userTotp.userId });

        if (updatedTotp.length === 0) {
          throw AppError.conflict('TOTP setup changed or is already enabled');
        }

        const recoveryCodes = await ensureRecoveryCodesIfEmpty(tx, authSession.userId, currentTime);

        let rotatedSession: { sessionId: string; rawToken: string } | null = null;
        let deletedOtherSessions = 0;

        if (authSession.mfaStatus === 'pending_setup') {
          // First enrollment from pending_setup: revoke all sessions (including any other
          // pending_setup sessions) and rotate to a fresh verified session.
          const deletedRows = await tx
            .delete(sessions)
            .where(eq(sessions.userId, authSession.userId))
            .returning({ id: sessions.id });
          deletedOtherSessions = Math.max(0, deletedRows.length - 1);

          const created = await createSession(
            db,
            {
              userId: authSession.userId,
              mfaStatus: 'verified',
              mfaVerifiedAt: currentTime,
              ipAddress: request.ip,
              userAgent,
              maxAgeMs: config.SESSION_MAX_AGE_MS,
              reauthenticatedAt: currentTime,
              now: currentTime,
            },
            tx,
          );
          await tx
            .update(users)
            .set({ lastLoginAt: currentTime, updatedAt: currentTime })
            .where(eq(users.id, authSession.userId));
          rotatedSession = { sessionId: created.session.id, rawToken: created.rawToken };
        } else {
          // Verified session just proved a live TOTP code; mark mfa_verified_at on this session.
          await tx
            .update(sessions)
            .set({ mfaVerifiedAt: currentTime, updatedAt: currentTime })
            .where(eq(sessions.id, authSession.sessionId));

          if (!hadAnyMfaBefore) {
            // Verified user's first MFA enrollment: terminate all other pre-MFA sessions.
            const deletedRows = await tx
              .delete(sessions)
              .where(
                and(
                  eq(sessions.userId, authSession.userId),
                  ne(sessions.id, authSession.sessionId),
                ),
              )
              .returning({ id: sessions.id });
            deletedOtherSessions = deletedRows.length;
          }
        }

        await auditService.record(
          {
            actorUserId: authSession.userId,
            action: 'auth.mfa.totp_enabled',
            targetType: 'user',
            targetId: authSession.userId,
            outcome: 'success',
            metadata: {
              sessionRotated: rotatedSession !== null,
              deletedOtherSessions,
              backupCodesGenerated: recoveryCodes?.length ?? 0,
            },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return { recoveryCodes, rotatedSession };
      });

      await reservation.release();

      if (result.rotatedSession) {
        setSessionCookie(reply, result.rotatedSession.rawToken, config);
        return reply.status(200).send({
          enabled: true,
          recoveryCodes: result.recoveryCodes,
          csrfToken: generateCsrfToken(result.rotatedSession.sessionId, config.CSRF_SECRET),
        });
      }

      return reply.status(200).send({
        enabled: true,
        recoveryCodes: result.recoveryCodes,
      });
    },
  );

  typedApp.post(
    '/api/v1/auth/mfa/totp/disable',
    {
      preHandler: [
        requireAuthenticated,
        requireFreshReauthentication(config.REAUTH_WINDOW_MS, now),
      ],
      schema: {
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      await db.transaction(async (tx) => {
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, principal.userId))
          .for('update');

        const mfaSummary = await getUserMfaSummary(db, principal.userId, tx);
        if (!mfaSummary.totpEnabled) {
          throw AppError.notFound('TOTP is not enabled');
        }

        if (mfaSummary.mfaRequiredByRole && mfaSummary.passkeyCount === 0) {
          throw AppError.conflict(
            'Your role requires MFA. Register another factor before disabling TOTP.',
          );
        }

        await tx.delete(userTotp).where(eq(userTotp.userId, principal.userId));
        if (mfaSummary.passkeyCount === 0) {
          await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, principal.userId));
        }

        await auditService.record(
          {
            actorUserId: principal.userId,
            action: 'auth.mfa.totp_disabled',
            targetType: 'user',
            targetId: principal.userId,
            outcome: 'success',
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );
      });

      return reply.status(200).send({ message: 'TOTP disabled' });
    },
  );

  // ── Recovery codes ──────────────────────────────────────────────────────────

  typedApp.get(
    '/api/v1/auth/mfa/recovery-codes/status',
    {
      preHandler: requireAuthenticated,
      schema: {
        response: {
          200: recoveryCodesStatusResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal!;
      const [row] = await db
        .select({ total: count() })
        .from(userRecoveryCodes)
        .where(
          and(eq(userRecoveryCodes.userId, principal.userId), isNull(userRecoveryCodes.usedAt)),
        );

      return reply.status(200).send({ remainingCount: Number(row?.total ?? 0) });
    },
  );

  typedApp.post(
    '/api/v1/auth/mfa/recovery-codes/regenerate',
    {
      preHandler: [
        requireAuthenticated,
        requireFreshReauthentication(config.REAUTH_WINDOW_MS, now),
      ],
      schema: {
        response: {
          200: recoveryCodesRegenerateResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const principal = request.principal!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');

      const mfaSummary = await getUserMfaSummary(db, principal.userId);
      if (!mfaSummary.totpEnabled && mfaSummary.passkeyCount === 0) {
        throw AppError.validation('Enable TOTP or register a passkey before generating recovery codes');
      }

      const generated = generateRecoveryCodes(10);

      await db.transaction(async (tx) => {
        await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, principal.userId));
        await tx.insert(userRecoveryCodes).values(
          generated.map((entry) => ({
            userId: principal.userId,
            codeHash: entry.hash,
            createdAt: currentTime,
          })),
        );

        await auditService.record(
          {
            actorUserId: principal.userId,
            action: 'auth.mfa.recovery_codes_regenerated',
            targetType: 'user',
            targetId: principal.userId,
            outcome: 'success',
            metadata: { count: generated.length },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );
      });

      return reply.status(200).send({ recoveryCodes: generated.map((entry) => entry.code) });
    },
  );

  // ── MFA challenge (TOTP / recovery code) with session rotation ──────────────

  typedApp.post(
    '/api/v1/auth/mfa/verify',
    {
      preHandler: requirePendingChallengeSession,
      schema: {
        body: mfaVerifyRequestSchema,
        response: {
          200: loginResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.mfa,
        { ip: request.ip, accountKey: authSession.userId },
        currentTime,
      );

      const failChallenge = async (reason: string): Promise<never> => {
        await auditService.record({
          actorUserId: authSession.userId,
          action: 'auth.mfa.challenge_failed',
          targetType: 'user',
          targetId: authSession.userId,
          outcome: 'failure',
          metadata: { method: request.body.method, reason },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Invalid MFA code');
      };

      let recoveryCodeHash: string | null = null;
      if (request.body.method === 'recovery_code') {
        try {
          recoveryCodeHash = hashRecoveryCode(request.body.code);
        } catch {
          return failChallenge('invalid_recovery_code_format');
        }
      }

      if (testHooks?.onBeforeSessionTransaction) {
        await testHooks.onBeforeSessionTransaction({
          flow: 'mfa_verify',
          userId: authSession.userId,
        });
      }

      class MfaVerifyRollback extends Error {
        readonly reason: string;
        readonly sessionRevoked: boolean;
        constructor(reason: string, sessionRevoked = false) {
          super(reason);
          this.reason = reason;
          this.sessionRevoked = sessionRevoked;
        }
      }

      let txResult: {
        userId: string;
        email: string;
        session: typeof sessions.$inferSelect;
        rawToken: string;
      };
      try {
        // Lock the user row FOR SHARE, re-check user is active, verify/consume the second factor,
        // and atomically consume the live pending_challenge session inside one transaction so
        // deactivation, password reset, login reset, MFA reset, or logout-all cannot be raced.
        txResult = await db.transaction(async (tx) => {
          const [currentUser] = await tx
            .select({ id: users.id, email: users.email, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, authSession.userId))
            .for('share');

          if (!currentUser || !currentUser.isActive) {
            throw new MfaVerifyRollback('account_unavailable');
          }

          if (request.body.method === 'totp') {
            const [totpRow] = await tx
              .select({
                secretEncrypted: userTotp.secretEncrypted,
                verifiedAt: userTotp.verifiedAt,
                lastUsedStep: userTotp.lastUsedStep,
              })
              .from(userTotp)
              .where(eq(userTotp.userId, currentUser.id))
              .limit(1);

            if (!totpRow || totpRow.verifiedAt === null) {
              throw new MfaVerifyRollback('totp_not_enabled');
            }

            const secret = decryptSecret(totpRow.secretEncrypted, config.MFA_ENCRYPTION_KEY);
            const verification = await verifyTotpCode({
              token: request.body.code,
              secret,
              afterTimeStep: totpRow.lastUsedStep,
              nowMs: currentTime.getTime(),
            });

            if (!verification.valid) {
              throw new MfaVerifyRollback('invalid_totp');
            }

            const updatedTotp = await tx
              .update(userTotp)
              .set({ lastUsedStep: verification.timeStep, updatedAt: currentTime })
              .where(
                and(
                  eq(userTotp.userId, currentUser.id),
                  isNotNull(userTotp.verifiedAt),
                  eq(userTotp.secretEncrypted, totpRow.secretEncrypted),
                  or(
                    isNull(userTotp.lastUsedStep),
                    lt(userTotp.lastUsedStep, verification.timeStep),
                  ),
                ),
              )
              .returning({ userId: userTotp.userId });

            if (updatedTotp.length === 0) {
              throw new MfaVerifyRollback('reused_totp');
            }
          } else {
            const claimed = await tx
              .update(userRecoveryCodes)
              .set({ usedAt: currentTime })
              .where(
                and(
                  eq(userRecoveryCodes.userId, currentUser.id),
                  eq(userRecoveryCodes.codeHash, recoveryCodeHash!),
                  isNull(userRecoveryCodes.usedAt),
                ),
              )
              .returning({ id: userRecoveryCodes.id });

            if (claimed.length === 0) {
              throw new MfaVerifyRollback('invalid_recovery_code');
            }
          }

          // Atomically claim the pending_challenge session; if it was already revoked/deleted,
          // throw to roll back any TOTP step / recovery-code claim and create zero sessions.
          const deletedPending = await tx
            .delete(sessions)
            .where(
              and(
                eq(sessions.id, authSession.sessionId),
                eq(sessions.userId, currentUser.id),
                eq(sessions.mfaStatus, 'pending_challenge'),
                isNull(sessions.revokedAt),
              ),
            )
            .returning({ id: sessions.id });

          if (deletedPending.length === 0) {
            throw new MfaVerifyRollback('session_revoked', true);
          }

          const rotated = await createSession(
            db,
            {
              userId: currentUser.id,
              mfaStatus: 'verified',
              mfaVerifiedAt: currentTime,
              ipAddress: request.ip,
              userAgent,
              maxAgeMs: config.SESSION_MAX_AGE_MS,
              reauthenticatedAt: currentTime,
              now: currentTime,
            },
            tx,
          );

          await auditService.record(
            {
              actorUserId: currentUser.id,
              action: 'auth.mfa.challenge_succeeded',
              targetType: 'user',
              targetId: currentUser.id,
              outcome: 'success',
              metadata: { method: request.body.method, sessionRotated: true },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            },
            tx,
          );

          if (testHooks?.onInsideSessionTransaction) {
            await testHooks.onInsideSessionTransaction({
              flow: 'mfa_verify',
              userId: currentUser.id,
            });
          }

          return {
            userId: currentUser.id,
            email: currentUser.email,
            session: rotated.session,
            rawToken: rotated.rawToken,
          };
        });
      } catch (err) {
        if (err instanceof MfaVerifyRollback) {
          if (err.sessionRevoked) {
            await auditService.record({
              actorUserId: authSession.userId,
              action: 'auth.mfa.challenge_failed',
              targetType: 'user',
              targetId: authSession.userId,
              outcome: 'failure',
              metadata: { method: request.body.method, reason: err.reason },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized();
          }
          return failChallenge(err.reason);
        }
        throw err;
      }

      // Update lastLoginAt outside FOR SHARE transaction to avoid FOR SHARE -> UPDATE deadlocks.
      await db
        .update(users)
        .set({ lastLoginAt: currentTime, updatedAt: currentTime })
        .where(and(eq(users.id, txResult.userId), eq(users.isActive, true)));

      await reservation.release();
      setSessionCookie(reply, txResult.rawToken, config);
      return reply.status(200).send({
        status: 'authenticated',
        user: { id: txResult.userId, email: txResult.email },
        csrfToken: generateCsrfToken(txResult.session.id, config.CSRF_SECRET),
      });
    },
  );

  // ── Passkeys (registration, listing, deletion) ──────────────────────────────

  typedApp.get(
    '/api/v1/auth/passkeys',
    {
      preHandler: requireAuthenticated,
      schema: {
        response: {
          200: passkeyListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal!;
      const rows = await db
        .select({
          id: userPasskeys.id,
          label: userPasskeys.label,
          deviceType: userPasskeys.deviceType,
          backedUp: userPasskeys.backedUp,
          createdAt: userPasskeys.createdAt,
          lastUsedAt: userPasskeys.lastUsedAt,
        })
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, principal.userId));

      return reply.status(200).send({
        passkeys: rows.map((row) => ({
          id: row.id,
          label: row.label,
          deviceType: row.deviceType,
          backedUp: row.backedUp,
          createdAt: row.createdAt.toISOString(),
          lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
        })),
      });
    },
  );

  typedApp.post(
    '/api/v1/auth/passkeys/register/options',
    {
      preHandler: requireMfaSetupAllowed(config.REAUTH_WINDOW_MS, now),
      schema: {
        response: {
          200: passkeyOptionsResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;

      const [user] = await db
        .select({ id: users.id, email: users.email, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, authSession.userId))
        .limit(1);

      if (!user || !user.isActive) {
        throw AppError.unauthorized();
      }

      if (authSession.mfaStatus === 'pending_setup') {
        const mfaSummary = await getUserMfaSummary(db, user.id);
        if (mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0) {
          throw AppError.forbidden(PENDING_SETUP_ALREADY_ENROLLED_MESSAGE);
        }
      }

      const existing = await db
        .select({
          credentialId: userPasskeys.credentialId,
          transports: userPasskeys.transports,
        })
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, user.id));

      const regOptions = await createPasskeyRegistrationOptions({
        config,
        userId: user.id,
        email: user.email,
        existingCredentials: existing,
      });

      await storeWebAuthnChallenge(db, {
        userId: user.id,
        challenge: regOptions.challenge,
        purpose: 'register',
        now: currentTime,
      });

      return reply.status(200).send({
        options: regOptions as unknown as Record<string, unknown>,
      });
    },
  );

  typedApp.post(
    '/api/v1/auth/passkeys/register/verify',
    {
      preHandler: requireMfaSetupAllowed(config.REAUTH_WINDOW_MS, now),
      schema: {
        body: passkeyRegisterVerifyRequestSchema,
        response: {
          200: passkeyRegisterVerifyResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.mfa,
        { ip: request.ip, accountKey: authSession.userId },
        currentTime,
      );

      if (authSession.mfaStatus === 'pending_setup') {
        const preSummary = await getUserMfaSummary(db, authSession.userId);
        if (preSummary.totpEnabled || preSummary.passkeyCount > 0) {
          throw AppError.forbidden(PENDING_SETUP_ALREADY_ENROLLED_MESSAGE);
        }
      }

      const challenge = extractChallengeFromClientDataJSON(
        extractClientDataJson(request.body.response),
      );
      if (!challenge) {
        throw AppError.validation('Invalid passkey registration response');
      }

      const claimedChallenge = await claimWebAuthnChallenge(db, {
        challenge,
        purpose: 'register',
        userId: authSession.userId,
        now: currentTime,
      });

      if (!claimedChallenge) {
        throw AppError.validation('Invalid or expired WebAuthn challenge');
      }

      const verified = await verifyPasskeyRegistration({
        config,
        expectedOrigins: allowedOrigins,
        expectedChallenge: claimedChallenge.challenge,
        response: request.body.response as unknown as RegistrationResponseJSON,
      });

      if (!verified) {
        await auditService.record({
          actorUserId: authSession.userId,
          action: 'auth.mfa.passkey_register_failed',
          targetType: 'user',
          targetId: authSession.userId,
          outcome: 'failure',
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Passkey verification failed (user verification required)');
      }

      const result = await db.transaction(async (tx) => {
        const [lockedUser] = await tx
          .select({ id: users.id, isActive: users.isActive })
          .from(users)
          .where(eq(users.id, authSession.userId))
          .for('update');

        if (!lockedUser || !lockedUser.isActive) {
          throw AppError.unauthorized();
        }

        const mfaSummary = await getUserMfaSummary(db, authSession.userId, tx);
        const hadAnyMfaBefore = mfaSummary.totpEnabled || mfaSummary.passkeyCount > 0;

        if (authSession.mfaStatus === 'pending_setup' && hadAnyMfaBefore) {
          throw AppError.forbidden(PENDING_SETUP_ALREADY_ENROLLED_MESSAGE);
        }

        const [stillActiveSession] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, authSession.sessionId),
              eq(sessions.userId, authSession.userId),
              eq(sessions.mfaStatus, authSession.mfaStatus),
              isNull(sessions.revokedAt),
            ),
          )
          .limit(1);

        if (!stillActiveSession) {
          throw AppError.unauthorized();
        }

        let inserted: typeof userPasskeys.$inferSelect | undefined;
        try {
          const rows = await tx
            .insert(userPasskeys)
            .values({
              userId: authSession.userId,
              credentialId: verified.credentialId,
              publicKey: verified.publicKeyBase64Url,
              counter: verified.counter,
              transports: verified.transports,
              deviceType: verified.deviceType,
              backedUp: verified.backedUp,
              label: request.body.label,
              createdAt: currentTime,
              updatedAt: currentTime,
            })
            .returning();
          inserted = rows[0];
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            throw AppError.conflict('This passkey is already registered');
          }
          throw error;
        }

        if (!inserted) {
          throw new Error('Failed to save passkey');
        }

        const recoveryCodes = await ensureRecoveryCodesIfEmpty(tx, authSession.userId, currentTime);

        let rotatedSession: { sessionId: string; rawToken: string } | null = null;
        let deletedOtherSessions = 0;

        if (authSession.mfaStatus === 'pending_setup') {
          // First enrollment from pending_setup: revoke all sessions (including any other
          // pending_setup sessions) and rotate to a fresh verified session.
          const deletedRows = await tx
            .delete(sessions)
            .where(eq(sessions.userId, authSession.userId))
            .returning({ id: sessions.id });
          deletedOtherSessions = Math.max(0, deletedRows.length - 1);

          const created = await createSession(
            db,
            {
              userId: authSession.userId,
              mfaStatus: 'verified',
              mfaVerifiedAt: currentTime,
              ipAddress: request.ip,
              userAgent,
              maxAgeMs: config.SESSION_MAX_AGE_MS,
              reauthenticatedAt: currentTime,
              now: currentTime,
            },
            tx,
          );
          await tx
            .update(users)
            .set({ lastLoginAt: currentTime, updatedAt: currentTime })
            .where(eq(users.id, authSession.userId));
          rotatedSession = { sessionId: created.session.id, rawToken: created.rawToken };
        } else {
          // Verified session just registered a user-verified passkey; mark mfa_verified_at on this session.
          await tx
            .update(sessions)
            .set({ mfaVerifiedAt: currentTime, updatedAt: currentTime })
            .where(eq(sessions.id, authSession.sessionId));

          if (!hadAnyMfaBefore) {
            // Verified user's first MFA enrollment: terminate all other pre-MFA sessions.
            const deletedRows = await tx
              .delete(sessions)
              .where(
                and(
                  eq(sessions.userId, authSession.userId),
                  ne(sessions.id, authSession.sessionId),
                ),
              )
              .returning({ id: sessions.id });
            deletedOtherSessions = deletedRows.length;
          }
        }

        await auditService.record(
          {
            actorUserId: authSession.userId,
            action: 'auth.mfa.passkey_registered',
            targetType: 'user',
            targetId: authSession.userId,
            outcome: 'success',
            metadata: {
              passkeyId: inserted.id,
              deviceType: inserted.deviceType,
              sessionRotated: rotatedSession !== null,
              deletedOtherSessions,
            },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return { inserted, recoveryCodes, rotatedSession };
      });

      await reservation.release();

      const passkeySummary = {
        id: result.inserted.id,
        label: result.inserted.label,
        deviceType: result.inserted.deviceType,
        backedUp: result.inserted.backedUp,
        createdAt: result.inserted.createdAt.toISOString(),
        lastUsedAt: result.inserted.lastUsedAt ? result.inserted.lastUsedAt.toISOString() : null,
      };

      if (result.rotatedSession) {
        setSessionCookie(reply, result.rotatedSession.rawToken, config);
        return reply.status(200).send({
          passkey: passkeySummary,
          recoveryCodes: result.recoveryCodes,
          csrfToken: generateCsrfToken(result.rotatedSession.sessionId, config.CSRF_SECRET),
        });
      }

      return reply.status(200).send({
        passkey: passkeySummary,
        recoveryCodes: result.recoveryCodes,
      });
    },
  );

  typedApp.delete(
    '/api/v1/auth/passkeys/:passkeyId',
    {
      preHandler: [
        requireAuthenticated,
        requireFreshReauthentication(config.REAUTH_WINDOW_MS, now),
      ],
      schema: {
        params: passkeyIdParamsSchema,
        response: {
          200: okMessageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      await db.transaction(async (tx) => {
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, principal.userId))
          .for('update');

        const [passkey] = await tx
          .select({ id: userPasskeys.id })
          .from(userPasskeys)
          .where(
            and(
              eq(userPasskeys.id, request.params.passkeyId),
              eq(userPasskeys.userId, principal.userId),
            ),
          )
          .limit(1);

        if (!passkey) {
          throw AppError.notFound('Passkey not found');
        }

        const mfaSummary = await getUserMfaSummary(db, principal.userId, tx);
        if (
          mfaSummary.mfaRequiredByRole &&
          !mfaSummary.totpEnabled &&
          mfaSummary.passkeyCount <= 1
        ) {
          throw AppError.conflict(
            'Your role requires MFA. Enroll another factor before deleting your last passkey.',
          );
        }

        await tx
          .delete(userPasskeys)
          .where(
            and(
              eq(userPasskeys.id, passkey.id),
              eq(userPasskeys.userId, principal.userId),
            ),
          );

        if (!mfaSummary.totpEnabled && mfaSummary.passkeyCount <= 1) {
          await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, principal.userId));
        }

        await auditService.record(
          {
            actorUserId: principal.userId,
            action: 'auth.mfa.passkey_deleted',
            targetType: 'user',
            targetId: principal.userId,
            outcome: 'success',
            metadata: { passkeyId: passkey.id },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );
      });

      return reply.status(200).send({ message: 'Passkey deleted' });
    },
  );

  // ── Passwordless passkey login (UV required) ────────────────────────────────

  typedApp.post(
    '/api/v1/auth/passkeys/login/options',
    {
      schema: {
        response: {
          200: passkeyOptionsResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      await rateLimiter.assertNotLimited(
        RATE_LIMIT_POLICIES.login,
        { ip: request.ip },
        currentTime,
      );
      await rateLimiter.consume(
        RATE_LIMIT_POLICIES.passkeyOptions,
        { ip: request.ip },
        currentTime,
      );

      const authOptions = await createPasskeyAuthenticationOptions({ config });
      await storeWebAuthnChallenge(db, {
        userId: null,
        challenge: authOptions.challenge,
        purpose: 'authenticate_passwordless',
        now: currentTime,
      });

      return reply.status(200).send({
        options: authOptions as unknown as Record<string, unknown>,
      });
    },
  );

  typedApp.post(
    '/api/v1/auth/passkeys/login/verify',
    {
      schema: {
        body: passkeyVerifyRequestSchema,
        response: {
          200: loginResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const userAgent = getUserAgent(request.headers['user-agent']);

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.login,
        { ip: request.ip },
        currentTime,
      );

      const failLogin = async (reason: string, userId?: string | null): Promise<never> => {
        await auditService.record({
          actorUserId: userId ?? null,
          action: 'auth.login.failed',
          targetType: userId ? 'user' : null,
          targetId: userId ?? null,
          outcome: 'failure',
          metadata: { method: 'passkey', reason },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Passkey authentication failed');
      };

      const challenge = extractChallengeFromClientDataJSON(
        extractClientDataJson(request.body.response),
      );
      if (!challenge) {
        return failLogin('missing_challenge');
      }

      const claimedChallenge = await claimWebAuthnChallenge(db, {
        challenge,
        purpose: 'authenticate_passwordless',
        userId: null,
        now: currentTime,
      });

      if (!claimedChallenge) {
        return failLogin('invalid_challenge');
      }

      const credentialId = extractCredentialId(request.body.response);
      if (!credentialId) {
        return failLogin('missing_credential_id');
      }

      const [record] = await db
        .select({
          passkey: userPasskeys,
          userId: users.id,
          email: users.email,
          isActive: users.isActive,
        })
        .from(userPasskeys)
        .innerJoin(users, eq(users.id, userPasskeys.userId))
        .where(eq(userPasskeys.credentialId, credentialId))
        .limit(1);

      if (!record) {
        return failLogin('unknown_credential');
      }

      await reservation.reserveAccount(record.email);

      if (!record.isActive) {
        return failLogin('account_disabled', record.userId);
      }

      const verified = await verifyPasskeyAssertion({
        config,
        expectedOrigins: allowedOrigins,
        expectedChallenge: claimedChallenge.challenge,
        response: request.body.response as unknown as AuthenticationResponseJSON,
        storedPasskey: record.passkey,
      });

      if (!verified) {
        return failLogin('assertion_failed', record.userId);
      }

      if (testHooks?.onBeforeSessionTransaction) {
        await testHooks.onBeforeSessionTransaction({
          flow: 'passkey_login',
          userId: record.userId,
        });
      }

      // Lock the user row FOR SHARE, re-check the user is active and the passkey credential
      // still exists unchanged, read MFA status inside the transaction, and create the session.
      const passkeyLoginResult = await db.transaction(async (tx) => {
        const [currentUser] = await tx
          .select({
            id: users.id,
            email: users.email,
            isActive: users.isActive,
          })
          .from(users)
          .where(eq(users.id, record.userId))
          .for('share');

        if (!currentUser || !currentUser.isActive) {
          return { ok: false as const, reason: 'account_disabled' };
        }

        const updatedPasskeys = await tx
          .update(userPasskeys)
          .set({
            counter: verified.newCounter,
            deviceType: verified.deviceType,
            backedUp: verified.backedUp,
            lastUsedAt: currentTime,
            updatedAt: currentTime,
          })
          .where(
            and(
              eq(userPasskeys.id, record.passkey.id),
              eq(userPasskeys.userId, currentUser.id),
              eq(userPasskeys.credentialId, record.passkey.credentialId),
              eq(userPasskeys.publicKey, record.passkey.publicKey),
              eq(userPasskeys.counter, record.passkey.counter),
            ),
          )
          .returning({ id: userPasskeys.id });

        if (updatedPasskeys.length === 0) {
          return { ok: false as const, reason: 'credential_changed' };
        }

        const mfaSummary = await getUserMfaSummary(db, currentUser.id, tx);
        if (mfaSummary.passkeyCount === 0) {
          return { ok: false as const, reason: 'credential_changed' };
        }

        const created = await createSession(
          db,
          {
            userId: currentUser.id,
            mfaStatus: 'verified',
            mfaVerifiedAt: currentTime,
            ipAddress: request.ip,
            userAgent,
            maxAgeMs: config.SESSION_MAX_AGE_MS,
            reauthenticatedAt: currentTime,
            now: currentTime,
          },
          tx,
        );

        await auditService.record(
          {
            actorUserId: currentUser.id,
            action: 'auth.login.passkey_succeeded',
            targetType: 'user',
            targetId: currentUser.id,
            outcome: 'success',
            metadata: { passkeyId: record.passkey.id },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        if (testHooks?.onInsideSessionTransaction) {
          await testHooks.onInsideSessionTransaction({
            flow: 'passkey_login',
            userId: currentUser.id,
          });
        }

        return {
          ok: true as const,
          userId: currentUser.id,
          email: currentUser.email,
          session: created.session,
          rawToken: created.rawToken,
        };
      });

      if (!passkeyLoginResult.ok) {
        return failLogin(passkeyLoginResult.reason, record.userId);
      }

      // Update lastLoginAt outside the FOR SHARE transaction to prevent FOR SHARE -> UPDATE deadlocks.
      await db
        .update(users)
        .set({ lastLoginAt: currentTime, updatedAt: currentTime })
        .where(and(eq(users.id, passkeyLoginResult.userId), eq(users.isActive, true)));

      await reservation.release();
      setSessionCookie(reply, passkeyLoginResult.rawToken, config);
      return reply.status(200).send({
        status: 'authenticated',
        user: { id: passkeyLoginResult.userId, email: passkeyLoginResult.email },
        csrfToken: generateCsrfToken(passkeyLoginResult.session.id, config.CSRF_SECRET),
      });
    },
  );

  // ── Passkey MFA challenge (UV required, rotates session) ────────────────────

  typedApp.post(
    '/api/v1/auth/mfa/passkey/options',
    {
      preHandler: requirePendingChallengeSession,
      schema: {
        response: {
          200: passkeyOptionsResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;

      const passkeys = await db
        .select({
          credentialId: userPasskeys.credentialId,
          transports: userPasskeys.transports,
        })
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, authSession.userId));

      if (passkeys.length === 0) {
        throw AppError.validation('No passkeys registered for this account');
      }

      const authOptions = await createPasskeyAuthenticationOptions({
        config,
        allowCredentials: passkeys,
      });

      await storeWebAuthnChallenge(db, {
        userId: authSession.userId,
        challenge: authOptions.challenge,
        purpose: 'authenticate_mfa',
        now: currentTime,
      });

      return reply.status(200).send({
        options: authOptions as unknown as Record<string, unknown>,
      });
    },
  );

  typedApp.post(
    '/api/v1/auth/mfa/passkey/verify',
    {
      preHandler: requirePendingChallengeSession,
      schema: {
        body: passkeyVerifyRequestSchema,
        response: {
          200: loginResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const authSession = request.authSession!;
      const userAgent = getUserAgent(request.headers['user-agent']);

      const reservation = await rateLimiter.reserve(
        RATE_LIMIT_POLICIES.mfa,
        { ip: request.ip, accountKey: authSession.userId },
        currentTime,
      );

      const failMfa = async (reason: string): Promise<never> => {
        await auditService.record({
          actorUserId: authSession.userId,
          action: 'auth.mfa.challenge_failed',
          targetType: 'user',
          targetId: authSession.userId,
          outcome: 'failure',
          metadata: { method: 'passkey', reason },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Passkey MFA verification failed');
      };

      const challenge = extractChallengeFromClientDataJSON(
        extractClientDataJson(request.body.response),
      );
      if (!challenge) {
        return failMfa('missing_challenge');
      }

      const claimedChallenge = await claimWebAuthnChallenge(db, {
        challenge,
        purpose: 'authenticate_mfa',
        userId: authSession.userId,
        now: currentTime,
      });
      if (!claimedChallenge) {
        return failMfa('invalid_challenge');
      }

      const credentialId = extractCredentialId(request.body.response);
      if (!credentialId) {
        return failMfa('missing_credential_id');
      }

      const [passkey] = await db
        .select()
        .from(userPasskeys)
        .where(
          and(
            eq(userPasskeys.credentialId, credentialId),
            eq(userPasskeys.userId, authSession.userId),
          ),
        )
        .limit(1);

      if (!passkey) {
        return failMfa('unknown_credential');
      }

      const [user] = await db
        .select({ id: users.id, email: users.email, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, authSession.userId))
        .limit(1);

      if (!user || !user.isActive) {
        return failMfa('account_unavailable');
      }

      const verified = await verifyPasskeyAssertion({
        config,
        expectedOrigins: allowedOrigins,
        expectedChallenge: claimedChallenge.challenge,
        response: request.body.response as unknown as AuthenticationResponseJSON,
        storedPasskey: passkey,
      });

      if (!verified) {
        return failMfa('assertion_failed');
      }

      if (testHooks?.onBeforeSessionTransaction) {
        await testHooks.onBeforeSessionTransaction({
          flow: 'mfa_passkey_verify',
          userId: authSession.userId,
        });
      }

      class PasskeyMfaRollback extends Error {
        readonly reason: string;
        readonly sessionRevoked: boolean;
        constructor(reason: string, sessionRevoked = false) {
          super(reason);
          this.reason = reason;
          this.sessionRevoked = sessionRevoked;
        }
      }

      let passkeyMfaResult: {
        userId: string;
        email: string;
        session: typeof sessions.$inferSelect;
        rawToken: string;
      };
      try {
        passkeyMfaResult = await db.transaction(async (tx) => {
          const [currentUser] = await tx
            .select({ id: users.id, email: users.email, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, authSession.userId))
            .for('share');

          if (!currentUser || !currentUser.isActive) {
            throw new PasskeyMfaRollback('account_unavailable');
          }

          const updatedPasskeys = await tx
            .update(userPasskeys)
            .set({
              counter: verified.newCounter,
              deviceType: verified.deviceType,
              backedUp: verified.backedUp,
              lastUsedAt: currentTime,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(userPasskeys.id, passkey.id),
                eq(userPasskeys.userId, currentUser.id),
                eq(userPasskeys.credentialId, passkey.credentialId),
                eq(userPasskeys.publicKey, passkey.publicKey),
                eq(userPasskeys.counter, passkey.counter),
              ),
            )
            .returning({ id: userPasskeys.id });

          if (updatedPasskeys.length === 0) {
            throw new PasskeyMfaRollback('credential_changed');
          }

          const deletedPending = await tx
            .delete(sessions)
            .where(
              and(
                eq(sessions.id, authSession.sessionId),
                eq(sessions.userId, currentUser.id),
                eq(sessions.mfaStatus, 'pending_challenge'),
                isNull(sessions.revokedAt),
              ),
            )
            .returning({ id: sessions.id });

          if (deletedPending.length === 0) {
            throw new PasskeyMfaRollback('session_revoked', true);
          }

          const rotated = await createSession(
            db,
            {
              userId: currentUser.id,
              mfaStatus: 'verified',
              mfaVerifiedAt: currentTime,
              ipAddress: request.ip,
              userAgent,
              maxAgeMs: config.SESSION_MAX_AGE_MS,
              reauthenticatedAt: currentTime,
              now: currentTime,
            },
            tx,
          );

          await auditService.record(
            {
              actorUserId: currentUser.id,
              action: 'auth.mfa.challenge_succeeded',
              targetType: 'user',
              targetId: currentUser.id,
              outcome: 'success',
              metadata: { method: 'passkey', passkeyId: passkey.id, sessionRotated: true },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            },
            tx,
          );

          if (testHooks?.onInsideSessionTransaction) {
            await testHooks.onInsideSessionTransaction({
              flow: 'mfa_passkey_verify',
              userId: currentUser.id,
            });
          }

          return {
            userId: currentUser.id,
            email: currentUser.email,
            session: rotated.session,
            rawToken: rotated.rawToken,
          };
        });
      } catch (err) {
        if (err instanceof PasskeyMfaRollback) {
          if (err.sessionRevoked) {
            await auditService.record({
              actorUserId: authSession.userId,
              action: 'auth.mfa.challenge_failed',
              targetType: 'user',
              targetId: authSession.userId,
              outcome: 'failure',
              metadata: { method: 'passkey', reason: err.reason },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized();
          }
          return failMfa(err.reason);
        }
        throw err;
      }

      // Update lastLoginAt outside FOR SHARE transaction to prevent FOR SHARE -> UPDATE deadlocks.
      await db
        .update(users)
        .set({ lastLoginAt: currentTime, updatedAt: currentTime })
        .where(and(eq(users.id, passkeyMfaResult.userId), eq(users.isActive, true)));

      await reservation.release();
      setSessionCookie(reply, passkeyMfaResult.rawToken, config);
      return reply.status(200).send({
        status: 'authenticated',
        user: { id: passkeyMfaResult.userId, email: passkeyMfaResult.email },
        csrfToken: generateCsrfToken(passkeyMfaResult.session.id, config.CSRF_SECRET),
      });
    },
  );

  // ── Passkey re-authentication (UV required) ─────────────────────────────────

  typedApp.post(
    '/api/v1/auth/reauthenticate/passkey/options',
    {
      preHandler: requireAuthenticated,
      schema: {
        response: {
          200: passkeyOptionsResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const currentTime = now();
      const principal = request.principal!;

      const passkeys = await db
        .select({
          credentialId: userPasskeys.credentialId,
          transports: userPasskeys.transports,
        })
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, principal.userId));

      if (passkeys.length === 0) {
        throw AppError.validation('No passkeys registered for this account');
      }

      const authOptions = await createPasskeyAuthenticationOptions({
        config,
        allowCredentials: passkeys,
      });

      await storeWebAuthnChallenge(db, {
        userId: principal.userId,
        challenge: authOptions.challenge,
        purpose: 'reauthenticate',
        now: currentTime,
      });

      return reply.status(200).send({
        options: authOptions as unknown as Record<string, unknown>,
      });
    },
  );

  typedApp.post(
    '/api/v1/auth/reauthenticate/passkey/verify',
    {
      preHandler: requireAuthenticated,
      schema: {
        body: passkeyVerifyRequestSchema,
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

      const failReauth = async (reason: string): Promise<never> => {
        await auditService.record({
          actorUserId: principal.userId,
          action: 'auth.reauth.failed',
          targetType: 'user',
          targetId: principal.userId,
          outcome: 'failure',
          metadata: { secondFactorUsed: 'passkey', reason },
          ipAddress: request.ip,
          userAgent,
          requestId: request.id,
        });
        throw AppError.unauthorized('Passkey re-authentication failed');
      };

      const challenge = extractChallengeFromClientDataJSON(
        extractClientDataJson(request.body.response),
      );
      if (!challenge) {
        return failReauth('missing_challenge');
      }

      const claimedChallenge = await claimWebAuthnChallenge(db, {
        challenge,
        purpose: 'reauthenticate',
        userId: principal.userId,
        now: currentTime,
      });
      if (!claimedChallenge) {
        return failReauth('invalid_challenge');
      }

      const credentialId = extractCredentialId(request.body.response);
      if (!credentialId) {
        return failReauth('missing_credential_id');
      }

      const [passkey] = await db
        .select()
        .from(userPasskeys)
        .where(
          and(
            eq(userPasskeys.credentialId, credentialId),
            eq(userPasskeys.userId, principal.userId),
          ),
        )
        .limit(1);

      if (!passkey) {
        return failReauth('unknown_credential');
      }

      const verified = await verifyPasskeyAssertion({
        config,
        expectedOrigins: allowedOrigins,
        expectedChallenge: claimedChallenge.challenge,
        response: request.body.response as unknown as AuthenticationResponseJSON,
        storedPasskey: passkey,
      });

      if (!verified) {
        return failReauth('assertion_failed');
      }

      class PasskeyReauthRollback extends Error {
        readonly reason: string;
        readonly sessionRevoked: boolean;
        constructor(reason: string, sessionRevoked = false) {
          super(reason);
          this.reason = reason;
          this.sessionRevoked = sessionRevoked;
        }
      }

      try {
        await db.transaction(async (tx) => {
          const [currentUser] = await tx
            .select({ id: users.id, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, principal.userId))
            .for('share');

          if (!currentUser || !currentUser.isActive) {
            throw new PasskeyReauthRollback('account_unavailable', true);
          }

          const updatedPasskeys = await tx
            .update(userPasskeys)
            .set({
              counter: verified.newCounter,
              deviceType: verified.deviceType,
              backedUp: verified.backedUp,
              lastUsedAt: currentTime,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(userPasskeys.id, passkey.id),
                eq(userPasskeys.userId, currentUser.id),
                eq(userPasskeys.credentialId, passkey.credentialId),
                eq(userPasskeys.publicKey, passkey.publicKey),
                eq(userPasskeys.counter, passkey.counter),
              ),
            )
            .returning({ id: userPasskeys.id });

          if (updatedPasskeys.length === 0) {
            throw new PasskeyReauthRollback('credential_changed');
          }

          const updatedSessions = await tx
            .update(sessions)
            .set({
              reauthenticatedAt: currentTime,
              mfaVerifiedAt: currentTime,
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

          if (updatedSessions.length === 0) {
            throw new PasskeyReauthRollback('session_revoked', true);
          }

          await auditService.record(
            {
              actorUserId: principal.userId,
              action: 'auth.reauth.succeeded',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'success',
              metadata: { secondFactorUsed: 'passkey', passkeyId: passkey.id },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            },
            tx,
          );
        });
      } catch (err) {
        if (err instanceof PasskeyReauthRollback) {
          if (err.sessionRevoked) {
            await auditService.record({
              actorUserId: principal.userId,
              action: 'auth.reauth.failed',
              targetType: 'user',
              targetId: principal.userId,
              outcome: 'failure',
              metadata: { secondFactorUsed: 'passkey', reason: err.reason },
              ipAddress: request.ip,
              userAgent,
              requestId: request.id,
            });
            throw AppError.unauthorized();
          }
          return failReauth(err.reason);
        }
        throw err;
      }

      await reservation.release();
      return reply.status(200).send({
        reauthenticatedUntil: new Date(currentTime.getTime() + config.REAUTH_WINDOW_MS).toISOString(),
      });
    },
  );

  // ── Admin MFA reset for another user (by email) ─────────────────────────────

  typedApp.post(
    '/api/v1/auth/admin/mfa/reset',
    {
      preHandler: [
        requireGlobalAdmin,
        requireFreshReauthentication(config.REAUTH_WINDOW_MS, now),
      ],
      schema: {
        body: adminResetMfaRequestSchema,
        response: {
          200: adminResetMfaResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal!;
      const normalizedEmail = request.body.email.trim().toLowerCase();
      const userAgent = getUserAgent(request.headers['user-agent']);

      if (normalizedEmail === principal.email.toLowerCase()) {
        throw AppError.forbidden('You cannot reset your own MFA through the admin reset endpoint');
      }

      const resetResult = await db.transaction(async (tx) => {
        const [targetUser] = await tx
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(sql`lower(${users.email}) = ${normalizedEmail}`)
          .for('update');

        if (!targetUser) {
          throw AppError.notFound('User not found');
        }

        if (targetUser.id === principal.userId) {
          throw AppError.forbidden('You cannot reset your own MFA through the admin reset endpoint');
        }

        const deletedTotp = await tx
          .delete(userTotp)
          .where(eq(userTotp.userId, targetUser.id))
          .returning({ userId: userTotp.userId });

        const deletedPasskeys = await tx
          .delete(userPasskeys)
          .where(eq(userPasskeys.userId, targetUser.id))
          .returning({ id: userPasskeys.id });

        const deletedRecoveryCodes = await tx
          .delete(userRecoveryCodes)
          .where(eq(userRecoveryCodes.userId, targetUser.id))
          .returning({ id: userRecoveryCodes.id });

        await tx
          .delete(webauthnChallenges)
          .where(eq(webauthnChallenges.userId, targetUser.id));

        const removedSessions = await tx
          .delete(sessions)
          .where(eq(sessions.userId, targetUser.id))
          .returning({ id: sessions.id });

        await auditService.record(
          {
            actorUserId: principal.userId,
            action: 'auth.mfa.admin_reset',
            targetType: 'user',
            targetId: targetUser.id,
            outcome: 'success',
            metadata: {
              targetEmail: targetUser.email,
              deletedTotp: deletedTotp.length,
              deletedPasskeys: deletedPasskeys.length,
              clearedBackupCodes: deletedRecoveryCodes.length,
              deletedSessions: removedSessions.length,
              ...(request.body.reason ? { reason: request.body.reason } : {}),
            },
            ipAddress: request.ip,
            userAgent,
            requestId: request.id,
          },
          tx,
        );

        return {
          email: targetUser.email,
          deletedSessions: removedSessions.length,
        };
      });

      return reply.status(200).send({
        message: 'User MFA has been reset',
        email: resetResult.email,
        deletedSessions: resetResult.deletedSessions,
      });
    },
  );
};
