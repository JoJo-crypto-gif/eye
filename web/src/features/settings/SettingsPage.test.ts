import type { AuthMeResponse } from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { FloatingField } from '../../components/FloatingField.js';
import { cssDurationToMs } from '../../styles/motion-utils.js';
import {
  DEFAULT_UI_PREFERENCES,
  getUiPreferences,
  resetUiPreferences,
  sanitizeUiPreferences,
  setUiPreferences,
} from './preferences.js';
import { SettingsPage } from './SettingsPage.js';

const MOCK_ME: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: {
    id: '01950000-0000-7000-8000-000000000001',
    email: 'admin@clinic.example',
  },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000010',
      roleSlug: 'admin',
      branchId: null,
      branchName: null,
      permissions: ['platform.branches.read', 'platform.branches.manage'],
    },
    {
      roleId: '01950000-0000-7000-8000-000000000011',
      roleSlug: 'hr',
      branchId: '01950000-0000-7000-8000-000000000101',
      branchName: 'Main Eye Clinic',
      permissions: ['hr.staff.read'],
    },
  ],
  mfa: {
    totpEnabled: true,
    passkeyCount: 2,
    mfaRequiredByRole: true,
  },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

describe('UI display settings, preference sanitization, and motion duration parsing', () => {
  afterEach(() => {
    resetUiPreferences();
  });

  it('sanitizes untrusted preference values strictly against allowlists', () => {
    expect(DEFAULT_UI_PREFERENCES.radius).toBe('rounded');
    expect(sanitizeUiPreferences(null)).toEqual(DEFAULT_UI_PREFERENCES);
    expect(
      sanitizeUiPreferences({
        appearance: 'neon',
        contrast: 'extreme',
        motion: 'turbo',
        size: 'huge',
        density: 'micro',
        radius: 'ultra',
        layoutWidth: 'giant',
        underlineLinks: 'yes',
      }),
    ).toEqual(DEFAULT_UI_PREFERENCES);

    expect(
      sanitizeUiPreferences({
        appearance: 'dark',
        contrast: 'high',
        motion: 'reduced',
        size: 'large',
        density: 'compact',
        radius: 'rounded',
        layoutWidth: 'boxed',
        underlineLinks: true,
      }),
    ).toEqual({
      appearance: 'dark',
      contrast: 'high',
      motion: 'reduced',
      size: 'large',
      density: 'compact',
      radius: 'rounded',
      layoutWidth: 'boxed',
      underlineLinks: true,
    });
  });

  it('updates and resets in-memory UI preferences cleanly without localStorage/sessionStorage', () => {
    const updated = setUiPreferences({
      appearance: 'dark',
      contrast: 'high',
      motion: 'reduced',
      size: 'large',
      density: 'compact',
      radius: 'subtle',
      layoutWidth: 'boxed',
      underlineLinks: true,
    });
    expect(updated.appearance).toBe('dark');
    expect(updated.motion).toBe('reduced');
    expect(updated.radius).toBe('subtle');
    expect(getUiPreferences().contrast).toBe('high');

    const reset = resetUiPreferences();
    expect(reset).toEqual(DEFAULT_UI_PREFERENCES);
    expect(getUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it('renders separated Settings categories (Appearance, Accessibility, Account) with accessible option buttons', () => {
    const appearanceHtml = renderToStaticMarkup(
      createElement(SettingsPage, { me: MOCK_ME, initialSection: 'appearance' }),
    );
    expect(appearanceHtml).toContain('aria-label="Settings sections"');
    expect(appearanceHtml).toContain('Appearance');
    expect(appearanceHtml).toContain('Accessibility');
    expect(appearanceHtml).toContain('Account');
    expect(appearanceHtml).toContain('role="radiogroup"');
    expect(appearanceHtml).toContain('aria-label="Appearance theme"');
    expect(appearanceHtml).toContain('aria-label="Corner radius style"');
    expect(appearanceHtml).toContain('Layout density');
    expect(appearanceHtml).toContain('Workspace width');
    expect(appearanceHtml).toContain('Live preview');
    expect(appearanceHtml).toContain('Reset to defaults');

    const a11yHtml = renderToStaticMarkup(
      createElement(SettingsPage, { me: MOCK_ME, initialSection: 'accessibility' }),
    );
    expect(a11yHtml).toContain('Accessibility &amp; readability');
    expect(a11yHtml).toContain('role="switch"');
    expect(a11yHtml).toContain('High contrast');
    expect(a11yHtml).toContain('Always underline navigation links');
    expect(a11yHtml).toContain('Reduced motion');
    expect(a11yHtml).toContain('aria-label="Reduced motion preference"');
    expect(a11yHtml).toContain('Text &amp; control size');

    const accountHtml = renderToStaticMarkup(
      createElement(SettingsPage, {
        me: MOCK_ME,
        initialSection: 'account',
        onNavigate: () => {},
      }),
    );
    expect(accountHtml).toContain('Account &amp; access');
    expect(accountHtml).toContain('admin@clinic.example');
    expect(accountHtml).toContain('admin · All branches');
    expect(accountHtml).toContain('hr · Main Eye Clinic');
    expect(accountHtml).toContain('Authenticator app active · 2 passkeys');
    expect(accountHtml).toContain('Session policy');
    expect(accountHtml).toContain('Manage account &amp; security');
  });

  it('parses both millisecond and minified second CSS duration tokens accurately', () => {
    expect(cssDurationToMs('150ms', 200)).toBe(150);
    expect(cssDurationToMs('.15s', 200)).toBe(150);
    expect(cssDurationToMs('0.25s', 200)).toBe(250);
    expect(cssDurationToMs('', 150)).toBe(150);
  });

  it('renders Transitions.dev floating-label hooks, placeholder=" ", and data-valid confirmation', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(FloatingField, {
        id: 'test-email',
        name: 'email',
        type: 'email',
        label: 'Work email',
        value: '',
        onChange: () => {},
        hint: 'Enter your work email',
        validHint: 'Looks good',
        required: true,
      }),
    );
    expect(emptyHtml).toContain('t-float-field');
    expect(emptyHtml).toContain('t-float-input');
    expect(emptyHtml).toContain('t-float-label');
    expect(emptyHtml).toContain('placeholder=" "');
    expect(emptyHtml).toContain('t-float-help');
    expect(emptyHtml).not.toContain('data-valid=');

    const validHtml = renderToStaticMarkup(
      createElement(FloatingField, {
        id: 'test-email',
        name: 'email',
        type: 'email',
        label: 'Work email',
        value: 'doctor@clinic.example',
        onChange: () => {},
        hint: 'Enter your work email',
        validHint: 'Looks good',
        required: true,
      }),
    );
    expect(validHtml).toContain('data-valid=""');
  });
});
