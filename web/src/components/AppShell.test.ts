import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADMIN_ROLE_SLUG,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
} from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  clearCsrfToken,
  CSRF_SESSION_CHANGED_MESSAGE,
  getCsrfToken,
  NETWORK_ERROR_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  setCsrfToken,
} from '../api/client.js';
import {
  handleCsrfSessionChange,
  handleSessionUnauthorized,
  handleSignOutCleanup,
  renderAuthenticatedSession,
} from '../features/auth/AuthApp.js';
import { AccountSecurityPage } from '../features/auth/pages/AccountSecurityPage.js';
import { LoginPage } from '../features/auth/pages/LoginPage.js';
import { performSignOut } from '../features/auth/sign-out.js';
import { DashboardPage } from '../features/dashboard/DashboardPage.js';
import { APP_NAV_ITEMS, AppShell, getPrimaryRoleLabel } from './AppShell.js';

const sampleAdminMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: {
    id: '01950000-0000-7000-8000-000000000001',
    email: 'admin@clinic.example',
  },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000010',
      roleSlug: ADMIN_ROLE_SLUG,
      branchId: null,
      branchName: null,
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        PLATFORM_PERMISSIONS.BRANCHES_MANAGE,
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
        PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
        PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
        PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
      ],
    },
  ],
  mfa: {
    totpEnabled: true,
    passkeyCount: 1,
    mfaRequiredByRole: false,
  },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf-token',
};

const sampleBranchHrMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: {
    id: '01950000-0000-7000-8000-000000000002',
    email: 'hr@clinic.example',
  },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000011',
      roleSlug: 'hr',
      branchId: '01950000-0000-7000-8000-0000000000aa',
      branchName: 'Downtown Eye Clinic',
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
      ],
    },
  ],
  mfa: {
    totpEnabled: false,
    passkeyCount: 0,
    mfaRequiredByRole: false,
  },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf-token',
};

const sampleStaffMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: {
    id: '01950000-0000-7000-8000-000000000003',
    email: 'staff@clinic.example',
  },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000012',
      roleSlug: 'staff',
      branchId: '01950000-0000-7000-8000-0000000000aa',
      branchName: 'Downtown Eye Clinic',
      permissions: [],
    },
  ],
  mfa: {
    totpEnabled: false,
    passkeyCount: 0,
    mfaRequiredByRole: false,
  },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf-token',
};

const sampleHealth = {
  kind: 'ok' as const,
  data: {
    status: 'ok' as const,
    timestamp: '2026-12-29T10:00:00.000Z',
    database: 'up' as const,
  },
};

