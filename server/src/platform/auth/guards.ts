import type { Permission } from '@eye-clinic/shared';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { AppError } from '../http/errors.js';
import { hasPermission } from './policy.js';
import type { AuthenticatedPrincipal } from './types.js';

declare module 'fastify' {
  interface FastifyRequest {
    principal: AuthenticatedPrincipal | null;
  }
}

export function registerAuthContext(app: FastifyInstance): void {
  app.decorateRequest('principal', null);
  app.addHook('onRequest', async (request) => {
    request.principal = null;
  });
}

export const requireAuthenticated: preHandlerHookHandler = async (request) => {
  if (!request.principal) {
    throw AppError.unauthorized();
  }
};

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
