import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { buildApp } from '../src/app.js';
import {
  CSRF_HEADER_NAME,
  generateCsrfToken,
  requireAuthenticated,
  type AuthenticatedPrincipal,
  type RequestSessionContext,
} from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';

const TEST_CSRF_SECRET = 'test-csrf-secret-value-at-least-32-characters-long';

const baseConfig = parseConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
  CORS_ORIGIN: 'http://localhost:5173',
  APP_ORIGIN: 'http://localhost:5173',
  CSRF_SECRET: TEST_CSRF_SECRET,
});

const verifiedPrincipal: AuthenticatedPrincipal = {
  userId: '01900000-0000-7000-8000-000000000101',
  email: 'staff@clinic.example',
  sessionId: '01900000-0000-7000-8000-000000000201',
  assignments: [],
};

const verifiedSession: RequestSessionContext = {
  sessionId: verifiedPrincipal.sessionId,
  userId: verifiedPrincipal.userId,
  mfaStatus: 'verified',
};

const otherSession: RequestSessionContext = {
  sessionId: '01900000-0000-7000-8000-000000000202',
  userId: '01900000-0000-7000-8000-000000000102',
  mfaStatus: 'verified',
};

const mfaChallengeSession: RequestSessionContext = {
  sessionId: '01900000-0000-7000-8000-000000000203',
  userId: '01900000-0000-7000-8000-000000000103',
  mfaStatus: 'pending_challenge',
};

const mfaSetupSession: RequestSessionContext = {
  sessionId: '01900000-0000-7000-8000-000000000204',
  userId: '01900000-0000-7000-8000-000000000104',
  mfaStatus: 'pending_setup',
};

/**
 * Test-only hook simulating PostgreSQL-validated session resolution in `onRequest`
 * (runs after `registerAuthContext` and before the central `preValidation` CSRF guard).
 */
function attachSimulatedSessionResolver(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    const mode = request.headers['x-test-session-mode'];
    if (mode === 'verified') {
      request.authSession = verifiedSession;
      request.principal = verifiedPrincipal;
    } else if (mode === 'other-verified') {
      request.authSession = otherSession;
      request.principal = {
        ...verifiedPrincipal,
        userId: otherSession.userId,
        sessionId: otherSession.sessionId,
      };
    } else if (mode === 'mfa-challenge') {
      // MFA-pending sessions populate authSession ONLY; principal stays null.
      request.authSession = mfaChallengeSession;
      request.principal = null;
    } else if (mode === 'mfa-setup') {
      request.authSession = mfaSetupSession;
      request.principal = null;
    }
  });
}

