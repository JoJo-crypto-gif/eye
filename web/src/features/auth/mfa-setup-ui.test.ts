import { ADMIN_ROLE_SLUG, type AuthMeResponse } from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { applyMfaEnrolmentResult, MfaSetupFlow } from './components/MfaSetupFlow.js';
import { AccountSecurityPage } from './pages/AccountSecurityPage.js';

describe('MFA enrolment UI state & email-based Admin MFA reset form', () => {
  it('shows Cancel setup before enrolment and hides Cancel setup while recovery codes are shown', () => {
    const beforeHtml = renderToStaticMarkup(
      createElement(MfaSetupFlow, {
        mode: 'manage',
        allowTotp: true,
        allowPasskey: false,
        cancelLabel: 'Cancel setup',
        onCancel: () => {},
        onCompleted: () => {},
      }),
    );
    expect(beforeHtml).toContain('Cancel setup');
    expect(beforeHtml).toContain('Set up authenticator app');

    const codes = [
      'AAAA-BBBB-CCCC-DDDD',
      'EEEE-FFFF-GGGG-HHHH',
      'JJJJ-KKKK-LLLL-MMMM',
    ];
    const duringCodesHtml = renderToStaticMarkup(
      createElement(MfaSetupFlow, {
        mode: 'manage',
        allowTotp: true,
        allowPasskey: false,
        cancelLabel: 'Cancel setup',
        onCancel: () => {},
        onCompleted: () => {},
        initialRecoveryCodes: codes,
      }),
    );
    expect(duringCodesHtml).toContain('Save your recovery codes now');
    expect(duringCodesHtml).toContain('AAAA-BBBB-CCCC-DDDD');
    expect(duringCodesHtml).toContain('Done — I saved my recovery codes');
    expect(duringCodesHtml).not.toContain('Cancel setup');
  });

  it('invokes onEnrolled immediately when recovery codes are returned while deferring onCompleted until acknowledged', async () => {
    const callOrder: string[] = [];
    const showRecoveryCodes = vi.fn(() => {
      callOrder.push('showRecoveryCodes');
    });
    const onEnrolled = vi.fn(async () => {
      callOrder.push('onEnrolled');
    });
    const onCompleted = vi.fn(async () => {
      callOrder.push('onCompleted');
    });

    await applyMfaEnrolmentResult({
      factor: 'totp',
      recoveryCodes: ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH'],
      showRecoveryCodes,
      onEnrolled,
      onCompleted,
    });

    // Status & recovery-code count refresh happens IMMEDIATELY while recovery codes remain on screen
    expect(callOrder).toEqual(['showRecoveryCodes', 'onEnrolled']);
    expect(onEnrolled).toHaveBeenCalledWith({
      factor: 'totp',
      recoveryCodes: ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH'],
      rotatedToVerified: false,
    });
    expect(onCompleted).not.toHaveBeenCalled();

    // When no new recovery codes are returned (second factor), both onEnrolled and onCompleted run immediately
    const secondFactorOrder: string[] = [];
    await applyMfaEnrolmentResult({
      factor: 'passkey',
      recoveryCodes: null,
      showRecoveryCodes: () => {
        secondFactorOrder.push('showRecoveryCodes');
      },
      onEnrolled: async () => {
        secondFactorOrder.push('onEnrolled');
      },
      onCompleted: async () => {
        secondFactorOrder.push('onCompleted');
      },
    });
    expect(secondFactorOrder).toEqual(['onEnrolled', 'onCompleted']);
  });

  it('renders an email address input (not a UUID input) for Admin MFA reset', () => {
    const adminMe: AuthMeResponse = {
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
          permissions: ['auth.roles.manage'],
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

    const html = renderToStaticMarkup(
      createElement(AccountSecurityPage, {
        me: adminMe,
        health: { kind: 'ok', data: { status: 'ok', timestamp: '2026-12-29T08:00:00.000Z', database: 'up' } },
        onRefreshMe: async () => {},
        onSignedOut: () => {},
      }),
    );

    expect(html).toContain('Target user email');
    expect(html).toContain('id="admin-reset-email"');
    expect(html).toContain('type="email"');
    expect(html).not.toContain('Target user ID (UUID)');
  });
});