describe('ERP AppShell layout with sidebar, mobile drawer, Dashboard, and Account', () => {
  afterEach(() => {
    clearCsrfToken();
  });

  it('renders desktop sidebar, mobile navigation dialog drawer, and Dashboard placeholder', () => {
    const html = renderToStaticMarkup(
      createElement(AppShell, {
        me: sampleAdminMe,
        health: sampleHealth,
        currentPath: '/',
        pageTitle: 'Dashboard',
        pageSubtitle: 'Eye Clinic ERP workspace overview',
        onNavigate: () => {},
        onSignedOut: () => {},
        children: createElement(DashboardPage, {
          me: sampleAdminMe,
          health: sampleHealth,
          onNavigate: () => {},
        }),
      }),
    );

    expect(html).toContain('Workspace sidebar');
    expect(html).toContain('id="mobile-nav-drawer"');
    expect(html).toContain('aria-controls="mobile-nav-drawer"');
    expect(html).toContain('aria-label="Open navigation menu"');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/branches"');
    expect(html).toContain('href="/staff"');
    expect(html).toContain('href="/roles"');
    expect(html).toContain('href="/audit-logs"');
    expect(html).toContain('href="/account"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('Welcome back');
    expect(html).toContain('admin@clinic.example');
    expect(html).toContain('Sign out');
    expect(html).toContain('Jump to a page…');
    expect(html).not.toContain('Search pages, branches, settings');
    expect(html).not.toContain('Argon2id');
    expect(html).not.toContain('Phase 3');
    expect(html).not.toContain('Session policy');

    // Account is personal (footer), never nested under HR & Access
    const accountNav = APP_NAV_ITEMS.find((item) => item.path === '/account');
    expect(accountNav?.group).toBe('footer');
    const hrNavPaths = APP_NAV_ITEMS.filter((item) => item.group === 'hr').map((item) => item.path);
    expect(hrNavPaths).not.toContain('/account');

    // Login screen renders the clean Third Eyecare & Vision Centre photo without unshipped claims
    const loginHtml = renderToStaticMarkup(
      createElement(LoginPage, {
        onAuthenticated: async () => {},
        onNavigate: () => {},
      }),
    );
    expect(loginHtml).toContain('Third Eyecare &amp; Vision Centre');
    expect(loginHtml).toContain('auth-brand-photo');
    expect(loginHtml).not.toContain('audit trails today');
    expect(loginHtml).not.toContain('>Staff<');
    expect(loginHtml).not.toContain('>Roles<');
  });

  it('shows Branches nav link only when user has platform.branches.read and displays branch names instead of IDs', () => {
    const hrDashboardHtml = renderToStaticMarkup(
      createElement(AppShell, {
        me: sampleBranchHrMe,
        health: sampleHealth,
        currentPath: '/',
        pageTitle: 'Dashboard',
        onNavigate: () => {},
        onSignedOut: () => {},
        children: createElement(DashboardPage, {
          me: sampleBranchHrMe,
          health: sampleHealth,
          onNavigate: () => {},
        }),
      }),
    );

    expect(hrDashboardHtml).toContain('href="/branches"');
    expect(hrDashboardHtml).toContain('hr · Downtown Eye Clinic');
    expect(hrDashboardHtml).not.toContain('01950000');
    expect(getPrimaryRoleLabel(sampleBranchHrMe)).toBe('HR');
    expect(hrDashboardHtml).toContain('>HR<');
    expect(hrDashboardHtml).not.toContain('>Hr<');

    const hrAccountEmbeddedHtml = renderToStaticMarkup(
      createElement(AccountSecurityPage, {
        me: sampleBranchHrMe,
        health: sampleHealth,
        embeddedInShell: true,
        onRefreshMe: async () => {},
        onSignedOut: () => {},
      }),
    );
    expect(hrAccountEmbeddedHtml).toContain('hr · Downtown Eye Clinic');
    expect(hrAccountEmbeddedHtml).not.toContain('01950000');

    const hrAccountStandaloneHtml = renderToStaticMarkup(
      createElement(AccountSecurityPage, {
        me: sampleBranchHrMe,
        health: sampleHealth,
        embeddedInShell: false,
        onRefreshMe: async () => {},
        onSignedOut: () => {},
      }),
    );
    expect(hrAccountStandaloneHtml).toContain('hr · Downtown Eye Clinic');
    expect(hrAccountStandaloneHtml).not.toContain('01950000');

    const staffHtml = renderToStaticMarkup(
      createElement(AppShell, {
        me: sampleStaffMe,
        health: sampleHealth,
        currentPath: '/',
        pageTitle: 'Dashboard',
        onNavigate: () => {},
        onSignedOut: () => {},
        children: createElement(DashboardPage, {
          me: sampleStaffMe,
          health: sampleHealth,
          onNavigate: () => {},
        }),
      }),
    );
    expect(staffHtml).not.toContain('href="/branches"');
    expect(staffHtml).not.toContain('href="/staff"');
    expect(staffHtml).not.toContain('href="/roles"');
    expect(staffHtml).not.toContain('href="/audit-logs"');
    expect(staffHtml).toContain('staff · Downtown Eye Clinic');
    expect(staffHtml).not.toContain('01950000');
  });

  it('renders Account Security cleanly inside AppShell without duplicate standalone shell header', () => {
    const html = renderToStaticMarkup(
      createElement(AppShell, {
        me: sampleAdminMe,
        health: sampleHealth,
        currentPath: '/account',
        pageTitle: 'Account & Security',
        onNavigate: () => {},
        onSignedOut: () => {},
        children: createElement(AccountSecurityPage, {
          me: sampleAdminMe,
          health: sampleHealth,
          embeddedInShell: true,
          onRefreshMe: async () => {},
          onSignedOut: () => {},
        }),
      }),
    );

    expect(html).toContain('Account &amp; Security');
    expect(html).toContain('Authenticator app (TOTP)');
    expect(html).toContain('Passkeys');
    expect(html).toContain('One-time recovery codes');
    expect(html).toContain('Change password');
    expect(html).toContain('Change email address');
    expect(html).not.toContain('workspace-header-title');
  });

  it('only signs out on confirmed logout or 401; stays signed in and shows error on failure', async () => {
    // 1. Confirmed 200 logout -> signedOut: true and CSRF token cleared
    setCsrfToken('active-token-1');
    const okResult = await performSignOut({
      logoutFn: async () => ({ message: 'Logged out' }),
    });
    expect(okResult).toEqual({ signedOut: true });
    expect(getCsrfToken()).toBeNull();

    // 2. Server returns 401 (session already gone) -> signedOut: true and CSRF token cleared
    setCsrfToken('active-token-2');
    const unauthResult = await performSignOut({
      logoutFn: async () => {
        throw new ApiClientError(401, 'UNAUTHORIZED', 'Unauthorized');
      },
    });
    expect(unauthResult).toEqual({ signedOut: true });
    expect(getCsrfToken()).toBeNull();

    // 3. Server error (500) -> stays signed in, preserves CSRF token, returns error message
    setCsrfToken('active-token-3');
    const onSignedOut = vi.fn();
    const serverErrorResult = await performSignOut({
      logoutFn: async () => {
        throw new ApiClientError(500, 'INTERNAL_ERROR', 'Database temporarily unavailable');
      },
    });
    expect(serverErrorResult).toEqual({
      signedOut: false,
      errorMessage: 'Database temporarily unavailable',
    });
    if (serverErrorResult.signedOut) {
      onSignedOut();
    }
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(getCsrfToken()).toBe('active-token-3');

    // 4. Network error -> stays signed in, preserves CSRF token, returns plain network message (not "Failed to fetch")
    const networkResult = await performSignOut({
      logoutFn: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(networkResult.signedOut).toBe(false);
    if (!networkResult.signedOut) {
      expect(networkResult.errorMessage).toBe(NETWORK_ERROR_MESSAGE);
      expect(networkResult.errorMessage).not.toContain('Failed to fetch');
    }
    expect(getCsrfToken()).toBe('active-token-3');

    // 5. CSRF failure handler reloads session state and surfaces "another tab" notice in AppShell & LoginPage
    const notices: Array<string | null> = [];
    const refreshSession = vi.fn(async () => {});
    handleCsrfSessionChange({
      setSessionNotice: (msg) => notices.push(msg),
      refreshSession,
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(notices).toEqual([CSRF_SESSION_CHANGED_MESSAGE]);

    const shellNoticeHtml = renderToStaticMarkup(
      createElement(AppShell, {
        me: sampleAdminMe,
        health: sampleHealth,
        currentPath: '/',
        pageTitle: 'Dashboard',
        onNavigate: () => {},
        onSignedOut: () => {},
        sessionNotice: CSRF_SESSION_CHANGED_MESSAGE,
        children: createElement(DashboardPage, {
          me: sampleAdminMe,
          health: sampleHealth,
          onNavigate: () => {},
        }),
      }),
    );
    expect(shellNoticeHtml).toContain('another tab');

    const loginNoticeHtml = renderToStaticMarkup(
      createElement(LoginPage, {
        onAuthenticated: async () => {},
        onNavigate: () => {},
        sessionNotice: CSRF_SESSION_CHANGED_MESSAGE,
      }),
    );
    expect(loginNoticeHtml).toContain('another tab');

    // 6. AppShell displays the error alert while keeping the user signed in
    const htmlWithError = renderToStaticMarkup(
      createElement(AppShell, {
        me: sampleAdminMe,
        health: sampleHealth,
        currentPath: '/',
        pageTitle: 'Dashboard',
        onNavigate: () => {},
        onSignedOut: () => {},
        initialSignOutError: 'Database temporarily unavailable',
        children: createElement(DashboardPage, {
          me: sampleAdminMe,
          health: sampleHealth,
          onNavigate: () => {},
        }),
      }),
    );
    expect(htmlWithError).toContain('role="alert"');
    expect(htmlWithError).toContain('Database temporarily unavailable');
    expect(htmlWithError).toContain('admin@clinic.example');

    // 7. 401 while app thinks it is signed in -> clears session, CSRF, and toasts, shows sign-in with short message
    setCsrfToken('active-csrf-before-401');
    const clearSession = vi.fn();
    const clearToasts = vi.fn();
    const setNotice = vi.fn();
    const navigate = vi.fn();

    const handled = handleSessionUnauthorized({
      isSignedIn: true,
      currentPathname: '/roles',
      clearSession,
      clearToasts,
      setSessionNotice: setNotice,
      navigate,
    });
    expect(handled).toBe(true);
    expect(getCsrfToken()).toBeNull();
    expect(clearToasts).toHaveBeenCalledTimes(1);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(setNotice).toHaveBeenCalledWith(SESSION_EXPIRED_MESSAGE);
    expect(navigate).toHaveBeenCalledWith('/login');

    const expiredLoginHtml = renderToStaticMarkup(
      createElement(LoginPage, {
        onAuthenticated: async () => {},
        onNavigate: () => {},
        sessionNotice: SESSION_EXPIRED_MESSAGE,
      }),
    );
    expect(expiredLoginHtml).toContain(SESSION_EXPIRED_MESSAGE);

    // When already anonymous, 401 handler is a no-op and does not clear toasts again
    const ignored = handleSessionUnauthorized({
      isSignedIn: false,
      currentPathname: '/login',
      clearSession,
      clearToasts,
      setSessionNotice: setNotice,
      navigate,
    });
    expect(ignored).toBe(false);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(clearToasts).toHaveBeenCalledTimes(1);

    // 8. Explicit sign-out cleanup clears CSRF, all active toasts, session notice, and navigates to /login
    setCsrfToken('active-csrf-before-signout');
    const signOutClearSession = vi.fn();
    const signOutClearToasts = vi.fn();
    const signOutSetNotice = vi.fn();
    const signOutNavigate = vi.fn();

    handleSignOutCleanup({
      clearSession: signOutClearSession,
      clearToasts: signOutClearToasts,
      setSessionNotice: signOutSetNotice,
      navigate: signOutNavigate,
    });
    expect(getCsrfToken()).toBeNull();
    expect(signOutClearToasts).toHaveBeenCalledTimes(1);
    expect(signOutSetNotice).toHaveBeenCalledWith(null);
    expect(signOutClearSession).toHaveBeenCalledTimes(1);
    expect(signOutNavigate).toHaveBeenCalledWith('/login');
  });

  it('keys authenticated AppShell and MFA views by user.id so switching accounts in another tab clears stale page state', () => {
    const common = {
      health: sampleHealth,
      pathname: '/branches',
      sessionNotice: CSRF_SESSION_CHANGED_MESSAGE,
      onDismissSessionNotice: () => {},
      onNavigate: () => {},
      onRefreshSession: async () => {},
      onVerifiedOrEnrolled: async () => {},
      onSignedOut: () => {},
    };

    const userAView = renderAuthenticatedSession({ ...common, me: sampleAdminMe });
    const userBView = renderAuthenticatedSession({ ...common, me: sampleBranchHrMe });
    const userAChallenge = renderAuthenticatedSession({
      ...common,
      me: { ...sampleAdminMe, mfaStatus: 'pending_challenge' },
    });
    const userBSetup = renderAuthenticatedSession({
      ...common,
      me: { ...sampleBranchHrMe, mfaStatus: 'pending_setup' },
    });

    expect(userAView.key).toBe(sampleAdminMe.user.id);
    expect(userBView.key).toBe(sampleBranchHrMe.user.id);
    expect(userAView.key).not.toBe(userBView.key);
    expect(userAChallenge.key).toBe(sampleAdminMe.user.id);
    expect(userBSetup.key).toBe(sampleBranchHrMe.user.id);
  });

  it('ships identical Outfit SIL OFL 1.1 licence files in both src/styles/fonts and public/fonts for builds', () => {
    const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const srcOfl = fs.readFileSync(path.join(webRoot, 'src/styles/fonts/OFL.txt'), 'utf8');
    const publicOfl = fs.readFileSync(path.join(webRoot, 'public/fonts/OFL.txt'), 'utf8');

    expect(srcOfl).toContain('The Outfit Project Authors');
    expect(srcOfl).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(publicOfl).toBe(srcOfl);
  });

  it('ships identical Inter SIL OFL 1.1 licence files in both src/styles/fonts and public/fonts for builds', () => {
    const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const srcOfl = fs.readFileSync(path.join(webRoot, 'src/styles/fonts/INTER-OFL.txt'), 'utf8');
    const publicOfl = fs.readFileSync(path.join(webRoot, 'public/fonts/INTER-OFL.txt'), 'utf8');

    expect(srcOfl).toContain('The Inter Project Authors');
    expect(srcOfl).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(publicOfl).toBe(srcOfl);
  });
});
