import type { AuthMeResponse } from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  clearCsrfToken,
  getCsrfToken,
  NETWORK_ERROR_MESSAGE,
  setCsrfToken,
} from '../../api/client.js';
import { MfaChallengePage, runMfaChallengeSignOut } from './pages/MfaChallengePage.js';
import { MfaSetupPage, runMfaSetupSignOut } from './pages/MfaSetupPage.js';

const pendingChallengeMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'pending_challenge',
  user: {
    id: '01950000-0000-7000-8000-000000000011',
    email: 'optometrist@clinic.example',
  },
  assignments: [],
  mfa: {
    totpEnabled: true,
    passkeyCount: 0,
    mfaRequiredByRole: false,
  },
  reauthenticatedUntil: null,
  csrfToken: 'challenge-csrf-token',
};

const pendingSetupMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'pending_setup',
  user: {
    id: '01950000-0000-7000-8000-000000000012',
    email: 'manager@clinic.example',
  },
  assignments: [],
  mfa: {
    totpEnabled: false,
    passkeyCount: 0,
    mfaRequiredByRole: true,
  },
  reauthenticatedUntil: null,
  csrfToken: 'setup-csrf-token',
};

describe('MfaChallengePage and MfaSetupPage safe sign-out behaviour', () => {
  afterEach(() => {
    clearCsrfToken();
  });

  it('MfaChallengePage signs out on 200 or 401 and keeps user signed in with error on failure', async () => {
    // 1. Confirmed 200 logout
    setCsrfToken('challenge-token-1');
    const busyStates1: boolean[] = [];
    const errors1: Array<string | null> = [];
    const onSignedOut1 = vi.fn();
    await runMfaChallengeSignOut({
      logoutFn: async () => ({ message: 'Logged out' }),
      setBusy: (busy) => busyStates1.push(busy),
      setError: (err) => errors1.push(err),
      onSignedOut: onSignedOut1,
    });
    expect(onSignedOut1).toHaveBeenCalledTimes(1);
    expect(getCsrfToken()).toBeNull();
    expect(busyStates1).toEqual([true, false]);
    expect(errors1).toEqual([null]);

    // 2. 401 already-expired session
    setCsrfToken('challenge-token-2');
    const onSignedOut2 = vi.fn();
    await runMfaChallengeSignOut({
      logoutFn: async () => {
        throw new ApiClientError(401, 'UNAUTHORIZED', 'Session expired');
      },
      setBusy: () => {},
      setError: () => {},
      onSignedOut: onSignedOut2,
    });
    expect(onSignedOut2).toHaveBeenCalledTimes(1);
    expect(getCsrfToken()).toBeNull();

    // 3. 500 server failure -> stays signed in, preserves CSRF token, surfaces error
    setCsrfToken('challenge-token-3');
    const busyStates3: boolean[] = [];
    const errors3: Array<string | null> = [];
    const onSignedOut3 = vi.fn();
    await runMfaChallengeSignOut({
      logoutFn: async () => {
        throw new ApiClientError(500, 'INTERNAL_ERROR', 'Logout service unavailable');
      },
      setBusy: (busy) => busyStates3.push(busy),
      setError: (err) => errors3.push(err),
      onSignedOut: onSignedOut3,
    });
    expect(onSignedOut3).not.toHaveBeenCalled();
    expect(getCsrfToken()).toBe('challenge-token-3');
    expect(busyStates3).toEqual([true, false]);
    expect(errors3).toEqual([null, 'Logout service unavailable']);

    // 4. Network error -> stays signed in, preserves CSRF token, surfaces plain network message
    const errors4: Array<string | null> = [];
    const onSignedOut4 = vi.fn();
    await runMfaChallengeSignOut({
      logoutFn: async () => {
        throw new TypeError('Failed to fetch');
      },
      setBusy: () => {},
      setError: (err) => errors4.push(err),
      onSignedOut: onSignedOut4,
    });
    expect(onSignedOut4).not.toHaveBeenCalled();
    expect(getCsrfToken()).toBe('challenge-token-3');
    expect(errors4[1]).toBe(NETWORK_ERROR_MESSAGE);
    expect(errors4[1]).not.toContain('Failed to fetch');

    // 5. Renders error banner while staying on two-step verification
    const html = renderToStaticMarkup(
      createElement(MfaChallengePage, {
        me: pendingChallengeMe,
        onVerified: async () => {},
        onSignedOut: () => {},
        initialError: 'Logout service unavailable',
      }),
    );
    expect(html).toContain('Two-step verification');
    expect(html).toContain('optometrist@clinic.example');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Logout service unavailable');
    expect(html).toContain('Sign out');
  });

  it('MfaSetupPage signs out on 200 or 401 and keeps user signed in with error on failure', async () => {
    // 1. Confirmed 200 logout
    setCsrfToken('setup-token-1');
    const signingOutStates1: boolean[] = [];
    const errors1: Array<string | null> = [];
    const onSignedOut1 = vi.fn();
    await runMfaSetupSignOut({
      logoutFn: async () => ({ message: 'Logged out' }),
      setSigningOut: (val) => signingOutStates1.push(val),
      setSignOutError: (err) => errors1.push(err),
      onSignedOut: onSignedOut1,
    });
    expect(onSignedOut1).toHaveBeenCalledTimes(1);
    expect(getCsrfToken()).toBeNull();
    expect(signingOutStates1).toEqual([true, false]);
    expect(errors1).toEqual([null]);

    // 2. 401 already-expired session
    setCsrfToken('setup-token-2');
    const onSignedOut2 = vi.fn();
    await runMfaSetupSignOut({
      logoutFn: async () => {
        throw new ApiClientError(401, 'UNAUTHORIZED', 'Unauthorized');
      },
      setSigningOut: () => {},
      setSignOutError: () => {},
      onSignedOut: onSignedOut2,
    });
    expect(onSignedOut2).toHaveBeenCalledTimes(1);
    expect(getCsrfToken()).toBeNull();

    // 3. 500 server failure -> stays signed in, preserves CSRF token, surfaces error
    setCsrfToken('setup-token-3');
    const signingOutStates3: boolean[] = [];
    const errors3: Array<string | null> = [];
    const onSignedOut3 = vi.fn();
    await runMfaSetupSignOut({
      logoutFn: async () => {
        throw new ApiClientError(500, 'INTERNAL_ERROR', 'Database temporarily unavailable');
      },
      setSigningOut: (val) => signingOutStates3.push(val),
      setSignOutError: (err) => errors3.push(err),
      onSignedOut: onSignedOut3,
    });
    expect(onSignedOut3).not.toHaveBeenCalled();
    expect(getCsrfToken()).toBe('setup-token-3');
    expect(signingOutStates3).toEqual([true, false]);
    expect(errors3).toEqual([null, 'Database temporarily unavailable']);

    // 4. Network error -> stays signed in, preserves CSRF token, surfaces plain network message
    const errors4: Array<string | null> = [];
    const onSignedOut4 = vi.fn();
    await runMfaSetupSignOut({
      logoutFn: async () => {
        throw new TypeError('Failed to fetch');
      },
      setSigningOut: () => {},
      setSignOutError: (err) => errors4.push(err),
      onSignedOut: onSignedOut4,
    });
    expect(onSignedOut4).not.toHaveBeenCalled();
    expect(getCsrfToken()).toBe('setup-token-3');
    expect(errors4[1]).toBe(NETWORK_ERROR_MESSAGE);
    expect(errors4[1]).not.toContain('Failed to fetch');

    // 5. Renders sign-out error banner while staying on MFA setup
    const html = renderToStaticMarkup(
      createElement(MfaSetupPage, {
        me: pendingSetupMe,
        onEnrolled: async () => {},
        onSignedOut: () => {},
        initialSignOutError: 'Database temporarily unavailable',
      }),
    );
    expect(html).toContain('Set up multi-factor authentication');
    expect(html).toContain('manager@clinic.example');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Database temporarily unavailable');
    expect(html).toContain('Sign out');
  });
});
