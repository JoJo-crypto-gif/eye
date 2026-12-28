import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { buildApp } from '../src/app.js';
import { parseConfig } from '../src/platform/config/index.js';
import { AppError } from '../src/platform/http/index.js';

const testConfig = parseConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://eye_clinic:eye_clinic_dev@127.0.0.1:5433/eye_clinic_test',
});

describe('platform config & http core', () => {
  let appToClose: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  it('rejects missing or invalid DATABASE_URL', () => {
    expect(() => parseConfig({})).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('defaults COOKIE_SECURE to true in production and false in development/test', () => {
    const prod = parseConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
    });
    expect(prod.COOKIE_SECURE).toBe(true);
    expect(testConfig.COOKIE_SECURE).toBe(false);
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

  it('returns consistent error envelope for 404, validation errors, AppError, and unexpected errors', async () => {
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
    appToClose.get('/api/v1/test-crash', async () => {
      throw new Error('Sensitive internal crash message');
    });

    const notFound = await appToClose.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');

    const badReq = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/test-validate',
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

    const crash = await appToClose.inject({ method: 'GET', url: '/api/v1/test-crash' });
    expect(crash.statusCode).toBe(500);
    expect(crash.json().error.code).toBe('INTERNAL_ERROR');
    expect(crash.json().error.message).not.toContain('Sensitive internal crash');
  });
});
