import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { cssDurationToMs } from '../../styles/motion-utils.js';
import {
  DEFAULT_UI_PREFERENCES,
  getUiPreferences,
  resetUiPreferences,
  sanitizeUiPreferences,
  setUiPreferences,
} from './preferences.js';
import { SettingsPage } from './SettingsPage.js';

describe('UI display settings, preference sanitization, and motion duration parsing', () => {
  afterEach(() => {
    resetUiPreferences();
  });

  it('sanitizes untrusted preference values strictly against allowlists', () => {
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

  it('renders accessible Settings controls for appearance, corner style, contrast, motion, sizing, and preview', () => {
    const html = renderToStaticMarkup(createElement(SettingsPage));

    expect(html).toContain('Appearance &amp; contrast');
    expect(html).toContain('aria-label="Appearance theme"');
    expect(html).toContain('aria-label="Corner radius style"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('High contrast');
    expect(html).toContain('Always underline navigation links');
    expect(html).toContain('Reduced motion');
    expect(html).toContain('aria-label="Reduced motion preference"');
    expect(html).toContain('Text &amp; control size');
    expect(html).toContain('Layout density');
    expect(html).toContain('Workspace width');
    expect(html).toContain('Live preview');
    expect(html).toContain('Reset to defaults');
  });

  it('parses both millisecond and minified second CSS duration tokens accurately', () => {
    expect(cssDurationToMs('150ms', 200)).toBe(150);
    expect(cssDurationToMs('.15s', 200)).toBe(150);
    expect(cssDurationToMs('0.25s', 200)).toBe(250);
    expect(cssDurationToMs('', 150)).toBe(150);
  });
});
