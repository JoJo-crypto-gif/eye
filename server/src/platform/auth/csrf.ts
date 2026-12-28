import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest, preValidationHookHandler } from 'fastify';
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
 *
 * Future Phase 2 token delivery contract:
 * - Login returns a `csrfToken` bound to the newly created session (verified or MFA-pending).
 * - MFA completion rotates the session and issues a new `csrfToken` bound to the new session ID.
 * - Authenticated/MFA-pending bootstrap (`GET /api/v1/auth/me`) returns a fresh `csrfToken`
 *   with `Cache-Control: no-store`.
 * - The web client stores `csrfToken` in memory only (never `localStorage` or `sessionStorage`).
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
  /**
   * Authoritative browser origin allowlist.
   * Built from `CORS_ORIGIN` (and `APP_ORIGIN` only when `CSRF_TRUST_APP_ORIGIN=true`).
   */
  allowedOrigins: readonly string[];
  csrfSecret: string;
  /**
   * Resolves the validated server-side session ID for the request (both verified and MFA-pending).
   * Defaults to `request.authSession?.sessionId ?? request.principal?.sessionId ?? null`.
   */
  resolveSessionId?: (request: FastifyRequest) => string | null;
};

function hasEmbeddedCredentials(rawUrl: string, parsed: URL): boolean {
  if (parsed.username !== '' || parsed.password !== '') {
    return true;
  }
  const afterScheme = rawUrl.slice(parsed.protocol.length + 2);
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? '';
  return authority.includes('@') || authority.includes('\\');
}

function parseStrictOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (hasEmbeddedCredentials(trimmed, parsed)) {
    return null;
  }

  // An Origin header must be an exact serialized origin (no path, trailing slash, query, or fragment).
  if (trimmed !== parsed.origin) {
    return null;
  }

  return parsed.origin;
}

function countRawHeader(request: FastifyRequest, targetName: string): number {
  const rawHeaders = request.raw?.rawHeaders;
  if (!Array.isArray(rawHeaders)) return 0;
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === targetName) {
      count += 1;
    }
  }
  return count;
}

function parseStrictRefererOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  // Valid HTTP Referer URLs cannot contain raw whitespace (also blocks proxy-joined headers).
  if (/\s/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  // Reject embedded credentials (including empty `:@`) and malformed authority sections.
  if (hasEmbeddedCredentials(trimmed, parsed)) {
    return null;
  }

  if (!trimmed.toLowerCase().startsWith(`${parsed.protocol}//`)) {
    return null;
  }

  return parsed.origin;
}

function normalizeAllowedOrigins(origins: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const origin of origins) {
    const parsed = parseStrictOrigin(origin);
    if (!parsed) {
      throw new Error(`Invalid CSRF allowed origin: "${origin}"`);
    }
    set.add(parsed);
  }
  if (set.size === 0) {
    throw new Error('CSRF guard requires at least one allowed origin');
  }
  return set;
}

/**
 * Central browser CSRF enforcement hook (registered in Fastify `preValidation`).
 *
 * Security model:
 * 1. Safe HTTP methods (`GET`, `HEAD`, `OPTIONS`) pass through.
 * 2. All state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`) MUST pass strict
 *    server-side `Origin` (or fallback `Referer`) allowlist validation. Missing both headers
 *    fails closed with `403 FORBIDDEN`.
 *    (Strict `Origin`/`Referer` validation is the server-side protection for anonymous
 *    state-changing endpoints; `@fastify/cors` is only additional browser-enforced access control.)
 * 3. Whenever a validated server-side session exists (verified OR MFA-pending), the request
 *    MUST also present a valid `X-CSRF-Token` bound to that exact `sessionId`.
 * 4. Non-browser machine-to-machine integrations must not bypass this browser CSRF policy;
 *    future integrations must use a dedicated non-cookie auth mechanism on a separate boundary.
 */
export function createCsrfPreHandler(options: CsrfGuardOptions): preValidationHookHandler {
  const allowedOriginSet = normalizeAllowedOrigins(options.allowedOrigins);
  const resolveSessionId =
    options.resolveSessionId ??
    ((request: FastifyRequest) =>
      request.authSession?.sessionId ?? request.principal?.sessionId ?? null);

  return async (request) => {
    if (SAFE_HTTP_METHODS.has(request.method.toUpperCase())) {
      return;
    }

    const rawOrigin = request.headers.origin;
    const rawReferer = request.headers.referer;

    if (countRawHeader(request, 'origin') > 1 || countRawHeader(request, 'referer') > 1) {
      throw AppError.forbidden('Cross-origin request blocked');
    }

    if (rawOrigin !== undefined) {
      if (typeof rawOrigin !== 'string') {
        throw AppError.forbidden('Cross-origin request blocked');
      }
      const parsedOrigin = parseStrictOrigin(rawOrigin);
      if (!parsedOrigin || !allowedOriginSet.has(parsedOrigin)) {
        throw AppError.forbidden('Cross-origin request blocked');
      }
    } else if (rawReferer !== undefined) {
      if (typeof rawReferer !== 'string') {
        throw AppError.forbidden('Cross-origin request blocked');
      }
      const parsedRefererOrigin = parseStrictRefererOrigin(rawReferer);
      if (!parsedRefererOrigin || !allowedOriginSet.has(parsedRefererOrigin)) {
        throw AppError.forbidden('Cross-origin request blocked');
      }
    } else {
      throw AppError.forbidden('Missing Origin or Referer header');
    }

    const sessionId = resolveSessionId(request);
    if (sessionId) {
      if (countRawHeader(request, CSRF_HEADER_NAME) > 1) {
        throw AppError.forbidden('Invalid or missing CSRF token');
      }
      const rawHeader = request.headers[CSRF_HEADER_NAME];
      const token = typeof rawHeader === 'string' ? rawHeader : undefined;
      if (!verifyCsrfToken(token, sessionId, options.csrfSecret)) {
        throw AppError.forbidden('Invalid or missing CSRF token');
      }
    }
  };
}
