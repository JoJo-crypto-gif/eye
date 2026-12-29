import { afterEach, describe, expect, it } from 'vitest';
import {
  adminResetUserMfa,
  changePassword,
  confirmPasswordReset,
  confirmTotpSetup,
  fetchAuthMe,
  fetchPermissionsCatalog,
  loginWithPassword,
  logout,
  verifyMfaChallenge,
} from './auth.js';
import {
  ApiClientError,
  clearCsrfToken,
  CSRF_HEADER_NAME,
  fetchHealth,
  getCsrfToken,
  setCsrfToken,
} from './client.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('web shared API client and in-memory CSRF lifecycle', () => {
  afterEach(() => {
    clearCsrfToken();
  });

  it('parses a valid /api/v1/health response and sends credentials: include without CSRF header on GET', async () => {
    let capturedInit: RequestInit | undefined;
    let capturedUrl: string | undefined;

    setCsrfToken('active-csrf-token');

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return jsonResponse({
        status: 'ok',
        timestamp: '2026-12-28T20:00:00.000Z',
        database: 'up',
      });
    };

    const health = await fetchHealth({ fetchImpl: fakeFetch });
    expect(capturedUrl).toBe('/api/v1/health');
    expect(capturedInit?.credentials).toBe('include');
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers[CSRF_HEADER_NAME]).toBeUndefined();
    expect(health.status).toBe('ok');
    expect(health.database).toBe('up');
  });

  it('throws typed ApiClientError when the server returns a standard error envelope', async () => {
    const fakeFetch: typeof fetch = async () =>
      jsonResponse(
        {
          error: {
            code: 'FORBIDDEN',
            message: 'Access denied',
            requestId: 'req-42',
          },
        },
        403,
      );

    await expect(fetchHealth({ fetchImpl: fakeFetch })).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'Access denied',
      requestId: 'req-42',
    } satisfies Partial<ApiClientError>);
  });

  it('tracks CSRF tokens strictly in memory across login, MFA rotation, password change, and logout', async () => {
    const seenHeaders: Array<{ url: string; method: string; csrf?: string }> = [];
    const userId = '01950000-0000-7000-8000-000000000001';

    const makeFetch = (handler: (url: string, init?: RequestInit) => Response): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenHeaders.push({
          url,
          method: init?.method ?? 'GET',
          csrf: headers[CSRF_HEADER_NAME],
        });
        expect(init?.credentials).toBe('include');
        return handler(url, init);
      };
    };

    // 1. Anonymous login sends no CSRF header and stores returned pending CSRF token
    const loginRes = await loginWithPassword(
      { email: 'doctor@clinic.example', password: 'Strong-Password-2026!' },
      {
        fetchImpl: makeFetch(() =>
          jsonResponse({
            status: 'mfa_challenge_required',
            user: { id: userId, email: 'doctor@clinic.example' },
            csrfToken: 'csrf-pending-1',
          }),
        ),
      },
    );
    expect(loginRes.status).toBe('mfa_challenge_required');
    expect(getCsrfToken()).toBe('csrf-pending-1');
    expect(seenHeaders.at(-1)?.csrf).toBeUndefined();

    // 2. Wrong MFA code (401) MUST NOT clear the live pending session's CSRF token
    await expect(
      verifyMfaChallenge(
        { method: 'totp', code: '000000' },
        {
          fetchImpl: makeFetch(() =>
            jsonResponse(
              { error: { code: 'UNAUTHORIZED', message: 'Invalid MFA code' } },
              401,
            ),
          ),
        },
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-pending-1');
    expect(getCsrfToken()).toBe('csrf-pending-1');

    // 3. Valid MFA verify sends pending CSRF token and rotates in-memory token to new verified token
    await verifyMfaChallenge(
      { method: 'totp', code: '123456' },
      {
        fetchImpl: makeFetch(() =>
          jsonResponse({
            status: 'authenticated',
            user: { id: userId, email: 'doctor@clinic.example' },
            csrfToken: 'csrf-verified-2',
          }),
        ),
      },
    );
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-pending-1');
    expect(getCsrfToken()).toBe('csrf-verified-2');

    // 4. confirmTotpSetup rotates CSRF token when present (pending_setup completion)
    await confirmTotpSetup('654321', {
      fetchImpl: makeFetch(() =>
        jsonResponse({
          enabled: true,
          recoveryCodes: null,
          csrfToken: 'csrf-verified-3',
        }),
      ),
    });
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-verified-2');
    expect(getCsrfToken()).toBe('csrf-verified-3');

    // 5. changePassword rotates CSRF token
    await changePassword(
      { newPassword: 'Brand-New-Password-2027!' },
      {
        fetchImpl: makeFetch(() =>
          jsonResponse({
            message: 'Password updated',
            csrfToken: 'csrf-verified-4',
          }),
        ),
      },
    );
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-verified-3');
    expect(getCsrfToken()).toBe('csrf-verified-4');

    // 6. logout sends active CSRF token and clears in-memory token
    await logout({
      fetchImpl: makeFetch(() => jsonResponse({ message: 'Logged out' })),
    });
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-verified-4');
    expect(getCsrfToken()).toBeNull();
  });

  it('refreshes CSRF token from /auth/me and clears it on /auth/me 401 or password-reset confirm', async () => {
    const userId = '01950000-0000-7000-8000-000000000002';

    const me = await fetchAuthMe({
      fetchImpl: async () =>
        jsonResponse({
          authenticated: true,
          mfaStatus: 'verified',
          user: { id: userId, email: 'nurse@clinic.example' },
          assignments: [],
          mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
          reauthenticatedUntil: null,
          csrfToken: 'csrf-from-me',
        }),
    });
    expect(me?.user.email).toBe('nurse@clinic.example');
    expect(getCsrfToken()).toBe('csrf-from-me');

    // 401 on /auth/me clears CSRF token and returns null
    const anonymous = await fetchAuthMe({
      fetchImpl: async () =>
        jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401),
    });
    expect(anonymous).toBeNull();
    expect(getCsrfToken()).toBeNull();

    // confirmPasswordReset clears any active CSRF token
    setCsrfToken('stale-token');
    await confirmPasswordReset(
      { token: 'a-valid-one-time-reset-token-value', newPassword: 'Fresh-Password-2027!' },
      { fetchImpl: async () => jsonResponse({ message: 'Password has been updated' }) },
    );
    expect(getCsrfToken()).toBeNull();
  });

  it('sends email address (not UUID) to POST /api/v1/auth/admin/mfa/reset with CSRF header', async () => {
    setCsrfToken('admin-csrf-token');
    let capturedUrl = '';
    let capturedBody = '';
    let capturedCsrf: string | undefined;

    const res = await adminResetUserMfa(
      { email: 'lost-phone@clinic.example', reason: 'Lost phone at reception' },
      {
        fetchImpl: async (input, init) => {
          capturedUrl = String(input);
          capturedBody = String(init?.body ?? '');
          capturedCsrf = (init?.headers as Record<string, string>)[CSRF_HEADER_NAME];
          return jsonResponse({
            message: 'User MFA has been reset',
            email: 'lost-phone@clinic.example',
            deletedSessions: 2,
          });
        },
      },
    );

    expect(capturedUrl).toBe('/api/v1/auth/admin/mfa/reset');
    expect(JSON.parse(capturedBody)).toEqual({
      email: 'lost-phone@clinic.example',
      reason: 'Lost phone at reception',
    });
    expect(capturedCsrf).toBe('admin-csrf-token');
    expect(res).toEqual({
      message: 'User MFA has been reset',
      email: 'lost-phone@clinic.example',
      deletedSessions: 2,
    });
  });

  it('fetches the code-defined permission catalogue via GET /api/v1/permissions', async () => {
    let capturedUrl = '';
    const res = await fetchPermissionsCatalog({
      fetchImpl: async (input) => {
        capturedUrl = String(input);
        return jsonResponse({
          permissions: [
            {
              key: 'hr.staff.read',
              module: 'hr',
              label: 'Read staff',
              description: 'View staff directory.',
            },
          ],
        });
      },
    });
    expect(capturedUrl).toBe('/api/v1/permissions');
    expect(res.permissions).toHaveLength(1);
    expect(res.permissions[0]?.key).toBe('hr.staff.read');
  });
});
