import type { Permission } from '@eye-clinic/shared';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { AppError } from '../http/errors.js';
import { hasPermission, isGlobalAdmin } from './policy.js';
import type { AuthenticatedPrincipal, RequestSessionContext } from './types.js';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * Validated server-side session context (including MFA-pending sessions).
     * Must only be populated after PostgreSQL validates token hash, expiry,
     * idle timeout, revocation, and user active status.
     */
    authSession: RequestSessionContext | null;
    /**
     * Fully authenticated principal (`mfaStatus === 'verified'` only).
     * Remains `null` for anonymous and MFA-pending requests so normal routes fail closed.
     */
    principal: AuthenticatedPrincipal | null;
  }
}

export function registerAuthContext(app: FastifyInstance): void {
  app.decorateRequest('authSession', null);
  app.decorateRequest('principal', null);
  app.addHook('onRequest', async (request) => {
    request.authSession = null;
    request.principal = null;
  });
}

export const requireSession: preHandlerHookHandler = async (request) => {
  if (!request.authSession) {
    throw AppError.unauthorized();
  }
};

export const requirePendingChallengeSession: preHandlerHookHandler = async (request) => {
  if (!request.authSession) {
    throw AppError.unauthorized();
  }
  if (request.authSession.mfaStatus !== 'pending_challenge') {
    throw AppError.forbidden('MFA challenge session required');
  }
};

export const requireAuthenticated: preHandlerHookHandler = async (request) => {
  if (!request.principal) {
    throw AppError.unauthorized();
  }
};

export const requireGlobalAdmin: preHandlerHookHandler = async (request) => {
  if (!request.principal) {
    throw AppError.unauthorized();
  }
  if (!isGlobalAdmin(request.principal)) {
    throw AppError.forbidden('Admin privileges required');
  }
};

export function requireFreshReauthentication(
  windowMs: number,
  now: () => Date = () => new Date(),
): preHandlerHookHandler {
  return async (request) => {
    if (!request.principal) {
      throw AppError.unauthorized();
    }

    const reauthenticatedAt = request.authSession?.reauthenticatedAt;
    if (!reauthenticatedAt) {
      throw AppError.forbidden('Recent re-authentication required');
    }

    const elapsedMs = now().getTime() - reauthenticatedAt.getTime();
    if (elapsedMs < 0 || elapsedMs > windowMs) {
      throw AppError.forbidden('Recent re-authentication required');
    }
  };
}

/**
 * Allows MFA enrollment during:
 * - `pending_setup` (first-time mandatory MFA enrollment after password login)
 * - `verified` sessions with fresh re-authentication
 *
 * Strictly denies `pending_challenge` so a caller holding only a password cannot
 * bypass an active MFA challenge by enrolling a new factor.
 */
export function requireMfaSetupAllowed(
  reauthWindowMs: number,
  now: () => Date = () => new Date(),
): preHandlerHookHandler {
  return async (request) => {
    if (!request.authSession) {
      throw AppError.unauthorized();
    }

    if (request.authSession.mfaStatus === 'pending_setup') {
      return;
    }

    if (request.authSession.mfaStatus === 'pending_challenge') {
      throw AppError.forbidden('Complete MFA verification before modifying MFA settings');
    }

    if (!request.principal) {
      throw AppError.unauthorized();
    }

    const reauthenticatedAt = request.authSession.reauthenticatedAt;
    if (!reauthenticatedAt) {
      throw AppError.forbidden('Recent re-authentication required');
    }

    const elapsedMs = now().getTime() - reauthenticatedAt.getTime();
    if (elapsedMs < 0 || elapsedMs > reauthWindowMs) {
      throw AppError.forbidden('Recent re-authentication required');
    }
  };
}

export type BranchScopeResolver =
  | 'all'
  | 'any'
  | ((request: FastifyRequest) => string | null | undefined);

export function requirePermission(
  permission: Permission,
  branch: BranchScopeResolver,
): preHandlerHookHandler {
  return async (request) => {
    if (!request.principal) {
      throw AppError.unauthorized();
    }

    if (branch === 'all' || branch === 'any') {
      if (!hasPermission(request.principal, permission, branch)) {
        throw AppError.forbidden();
      }
      return;
    }

    const targetBranchId = branch(request);
    if (!targetBranchId) {
      // Fail closed if a branch-scoped route cannot determine the target branch.
      throw AppError.forbidden('Branch scope could not be verified');
    }

    if (!hasPermission(request.principal, permission, targetBranchId)) {
      throw AppError.forbidden();
    }
  };
}
