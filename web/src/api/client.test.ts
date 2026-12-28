import { describe, expect, it } from 'vitest';
import { ApiClientError, fetchHealth } from './client.js';

describe('web shared API client', () => {
  it('parses a valid /api/v1/health response and sends credentials: include', async () => {
    let capturedInit: RequestInit | undefined;
    let capturedUrl: string | undefined;

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          status: 'ok',
          timestamp: '2026-12-28T20:00:00.000Z',
          database: 'up',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const health = await fetchHealth({ fetchImpl: fakeFetch });
    expect(capturedUrl).toBe('/api/v1/health');
    expect(capturedInit?.credentials).toBe('include');
    expect(health.status).toBe('ok');
    expect(health.database).toBe('up');
  });

  it('throws typed ApiClientError when the server returns a standard error envelope', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'FORBIDDEN',
            message: 'Access denied',
            requestId: 'req-42',
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      );

    await expect(fetchHealth({ fetchImpl: fakeFetch })).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'Access denied',
      requestId: 'req-42',
    } satisfies Partial<ApiClientError>);
  });
});
