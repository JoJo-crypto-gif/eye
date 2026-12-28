import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { AppError } from '../http/errors.js';

export const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function computeCsrfMac(sessionId: string, salt: string, csrfSecret: string): Buffer {
  return createHmac('sha256', csrfSecret)
    .update(`csrf:v1:${sessionId}:${salt}`, 'utf8')
    .digest();
}

/**
 * Generates a session-bound HMAC-SHA256 CSRF token with a per-token random salt.
 * Bound to the server-side session ID so it is immune to subdomain cookie-tossing.
 */
export function generateCsrfToken(sessionId: string, csrfSecret: string): string {
  const salt = randomBytes(16).toString('base64url');
  const mac = computeCsrfMac(sessionId, salt, csrfSecret).toString('base64url');
  return `${salt}.${mac}`;
}

export function verifyCsrfToken(
  token: string | undefined,
  sessionId: string,
  csrfSecret: string,
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;

  const [salt, providedMacBase64] = parts;
  if (!salt || !providedMacBase64 || salt.length < 16) return false;

  let providedMac: Buffer;
  try {
    providedMac = Buffer.from(providedMacBase64, 'base64url');
  } catch {
    return false;
  }

  const expectedMac = computeCsrfMac(sessionId, salt, csrfSecret);
  if (providedMac.length !== expectedMac.length) {
    return false;
  }

  return timingSafeEqual(providedMac, expectedMac);
}

export type CsrfGuardOptions = {
  allowedOrigins: readonly string[];
  csrfSecret: string;
  /**
   * Resolves the active (or MFA-pending) server-side session ID for the request.
   * Defaults to `request.principal?.sessionId ?? null`.
   */
  resolveSessionId?: (request: FastifyRequest) => string | null;
};

function parseOriginHeader(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export function createCsrfPreHandler(options: CsrfGuardOptions): preHandlerHookHandler {
  const allowedOriginSet = new Set(options.allowedOrigins.map((origin) => new URL(origin).origin));
  const resolveSessionId =
    options.resolveSessionId ?? ((request: FastifyRequest) => request.principal?.sessionId ?? null);

  return async (request) => {
    if (SAFE_HTTP_METHODS.has(request.method.toUpperCase())) {
      return;
    }

    const originHeader =
      typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    const refererHeader =
      typeof request.headers.referer === 'string' ? request.headers.referer : undefined;

    if (originHeader !== undefined) {
      const parsedOrigin = parseOriginHeader(originHeader);
      if (!parsedOrigin || !allowedOriginSet.has(parsedOrigin)) {
        throw AppError.forbidden('Cross-origin request blocked');
      }
    } else if (refererHeader !== undefined) {
      const parsedReferer = parseOriginHeader(refererHeader);
      if (!parsedReferer || !allowedOriginSet.has(parsedReferer)) {
        throw AppError.forbidden('Cross-origin request blocked');
      }
    }

    const sessionId = resolveSessionId(request);
    if (sessionId) {
      const rawHeader = request.headers[CSRF_HEADER_NAME];
      const token = typeof rawHeader === 'string' ? rawHeader : undefined;
      if (!verifyCsrfToken(token, sessionId, options.csrfSecret)) {
        throw AppError.forbidden('Invalid or missing CSRF token');
      }
    }
  };
}
