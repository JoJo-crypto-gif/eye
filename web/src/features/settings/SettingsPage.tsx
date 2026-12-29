import { useId, useState } from 'react';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { ToggleSwitch } from '../../components/ToggleSwitch.js';
import { SlidingTabs } from '../auth/components/SlidingTabs.js';
import {
  DEFAULT_UI_PREFERENCES,
  useUiPreferences,
  type AppearancePreference,
  type DensityPreference,
  type LayoutWidthPreference,
  type MotionPreference,
  type RadiusPreference,
  type SizePreference,
} from './preferences.js';

function getOsReducedMotionLabel(): string {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'Matches your device setting';
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'Your device currently requests reduced motion'
    : 'Your device currently allows standard motion';
}

export function SettingsPage() {
  const { preferences, updatePreferences, resetPreferences } = useUiPreferences();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [previewSampleInput, setPreviewSampleInput] = useState('Main Eye Clinic');

  const highContrastLabelId = useId();
  const highContrastDescId = useId();
  const underlineLabelId = useId();
  const underlineDescId = useId();

  const isDefault =
    preferences.appearance === DEFAULT_UI_PREFERENCES.appearance &&
    preferences.contrast === DEFAULT_UI_PREFERENCES.contrast &&
    preferences.motion === DEFAULT_UI_PREFERENCES.motion &&
    preferences.size === DEFAULT_UI_PREFERENCES.size &&
    preferences.density === DEFAULT_UI_PREFERENCES.density &&
    preferences.radius === DEFAULT_UI_PREFERENCES.radius &&
    preferences.layoutWidth === DEFAULT_UI_PREFERENCES.layoutWidth &&
    preferences.underlineLinks === DEFAULT_UI_PREFERENCES.underlineLinks;

  function handleReset() {
    resetPreferences();
    setStatusMessage('Display and accessibility settings restored to defaults.');
  }

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Settings"
        description="Customize appearance, contrast, reduced motion, corner style, text sizing, and density."
        actions={
          <button
            type="button"
            className="btn btn--secondary btn--sm t-press t-focus-ring"
            onClick={handleReset}
            disabled={isDefault}
          >
            Reset to defaults
          </button>
        }
      />

      {statusMessage ? (
        <AlertBanner kind="success" onDismiss={() => setStatusMessage(null)}>
          {statusMessage}
        </AlertBanner>
      ) : null}

      <div className="panel-grid">
        <section className="security-card" aria-labelledby="settings-appearance-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="settings-appearance-heading">Appearance &amp; contrast</h2>
              <p className="security-card-sub">
                Theme, corner geometry, contrast, and link visibility
              </p>
            </div>
            <span className="status-badge" data-state="neutral">
              Applies immediately
            </span>
          </div>

          <div className="settings-list">
            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label">Appearance</span>
                <p className="settings-row-desc">
                  Choose light surfaces, dark surfaces, or follow your operating system.
                </p>
              </div>
              <div className="settings-row-control">
                <SlidingTabs<AppearancePreference>
                  ariaLabel="Appearance theme"
                  value={preferences.appearance}
                  onChange={(appearance) => {
                    updatePreferences({ appearance });
                    setStatusMessage(null);
                  }}
                  options={[
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' },
                    { value: 'system', label: 'System' },
                  ]}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label">Corner style</span>
                <p className="settings-row-desc">
                  Adjust border radius across cards, buttons, inputs, and dialogs.
                </p>
              </div>
              <div className="settings-row-control">
                <SlidingTabs<RadiusPreference>
                  ariaLabel="Corner radius style"
                  value={preferences.radius}
                  onChange={(radius) => {
                    updatePreferences({ radius });
                    setStatusMessage(null);
                  }}
                  options={[
                    { value: 'sharp', label: 'Sharp' },
                    { value: 'subtle', label: 'Subtle' },
                    { value: 'rounded', label: 'Rounded' },
                  ]}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label" id={highContrastLabelId}>
                  High contrast
                </span>
                <p className="settings-row-desc" id={highContrastDescId}>
                  Strengthens text, control borders, dividers, and keyboard focus outlines.
                </p>
              </div>
              <div className="settings-row-control">
                <ToggleSwitch
                  id="setting-high-contrast"
                  checked={preferences.contrast === 'high'}
                  onChange={(enabled) => {
                    updatePreferences({ contrast: enabled ? 'high' : 'standard' });
                    setStatusMessage(null);
                  }}
                  ariaLabelledBy={highContrastLabelId}
                  ariaDescribedBy={highContrastDescId}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label" id={underlineLabelId}>
                  Always underline navigation links
                </span>
                <p className="settings-row-desc" id={underlineDescId}>
                  Keeps underlines visible on navigation and inline links so links never rely on
                  colour alone.
                </p>
              </div>
              <div className="settings-row-control">
                <ToggleSwitch
                  id="setting-underline-links"
                  checked={preferences.underlineLinks}
                  onChange={(underlineLinks) => {
                    updatePreferences({ underlineLinks });
                    setStatusMessage(null);
                  }}
                  ariaLabelledBy={underlineLabelId}
                  ariaDescribedBy={underlineDescId}
                />
              </div>
            </div>
          </div>
        </section>

        <section className="security-card" aria-labelledby="settings-motion-sizing-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="settings-motion-sizing-heading">Motion &amp; sizing</h2>
              <p className="security-card-sub">
                Transitions.dev motion controls, text scale, density, and container width
              </p>
            </div>
            <span
              className="status-badge"
              data-state={preferences.motion === 'reduced' ? 'info' : 'neutral'}
            >
              {preferences.motion === 'reduced'
                ? 'Reduced motion on'
                : preferences.motion === 'full'
                  ? 'Animations on'
                  : 'System motion'}
            </span>
          </div>

          <div className="settings-list">
            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label">Reduced motion</span>
                <p className="settings-row-desc">
                  Turns off spatial motion, blur, and shake effects. {getOsReducedMotionLabel()}.
                </p>
              </div>
              <div className="settings-row-control">
                <SlidingTabs<MotionPreference>
                  ariaLabel="Reduced motion preference"
                  value={preferences.motion}
                  onChange={(motion) => {
                    updatePreferences({ motion });
                    setStatusMessage(null);
                  }}
                  options={[
                    { value: 'system', label: 'System' },
                    { value: 'full', label: 'Off' },
                    { value: 'reduced', label: 'On' },
                  ]}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label">Text &amp; control size</span>
                <p className="settings-row-desc">
                  Scales text and form controls cleanly across desktop and phone viewports.
                </p>
              </div>
              <div className="settings-row-control">
                <SlidingTabs<SizePreference>
                  ariaLabel="Text and control sizing"
                  value={preferences.size}
                  onChange={(size) => {
                    updatePreferences({ size });
                    setStatusMessage(null);
                  }}
                  options={[
                    { value: 'compact', label: 'Compact' },
                    { value: 'default', label: 'Default' },
                    { value: 'large', label: 'Large' },
                  ]}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label">Layout density</span>
                <p className="settings-row-desc">
                  Tighten card padding and table rows for high-volume reception desks.
                </p>
              </div>
              <div className="settings-row-control">
                <SlidingTabs<DensityPreference>
                  ariaLabel="Layout spacing density"
                  value={preferences.density}
                  onChange={(density) => {
                    updatePreferences({ density });
                    setStatusMessage(null);
                  }}
                  options={[
                    { value: 'comfortable', label: 'Comfortable' },
                    { value: 'compact', label: 'Compact' },
                  ]}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-label">Workspace width</span>
                <p className="settings-row-desc">
                  Use full monitor width or constrain the shell to a centered frame.
                </p>
              </div>
              <div className="settings-row-control">
                <SlidingTabs<LayoutWidthPreference>
                  ariaLabel="Workspace layout width"
                  value={preferences.layoutWidth}
                  onChange={(layoutWidth) => {
                    updatePreferences({ layoutWidth });
                    setStatusMessage(null);
                  }}
                  options={[
                    { value: 'full', label: 'Full' },
                    { value: 'boxed', label: 'Boxed' },
                  ]}
                />
              </div>
            </div>
          </div>
        </section>

        <section className="security-card panel-full" aria-labelledby="settings-preview-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="settings-preview-heading">Live preview</h2>
              <p className="security-card-sub">
                Preferences are stored only as non-sensitive display enums in this browser
              </p>
            </div>
          </div>

          <div className="settings-preview-box">
            <div className="btn-row">
              <button type="button" className="btn btn--primary btn--sm t-press t-focus-ring">
                Primary action
              </button>
              <button type="button" className="btn btn--secondary btn--sm t-press t-focus-ring">
                Secondary action
              </button>
              <button type="button" className="btn btn--danger btn--sm t-press t-focus-ring">
                Destructive action
              </button>
            </div>

            <div className="field" style={{ marginBlockEnd: 0, maxWidth: '24rem' }}>
              <label htmlFor="settings-preview-input">Sample input</label>
              <input
                id="settings-preview-input"
                type="text"
                className="input-control input-control--sm t-focus-ring"
                value={previewSampleInput}
                onChange={(event) => setPreviewSampleInput(event.target.value)}
              />
            </div>

            <div className="btn-row" aria-label="Semantic status badges preview">
              <span className="status-badge" data-state="ok">
                Active
              </span>
              <span className="status-badge" data-state="warn">
                Warning
              </span>
              <span className="status-badge" data-state="error">
                Error
              </span>
              <span className="status-badge" data-state="info">
                Info
              </span>
              <span className="status-badge" data-state="neutral">
                Inactive
              </span>
            </div>

            <div className="settings-swatches" aria-label="Brand token swatches">
              <span className="settings-swatch">
                <span
                  className="settings-swatch-dot"
                  style={{ background: 'var(--brand-orange)' }}
                  aria-hidden="true"
                />
                Brand orange
              </span>
              <span className="settings-swatch">
                <span
                  className="settings-swatch-dot"
                  style={{ background: 'var(--surface)' }}
                  aria-hidden="true"
                />
                Surface
              </span>
              <span className="settings-swatch">
                <span
                  className="settings-swatch-dot"
                  style={{ background: 'var(--ink)' }}
                  aria-hidden="true"
                />
                Primary ink
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
