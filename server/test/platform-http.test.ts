import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { buildApp } from '../src/app.js';
import {
  DEV_ONLY_CSRF_SECRET,
  DEV_ONLY_MFA_ENCRYPTION_KEY,
  parseConfig,
} from '../src/platform/config/index.js';
import { AppError } from '../src/platform/http/index.js';

const testConfig = parseConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
});

const validProdEnv = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://eye_clinic_app:strong@127.0.0.1:5433/eye_clinic',
  APP_ORIGIN: 'https://erp.clinic.com',
  CORS_ORIGIN: 'https://erp.clinic.com',
  WEBAUTHN_RP_ID: 'erp.clinic.com',
  CSRF_SECRET: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
  MFA_ENCRYPTION_KEY: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
  EMAIL_TRANSPORT: 'smtp',
};

describe('platform config & http core', () => {
  let appToClose: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  it('requires NODE_ENV (no silent fallback to development) and valid DATABASE_URL', () => {
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgres://eye_clinic_app:pw@127.0.0.1:5433/eye_clinic_test',
      }),
    ).toThrow(/NODE_ENV/);
    expect(() => parseConfig({ NODE_ENV: 'test' })).toThrow(/DATABASE_URL/);
    expect(() =>
      parseConfig({ NODE_ENV: 'test', DATABASE_URL: 'mysql://localhost/db' }),
    ).toThrow(/DATABASE_URL/);
  });

  it('enforces session timeouts, trusted proxy rules, and fail-closed production settings', () => {
    // Defaults: 12h max, 30m idle, 5m reauth, trustProxy=false
    expect(testConfig.SESSION_MAX_AGE_MS).toBe(12 * 60 * 60 * 1000);
    expect(testConfig.SESSION_IDLE_TIMEOUT_MS).toBe(30 * 60 * 1000);
    expect(testConfig.REAUTH_WINDOW_MS).toBe(5 * 60 * 1000);
    expect(testConfig.TRUST_PROXY).toBe(false);
    expect(testConfig.COOKIE_SECURE).toBe(false);

    // Idle timeout cannot exceed max age
    expect(() =>
      parseConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/eye_clinic_test',
        SESSION_MAX_AGE_MS: '600000',
        SESSION_IDLE_TIMEOUT_MS: '900000',
      }),
    ).toThrow(/SESSION_IDLE_TIMEOUT_MS/);

    // TRUST_PROXY supports hop count and IP/CIDR list
    expect(
      parseConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/eye_clinic_test',
        TRUST_PROXY: '1',
      }).TRUST_PROXY,
    ).toBe(1);
    expect(
      parseConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/eye_clinic_test',
        TRUST_PROXY: '127.0.0.1, 10.0.0.0/8',
      }).TRUST_PROXY,
    ).toEqual(['127.0.0.1', '10.0.0.0/8']);

    // Valid production config passes and defaults COOKIE_SECURE=true
    const prod = parseConfig(validProdEnv);
    expect(prod.COOKIE_SECURE).toBe(true);
    expect(prod.EMAIL_TRANSPORT).toBe('smtp');
    expect(prod.APP_ORIGIN).toBe('https://erp.clinic.com');
    expect(prod.WEBAUTHN_RP_ID).toBe('erp.clinic.com');

    // Parent domain RP ID also valid in production
    expect(parseConfig({ ...validProdEnv, WEBAUTHN_RP_ID: 'clinic.com' }).WEBAUTHN_RP_ID).toBe(
      'clinic.com',
    );

    // Explicit hop count or IP/CIDR TRUST_PROXY allowed in production
    expect(parseConfig({ ...validProdEnv, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(parseConfig({ ...validProdEnv, TRUST_PROXY: '10.0.0.1' }).TRUST_PROXY).toEqual([
      '10.0.0.1',
    ]);

    // Production REJECTS TRUST_PROXY=true
    expect(() => parseConfig({ ...validProdEnv, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);

    // Production REJECTS missing, http://, localhost, .local, or IP APP_ORIGIN / CORS_ORIGIN
    expect(() => parseConfig({ ...validProdEnv, APP_ORIGIN: undefined })).toThrow(/APP_ORIGIN/);
    expect(() => parseConfig({ ...validProdEnv, APP_ORIGIN: 'http://erp.clinic.com' })).toThrow(
      /APP_ORIGIN/,
    );
    expect(() => parseConfig({ ...validProdEnv, APP_ORIGIN: 'https://localhost' })).toThrow(
      /APP_ORIGIN/,
    );
    expect(() => parseConfig({ ...validProdEnv, APP_ORIGIN: 'https://127.0.0.1' })).toThrow(
      /APP_ORIGIN/,
    );
    expect(() => parseConfig({ ...validProdEnv, APP_ORIGIN: 'https://clinic.local' })).toThrow(
      /APP_ORIGIN/,
    );

    expect(() => parseConfig({ ...validProdEnv, CORS_ORIGIN: undefined })).toThrow(/CORS_ORIGIN/);
    expect(() => parseConfig({ ...validProdEnv, CORS_ORIGIN: 'http://erp.clinic.com' })).toThrow(
      /CORS_ORIGIN/,
    );
    expect(() => parseConfig({ ...validProdEnv, CORS_ORIGIN: 'https://localhost:5173' })).toThrow(
      /CORS_ORIGIN/,
    );
    expect(() => parseConfig({ ...validProdEnv, CORS_ORIGIN: 'https://10.0.0.5' })).toThrow(
      /CORS_ORIGIN/,
    );

    // Production REJECTS missing, localhost, IP, .local, or mismatched WEBAUTHN_RP_ID
    expect(() => parseConfig({ ...validProdEnv, WEBAUTHN_RP_ID: undefined })).toThrow(
      /WEBAUTHN_RP_ID/,
    );
    expect(() => parseConfig({ ...validProdEnv, WEBAUTHN_RP_ID: 'localhost' })).toThrow(
      /WEBAUTHN_RP_ID/,
    );
    expect(() => parseConfig({ ...validProdEnv, WEBAUTHN_RP_ID: '127.0.0.1' })).toThrow(
      /WEBAUTHN_RP_ID/,
    );
    expect(() => parseConfig({ ...validProdEnv, WEBAUTHN_RP_ID: 'clinic.local' })).toThrow(
      /WEBAUTHN_RP_ID/,
    );
    expect(() => parseConfig({ ...validProdEnv, WEBAUTHN_RP_ID: 'other-domain.com' })).toThrow(
      /WEBAUTHN_RP_ID/,
    );

    // Production refuses dev_capture email transport
    expect(() =>
      parseConfig({ ...validProdEnv, EMAIL_TRANSPORT: 'dev_capture' }),
    ).toThrow(/EMAIL_TRANSPORT/);
    expect(() =>
      parseConfig({ ...validProdEnv, EMAIL_TRANSPORT: undefined }),
    ).toThrow(/EMAIL_TRANSPORT/);

    // Production refuses missing or dev-placeholder CSRF_SECRET / MFA_ENCRYPTION_KEY
    expect(() =>
      parseConfig({ ...validProdEnv, CSRF_SECRET: DEV_ONLY_CSRF_SECRET }),
    ).toThrow(/CSRF_SECRET/);
    expect(() =>
      parseConfig({ ...validProdEnv, MFA_ENCRYPTION_KEY: DEV_ONLY_MFA_ENCRYPTION_KEY }),
    ).toThrow(/MFA_ENCRYPTION_KEY/);

    // Production refuses COOKIE_SECURE=false
    expect(() =>
      parseConfig({ ...validProdEnv, COOKIE_SECURE: 'false' }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('ignores spoofed X-Forwarded-For unless TRUST_PROXY is configured', async () => {
    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => true,
    });
    appToClose.get('/api/v1/test-ip', async (req) => ({ ip: req.ip }));

    const untrusted = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/test-ip',
      headers: { 'x-forwarded-for': '203.0.113.55' },
    });
    expect(untrusted.json().ip).not.toBe('203.0.113.55');
    await appToClose.close();

    const proxyConfig = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
      TRUST_PROXY: '1',
    });
    appToClose = await buildApp({
      config: proxyConfig,
      checkDatabaseHealth: async () => true,
    });
    appToClose.get('/api/v1/test-ip', async (req) => ({ ip: req.ip }));

    const trusted = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/test-ip',
      headers: { 'x-forwarded-for': '198.51.100.9, 203.0.113.55' },
    });
    expect(trusted.json().ip).toBe('203.0.113.55');
    await appToClose.close();

    const ipListConfig = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
      TRUST_PROXY: '127.0.0.1',
    });
    appToClose = await buildApp({
      config: ipListConfig,
      checkDatabaseHealth: async () => true,
    });
    appToClose.get('/api/v1/test-ip', async (req) => ({ ip: req.ip }));

    const trustedByIp = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/test-ip',
      headers: { 'x-forwarded-for': '203.0.113.77' },
    });
    expect(trustedByIp.json().ip).toBe('203.0.113.77');
  });

  it('returns 200 on GET /api/v1/health when database is up and sets security headers', async () => {
    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => true,
    });

    const response = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/health',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.database).toBe('up');
    expect(typeof body.timestamp).toBe('string');
  });

  it('returns 503 degraded on GET /api/v1/health when database is down', async () => {
    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => false,
    });

    const response = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/health',
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'degraded',
      database: 'down',
    });
  });

  it('returns consistent error envelope for 404, validation errors, AppError, 429 Retry-After, and unexpected errors', async () => {
    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => true,
    });

    const typed = appToClose.withTypeProvider<ZodTypeProvider>();
    typed.post(
      '/api/v1/test-validate',
      {
        schema: {
          body: z.object({ name: z.string().min(3) }),
        },
      },
      async () => ({ ok: true }),
    );
    appToClose.get('/api/v1/test-forbidden', async () => {
      throw AppError.forbidden('Denied for test');
    });
    appToClose.get('/api/v1/test-rate-limit', async () => {
      throw AppError.rateLimited('Slow down', { retryAfterSeconds: 42 });
    });
    appToClose.get('/api/v1/test-crash', async () => {
      throw new Error('Sensitive internal crash message');
    });

    const notFound = await appToClose.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');

    const badReq = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-validate',
      headers: { origin: testConfig.CORS_ORIGIN },
      payload: { name: 'a' },
    });
    expect(badReq.statusCode).toBe(400);
    expect(badReq.json().error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(badReq.json().error.details)).toBe(true);

    const forbidden = await appToClose.inject({ method: 'GET', url: '/api/v1/test-forbidden' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Denied for test',
    });

    const limited = await appToClose.inject({ method: 'GET', url: '/api/v1/test-rate-limit' });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('42');
    expect(limited.json().error.code).toBe('RATE_LIMITED');

    const crash = await appToClose.inject({ method: 'GET', url: '/api/v1/test-crash' });
    expect(crash.statusCode).toBe(500);
    expect(crash.json().error.code).toBe('INTERNAL_ERROR');
    expect(crash.json().error.message).not.toContain('Sensitive internal crash');
  });

  it('rejects null characters (\\u0000) in body, nested fields, keys, query strings, and path params with 400 on all routes', async () => {
    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => true,
    });

    appToClose.post('/api/v1/test-echo', async (req) => ({ body: req.body }));
    appToClose.get('/api/v1/test-items/:itemId', async (req) => ({
      params: req.params,
      query: req.query,
    }));

    // 1. Direct string field in JSON body
    const bodyNull = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: testConfig.CORS_ORIGIN },
      payload: { name: 'Main\u0000Clinic' },
    });
    expect(bodyNull.statusCode).toBe(400);
    expect(bodyNull.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Input must not contain null characters',
    });

    // 2. Deeply nested array/object value in JSON body
    const nestedNull = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: testConfig.CORS_ORIGIN },
      payload: { nested: { tags: ['valid', 'bad\u0000tag'] } },
    });
    expect(nestedNull.statusCode).toBe(400);
    expect(nestedNull.json().error.code).toBe('VALIDATION_ERROR');

    // 3. Object key containing NUL character
    const keyNull = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: testConfig.CORS_ORIGIN },
      payload: { ['bad\u0000key']: 'value' },
    });
    expect(keyNull.statusCode).toBe(400);
    expect(keyNull.json().error.code).toBe('VALIDATION_ERROR');

    // 4. Query parameter containing percent-encoded NUL (%00) — even on routes with no Zod schema (e.g. /health)
    const queryNull = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/health?search=clinic%00name',
    });
    expect(queryNull.statusCode).toBe(400);
    expect(queryNull.json().error.code).toBe('VALIDATION_ERROR');

    // 5. Path parameter containing percent-encoded NUL (%00)
    const paramNull = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/test-items/branch%00123',
    });
    expect(paramNull.statusCode).toBe(400);
    expect(paramNull.json().error.code).toBe('VALIDATION_ERROR');

    // 6. Clean input (including literal "%00" double-encoded as %2500) still succeeds
    const cleanGet = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/test-items/branch-123?search=ok%2500',
    });
    expect(cleanGet.statusCode).toBe(200);
    expect(cleanGet.json()).toEqual({
      params: { itemId: 'branch-123' },
      query: { search: 'ok%00' },
    });

    const cleanPost = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: testConfig.CORS_ORIGIN },
      payload: { name: 'Main Eye Clinic' },
    });
    expect(cleanPost.statusCode).toBe(200);

    // 7. Cross-origin POST with NUL still fails closed with CSRF 403 first
    const crossOriginNull = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-echo',
      headers: { origin: 'https://evil.example' },
      payload: { name: 'Main\u0000Clinic' },
    });
    expect(crossOriginNull.statusCode).toBe(403);
    expect(crossOriginNull.json().error.code).toBe('FORBIDDEN');
  });
});
