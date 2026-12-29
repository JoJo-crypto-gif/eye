import { ADMIN_ROLE_SLUG, type AuthMeResponse } from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountSecurityPage } from '../features/auth/pages/AccountSecurityPage.js';
import { DashboardPage } from '../features/dashboard/DashboardPage.js';
import { AppShell } from './AppShell.js';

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
      permissions: ['auth.roles.read', 'auth.roles.manage'],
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

const sampleHealth = {
  kind: 'ok' as const,
  data: {
    status: 'ok' as const,
    timestamp: '2026-12-29T10:00:00.000Z',
    database: 'up' as const,
  },
};

describe('ERP AppShell layout with sidebar, mobile drawer, Dashboard, and Account', () => {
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
    expect(html).toContain('href="/account"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('Welcome back');
    expect(html).toContain('admin@clinic.example');
    expect(html).toContain('Sign out');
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
});