describe('central CSRF enforcement (buildApp)', () => {
  let appToClose: FastifyInstance | undefined;

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  it('allows valid same-origin requests for anonymous and authenticated callers across state-changing methods', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      appToClose.route({
        method,
        url: '/api/v1/csrf-methods',
        handler: async () => ({ method }),
      });
    }

    const token = generateCsrfToken(verifiedSession.sessionId, TEST_CSRF_SECRET);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const anonRes = await appToClose.inject({
        method,
        url: '/api/v1/csrf-methods',
        headers: { origin: 'http://localhost:5173' },
      });
      expect(anonRes.statusCode).toBe(200);

      const authRes = await appToClose.inject({
        method,
        url: '/api/v1/csrf-methods',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': 'verified',
          [CSRF_HEADER_NAME]: token,
        },
      });
      expect(authRes.statusCode).toBe(200);
    }
  });

  it('rejects untrusted, null, malformed, credential-bearing, non-http(s), and duplicate Origin headers', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    appToClose.post('/api/v1/action', async () => ({ ok: true }));

    const badOrigins: Array<string | string[]> = [
      'https://evil.example',
      'http://localhost:5174',
      'null',
      '',
      'not-a-url',
      'http://localhost:5173/',
      'http://localhost:5173/login',
      'http://user@localhost:5173',
      'http://user:pass@localhost:5173',
      'http://:@localhost:5173',
      'blob:http://localhost:5173/1234',
      'javascript:alert(1)',
      ['http://localhost:5173', 'https://evil.example'],
    ];

    for (const origin of badOrigins) {
      const res = await appToClose.inject({
        method: 'POST',
        url: '/api/v1/action',
        headers: { origin },
      });
      expect(res.statusCode, `expected 403 for Origin=${JSON.stringify(origin)}`).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    }
  });

  it('accepts valid Referer when Origin is absent and rejects untrusted, credential-bearing, or malformed Referer', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);
    appToClose.post('/api/v1/action', async () => ({ ok: true }));

    const token = generateCsrfToken(verifiedSession.sessionId, TEST_CSRF_SECRET);

    // Valid Referer (including query string containing '@') succeeds for anonymous & authenticated
    const anonValidReferer = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/action',
      headers: { referer: 'http://localhost:5173/staff?email=doc@clinic.example' },
    });
    expect(anonValidReferer.statusCode).toBe(200);

    const authValidReferer = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/action',
      headers: {
        referer: 'http://localhost:5173/settings',
        'x-test-session-mode': 'verified',
        [CSRF_HEADER_NAME]: token,
      },
    });
    expect(authValidReferer.statusCode).toBe(200);

    // Invalid / malicious Referer values are rejected
    const badReferers: Array<string | string[]> = [
      'https://evil.example/page',
      '',
      'not-a-url',
      'http:localhost:5173/page',
      'blob:http://localhost:5173/uuid',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'http://user@localhost:5173/page',
      'http://user:secret@localhost:5173/page',
      'http://:@localhost:5173/page',
      'http://localhost:5173\\@evil.example/page',
      ['http://localhost:5173/a', 'https://evil.example/b'],
    ];

    for (const referer of badReferers) {
      const res = await appToClose.inject({
        method: 'POST',
        url: '/api/v1/action',
        headers: { referer },
      });
      expect(res.statusCode, `expected 403 for Referer=${JSON.stringify(referer)}`).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    }
  });

  it('fails closed (403 before schema validation) when both Origin and Referer are missing', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);

    const typed = appToClose.withTypeProvider<ZodTypeProvider>();
    typed.post(
      '/api/v1/validated',
      {
        schema: {
          body: z.object({ name: z.string().min(5) }),
        },
      },
      async () => ({ ok: true }),
    );

    const token = generateCsrfToken(verifiedSession.sessionId, TEST_CSRF_SECRET);
    const mfaToken = generateCsrfToken(mfaChallengeSession.sessionId, TEST_CSRF_SECRET);

    // Anonymous with invalid body still gets 403 FORBIDDEN (preValidation runs before Zod)
    const anonMissing = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/validated',
      payload: { name: 'a' },
    });
    expect(anonMissing.statusCode).toBe(403);
    expect(anonMissing.json().error.code).toBe('FORBIDDEN');

    // Authenticated even with valid CSRF token fails when both Origin & Referer are absent
    const authMissing = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/validated',
      headers: {
        'x-test-session-mode': 'verified',
        [CSRF_HEADER_NAME]: token,
      },
      payload: { name: 'valid-name' },
    });
    expect(authMissing.statusCode).toBe(403);

    // MFA-pending even with valid CSRF token fails when both Origin & Referer are absent
    const mfaMissing = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/validated',
      headers: {
        'x-test-session-mode': 'mfa-challenge',
        [CSRF_HEADER_NAME]: mfaToken,
      },
      payload: { name: 'valid-name' },
    });
    expect(mfaMissing.statusCode).toBe(403);
  });

  it('allows unauthenticated login and password-reset endpoints with valid Origin and blocks cross-origin or headerless requests', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    appToClose.post('/api/v1/auth/login', async () => ({ step: 'login' }));
    appToClose.post('/api/v1/auth/password-reset/request', async () => ({ step: 'request' }));
    appToClose.post('/api/v1/auth/password-reset/confirm', async () => ({ step: 'confirm' }));

    const endpoints = [
      '/api/v1/auth/login',
      '/api/v1/auth/password-reset/request',
      '/api/v1/auth/password-reset/confirm',
    ];

    for (const url of endpoints) {
      const okRes = await appToClose.inject({
        method: 'POST',
        url,
        headers: { origin: 'http://localhost:5173' },
        payload: {},
      });
      expect(okRes.statusCode).toBe(200);

      const noOriginRes = await appToClose.inject({
        method: 'POST',
        url,
        payload: {},
      });
      expect(noOriginRes.statusCode).toBe(403);

      const crossOriginRes = await appToClose.inject({
        method: 'POST',
        url,
        headers: { origin: 'https://attacker.example' },
        payload: {},
      });
      expect(crossOriginRes.statusCode).toBe(403);
    }
  });

  it('rejects authenticated requests with missing or wrong-session CSRF tokens across all state-changing methods', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      appToClose.route({
        method,
        url: '/api/v1/protected-item',
        preHandler: requireAuthenticated,
        handler: async () => ({ ok: true }),
      });
    }

    const otherSessionToken = generateCsrfToken(otherSession.sessionId, TEST_CSRF_SECRET);
    const pendingSessionToken = generateCsrfToken(mfaChallengeSession.sessionId, TEST_CSRF_SECRET);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      // Missing CSRF token
      const missing = await appToClose.inject({
        method,
        url: '/api/v1/protected-item',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': 'verified',
        },
      });
      expect(missing.statusCode).toBe(403);

      // Token bound to another verified session
      const wrongSession = await appToClose.inject({
        method,
        url: '/api/v1/protected-item',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': 'verified',
          [CSRF_HEADER_NAME]: otherSessionToken,
        },
      });
      expect(wrongSession.statusCode).toBe(403);

      // Token from a prior MFA-pending session fails after rotation to a new verified sessionId
      const stalePendingToken = await appToClose.inject({
        method,
        url: '/api/v1/protected-item',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': 'verified',
          [CSRF_HEADER_NAME]: pendingSessionToken,
        },
      });
      expect(stalePendingToken.statusCode).toBe(403);
    }
  });

  it('protects MFA-pending sessions (pending_challenge and pending_setup) with session-bound CSRF while keeping normal routes at 401', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);

    // Simulated MFA route accepting pending MFA sessions via request.authSession
    appToClose.post('/api/v1/auth/mfa/verify', async (request) => ({
      sessionId: request.authSession?.sessionId,
      mfaStatus: request.authSession?.mfaStatus,
    }));

    // Normal protected route using requireAuthenticated (principal must be non-null)
    appToClose.post(
      '/api/v1/normal-protected',
      { preHandler: requireAuthenticated },
      async () => ({ ok: true }),
    );

    const cases = [
      { mode: 'mfa-challenge', session: mfaChallengeSession },
      { mode: 'mfa-setup', session: mfaSetupSession },
    ] as const;

    const wrongToken = generateCsrfToken(verifiedSession.sessionId, TEST_CSRF_SECRET);

    for (const { mode, session } of cases) {
      const validPendingToken = generateCsrfToken(session.sessionId, TEST_CSRF_SECRET);

      // Missing CSRF token on MFA endpoint -> 403
      const missingRes = await appToClose.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/verify',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': mode,
        },
      });
      expect(missingRes.statusCode).toBe(403);

      // Wrong-session CSRF token on MFA endpoint -> 403
      const wrongRes = await appToClose.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/verify',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': mode,
          [CSRF_HEADER_NAME]: wrongToken,
        },
      });
      expect(wrongRes.statusCode).toBe(403);

      // Matching pending-session CSRF token on MFA endpoint -> 200
      const okMfaRes = await appToClose.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/verify',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': mode,
          [CSRF_HEADER_NAME]: validPendingToken,
        },
      });
      expect(okMfaRes.statusCode).toBe(200);
      expect(okMfaRes.json()).toEqual({
        sessionId: session.sessionId,
        mfaStatus: session.mfaStatus,
      });

      // Normal protected route STILL rejects MFA-pending session with 401 UNAUTHORIZED
      const normalRouteRes = await appToClose.inject({
        method: 'POST',
        url: '/api/v1/normal-protected',
        headers: {
          origin: 'http://localhost:5173',
          'x-test-session-mode': mode,
          [CSRF_HEADER_NAME]: validPendingToken,
        },
      });
      expect(normalRouteRes.statusCode).toBe(401);
      expect(normalRouteRes.json().error.code).toBe('UNAUTHORIZED');
    }
  });

  it('leaves safe HTTP methods (GET, HEAD, OPTIONS) unaffected without Origin, Referer, or CSRF token', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);
    appToClose.get('/api/v1/read-only', async () => ({ ok: true }));

    for (const method of ['GET', 'HEAD'] as const) {
      const anonRes = await appToClose.inject({ method, url: '/api/v1/read-only' });
      expect(anonRes.statusCode).toBe(200);

      const authRes = await appToClose.inject({
        method,
        url: '/api/v1/read-only',
        headers: { 'x-test-session-mode': 'verified' },
      });
      expect(authRes.statusCode).toBe(200);
    }

    const optionsRes = await appToClose.inject({
      method: 'OPTIONS',
      url: '/api/v1/read-only',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
      },
    });
    expect(optionsRes.statusCode).toBe(204);
  });

  it('centrally enforces CSRF on future encapsulated child feature plugins with zero per-plugin wiring', async () => {
    appToClose = await buildApp({ config: baseConfig, checkDatabaseHealth: async () => true });
    attachSimulatedSessionResolver(appToClose);

    // Encapsulated child plugin defining state-changing routes with NO CSRF wiring inside
    const futureModulePlugin: FastifyPluginAsync = async (instance) => {
      instance.post('/api/v1/future-module/items', async () => ({ created: true }));
    };
    await appToClose.register(futureModulePlugin);

    const validToken = generateCsrfToken(verifiedSession.sessionId, TEST_CSRF_SECRET);
    const wrongToken = generateCsrfToken(otherSession.sessionId, TEST_CSRF_SECRET);

    // Anonymous with missing Origin/Referer -> 403
    expect(
      (await appToClose.inject({ method: 'POST', url: '/api/v1/future-module/items' })).statusCode,
    ).toBe(403);

    // Anonymous with untrusted Origin -> 403
    expect(
      (
        await appToClose.inject({
          method: 'POST',
          url: '/api/v1/future-module/items',
          headers: { origin: 'https://evil.example' },
        })
      ).statusCode,
    ).toBe(403);

    // Anonymous with valid trusted Origin remains allowed without a session-bound token -> 200
    expect(
      (
        await appToClose.inject({
          method: 'POST',
          url: '/api/v1/future-module/items',
          headers: { origin: 'http://localhost:5173' },
        })
      ).statusCode,
    ).toBe(200);

    // Authenticated session with valid Origin and missing CSRF token -> 403
    expect(
      (
        await appToClose.inject({
          method: 'POST',
          url: '/api/v1/future-module/items',
          headers: {
            origin: 'http://localhost:5173',
            'x-test-session-mode': 'verified',
          },
        })
      ).statusCode,
    ).toBe(403);

    // Authenticated session with valid Origin and incorrect CSRF token -> 403
    expect(
      (
        await appToClose.inject({
          method: 'POST',
          url: '/api/v1/future-module/items',
          headers: {
            origin: 'http://localhost:5173',
            'x-test-session-mode': 'verified',
            [CSRF_HEADER_NAME]: wrongToken,
          },
        })
      ).statusCode,
    ).toBe(403);

    // Authenticated session with valid Origin and matching CSRF token -> 200
    expect(
      (
        await appToClose.inject({
          method: 'POST',
          url: '/api/v1/future-module/items',
          headers: {
            origin: 'http://localhost:5173',
            'x-test-session-mode': 'verified',
            [CSRF_HEADER_NAME]: validToken,
          },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('uses CORS_ORIGIN as authoritative allowlist and only additionally trusts APP_ORIGIN when CSRF_TRUST_APP_ORIGIN=true (while keeping @fastify/cors strictly on CORS_ORIGIN)', async () => {
    const corsOrigin = 'http://cors-frontend.localhost:5173';
    const appOrigin = 'http://separate-app.localhost:4173';

    // 1. Default CSRF_TRUST_APP_ORIGIN=false: only CORS_ORIGIN is trusted; APP_ORIGIN is rejected
    const defaultSplitConfig = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
      CORS_ORIGIN: corsOrigin,
      APP_ORIGIN: appOrigin,
      CSRF_SECRET: TEST_CSRF_SECRET,
    });
    expect(defaultSplitConfig.CSRF_TRUST_APP_ORIGIN).toBe(false);

    appToClose = await buildApp({
      config: defaultSplitConfig,
      checkDatabaseHealth: async () => true,
    });
    appToClose.post('/api/v1/origin-check', async () => ({ ok: true }));

    const fromCorsDefault = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/origin-check',
      headers: { origin: corsOrigin },
    });
    expect(fromCorsDefault.statusCode).toBe(200);
    expect(fromCorsDefault.headers['access-control-allow-origin']).toBe(corsOrigin);

    const fromAppDefault = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/origin-check',
      headers: { origin: appOrigin },
    });
    expect(fromAppDefault.statusCode).toBe(403);
    await appToClose.close();

    // 2. Explicit CSRF_TRUST_APP_ORIGIN=true: APP_ORIGIN is also accepted by CSRF,
    //    while @fastify/cors remains strictly on CORS_ORIGIN (and third origins remain blocked).
    const optedInConfig = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
      CORS_ORIGIN: corsOrigin,
      APP_ORIGIN: appOrigin,
      CSRF_TRUST_APP_ORIGIN: 'true',
      CSRF_SECRET: TEST_CSRF_SECRET,
    });
    expect(optedInConfig.CSRF_TRUST_APP_ORIGIN).toBe(true);

    appToClose = await buildApp({
      config: optedInConfig,
      checkDatabaseHealth: async () => true,
    });
    appToClose.post('/api/v1/origin-check', async () => ({ ok: true }));

    const fromCorsOptedIn = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/origin-check',
      headers: { origin: corsOrigin },
    });
    expect(fromCorsOptedIn.statusCode).toBe(200);
    expect(fromCorsOptedIn.headers['access-control-allow-origin']).toBe(corsOrigin);

    const fromAppOptedIn = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/origin-check',
      headers: { origin: appOrigin },
    });
    expect(fromAppOptedIn.statusCode).toBe(200);
    // @fastify/cors stays strictly bound to CORS_ORIGIN (never reflects APP_ORIGIN)
    expect(fromAppOptedIn.headers['access-control-allow-origin']).toBe(corsOrigin);
    expect(fromAppOptedIn.headers['access-control-allow-origin']).not.toBe(appOrigin);

    const fromThirdOrigin = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/origin-check',
      headers: { origin: 'https://third-party.example' },
    });
    expect(fromThirdOrigin.statusCode).toBe(403);
  });
});
