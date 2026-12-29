import type { AuthMeResponse } from '@eye-clinic/shared';
import { useId, useRef, useState } from 'react';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { ToggleSwitch } from '../../components/ToggleSwitch.js';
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

export type SettingsSection = 'appearance' | 'accessibility' | 'account';

export type SettingsPageProps = {
  me?: AuthMeResponse;
  onNavigate?: (path: string) => void;
  /** Optional initial section (useful for deep links and render tests). */
  initialSection?: SettingsSection;
};

type OptionItem<TValue extends string> = {
  value: TValue;
  label: string;
};

function OptionButtonGroup<TValue extends string>({
  ariaLabel,
  options,
  value,
  onChange,
}: {
  ariaLabel: string;
  options: ReadonlyArray<OptionItem<TValue>>;
  value: TValue;
  onChange: (next: TValue) => void;
}) {
  const buttonRefs = useRef<Map<TValue, HTMLButtonElement>>(new Map());

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (index + delta + options.length) % options.length;
    const nextOption = options[nextIndex];
    if (!nextOption) return;
    onChange(nextOption.value);
    buttonRefs.current.get(nextOption.value)?.focus();
  }

  return (
    <div className="option-group" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              if (node) {
                buttonRefs.current.set(option.value, node);
              } else {
                buttonRefs.current.delete(option.value);
              }
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={`option-btn t-press t-focus-ring${selected ? ' is-active' : ''}`}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function getOsReducedMotionLabel(): string {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'Matches your device setting';
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'Your device currently requests reduced motion'
    : 'Your device currently allows standard motion';
}

function formatRoleScope(roleSlug: string, branchName: string | null): string {
  return `${roleSlug} · ${branchName ?? 'All branches'}`;
}

const SETTINGS_SECTIONS: ReadonlyArray<{
  id: SettingsSection;
  label: string;
  subtitle: string;
}> = [
  { id: 'appearance', label: 'Appearance', subtitle: 'Theme, corners, density & width' },
  { id: 'accessibility', label: 'Accessibility', subtitle: 'Contrast, motion, text scale & links' },
  { id: 'account', label: 'Account', subtitle: 'Profile, roles, MFA & session policy' },
];

function SectionNavIcon({ id }: { id: SettingsSection }) {
  if (id === 'appearance') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="3.25" />
        <path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M15.3 4.7l-1.25 1.25M5.95 14.05 4.7 15.3" />
      </svg>
    );
  }
  if (id === 'accessibility') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="7.5" />
        <path d="M10 2.5v15" />
        <path d="M10 6.5a3.5 3.5 0 0 1 0 7" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="6.75" r="3.25" />
      <path d="M3.75 17a6.25 6.25 0 0 1 12.5 0" />
    </svg>
  );
}

const THEME_OPTIONS: ReadonlyArray<{
  value: AppearancePreference;
  label: string;
  desc: string;
}> = [
  { value: 'light', label: 'Light', desc: 'Crisp white & neutral surfaces' },
  { value: 'dark', label: 'Dark', desc: 'Low-glare charcoal surfaces' },
  { value: 'system', label: 'System', desc: 'Follow your operating system' },
];

export function SettingsPage({
  me,
  onNavigate,
  initialSection = 'appearance',
}: SettingsPageProps) {
  const { preferences, updatePreferences, resetPreferences } = useUiPreferences();
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [previewSampleInput, setPreviewSampleInput] = useState('Main Eye Clinic');

  const highContrastLabelId = useId();
  const highContrastDescId = useId();
  const underlineLabelId = useId();
  const underlineDescId = useId();
  const previewInputId = useId();
  const themeRefs = useRef<Map<AppearancePreference, HTMLButtonElement>>(new Map());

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

  function handleThemeKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (index + delta + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    const nextOption = THEME_OPTIONS[nextIndex];
    if (!nextOption) return;
    updatePreferences({ appearance: nextOption.value });
    setStatusMessage(null);
    themeRefs.current.get(nextOption.value)?.focus();
  }

  const hasAnyMfa = Boolean(me && (me.mfa.totpEnabled || me.mfa.passkeyCount > 0));
  const mfaSummary = me
    ? [
        me.mfa.totpEnabled ? 'Authenticator app active' : 'Authenticator app off',
        `${me.mfa.passkeyCount} ${me.mfa.passkeyCount === 1 ? 'passkey' : 'passkeys'}`,
      ].join(' · ')
    : null;

  const livePreviewCard = (
    <section className="security-card" aria-labelledby="settings-preview-heading">
      <div className="security-card-header">
        <div className="security-card-title-group">
          <h2 id="settings-preview-heading">Live preview</h2>
          <p className="security-card-sub">
            Changes apply immediately and store only non-sensitive display enums in this browser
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
          <label htmlFor={previewInputId}>Sample input</label>
          <input
            id={previewInputId}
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
  );

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Settings"
        description="Manage workspace appearance, accessibility preferences, and account overview."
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

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings categories">
          <div className="settings-nav-list" role="tablist" aria-label="Settings sections">
            {SETTINGS_SECTIONS.map((section) => {
              const isSelected = activeSection === section.id;
              return (
                <button
                  key={section.id}
                  id={`settings-tab-${section.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`settings-panel-${section.id}`}
                  className={`settings-nav-card t-press t-focus-ring${isSelected ? ' is-active' : ''}`}
                  onClick={() => setActiveSection(section.id)}
                >
                  <span className="settings-nav-icon" aria-hidden="true">
                    <SectionNavIcon id={section.id} />
                  </span>
                  <span className="settings-nav-text">
                    <span className="settings-nav-title">{section.label}</span>
                    <span className="settings-nav-sub">{section.subtitle}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="settings-content">
          {activeSection === 'appearance' ? (
            <div
              id="settings-panel-appearance"
              role="tabpanel"
              aria-labelledby="settings-tab-appearance"
              className="settings-pane"
            >
              <section className="security-card" aria-labelledby="settings-theme-heading">
                <div className="security-card-header">
                  <div className="security-card-title-group">
                    <h2 id="settings-theme-heading">Appearance</h2>
                    <p className="security-card-sub">
                      Select light mode, dark mode, or automatically follow your device theme
                    </p>
                  </div>
                  <span className="status-badge" data-state="neutral">
                    Applies immediately
                  </span>
                </div>

                <div
                  className="theme-card-grid"
                  role="radiogroup"
                  aria-label="Appearance theme"
                >
                  {THEME_OPTIONS.map((option, index) => {
                    const selected = preferences.appearance === option.value;
                    return (
                      <button
                        key={option.value}
                        ref={(node) => {
                          if (node) {
                            themeRefs.current.set(option.value, node);
                          } else {
                            themeRefs.current.delete(option.value);
                          }
                        }}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                        className={`theme-card t-press t-focus-ring${selected ? ' is-active' : ''}`}
                        onClick={() => {
                          updatePreferences({ appearance: option.value });
                          setStatusMessage(null);
                        }}
                        onKeyDown={(event) => handleThemeKeyDown(event, index)}
                      >
                        <span
                          className={`theme-card-preview theme-card-preview--${option.value}`}
                          aria-hidden="true"
                        >
                          <span className="theme-preview-rail">
                            <span className="theme-preview-accent" />
                            <span className="theme-preview-line" />
                            <span className="theme-preview-line" />
                          </span>
                          <span className="theme-preview-canvas">
                            <span className="theme-preview-bar" />
                            <span className="theme-preview-cards">
                              <span className="theme-preview-tile" />
                              <span className="theme-preview-tile" />
                            </span>
                          </span>
                        </span>
                        <span className="theme-card-foot">
                          <span className="theme-card-meta">
                            <span className="theme-card-label">{option.label}</span>
                            <span className="theme-card-desc">{option.desc}</span>
                          </span>
                          <span className="theme-card-radio" aria-hidden="true" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="security-card" aria-labelledby="settings-layout-heading">
                <div className="security-card-header">
                  <div className="security-card-title-group">
                    <h2 id="settings-layout-heading">Layout &amp; geometry</h2>
                    <p className="security-card-sub">
                      Fine-tune corner sharpness, table/card spacing, and shell width
                    </p>
                  </div>
                </div>

                <div className="settings-list">
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Corner style</span>
                      <p className="settings-row-desc">
                        Adjust border radius across cards, buttons, inputs, and dialogs.
                      </p>
                    </div>
                    <div className="settings-row-control">
                      <OptionButtonGroup<RadiusPreference>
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
                      <span className="settings-row-label">Layout density</span>
                      <p className="settings-row-desc">
                        Tighten card padding and table rows for high-volume reception desks.
                      </p>
                    </div>
                    <div className="settings-row-control">
                      <OptionButtonGroup<DensityPreference>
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
                      <OptionButtonGroup<LayoutWidthPreference>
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

              {livePreviewCard}
            </div>
          ) : null}

          {activeSection === 'accessibility' ? (
            <div
              id="settings-panel-accessibility"
              role="tabpanel"
              aria-labelledby="settings-tab-accessibility"
              className="settings-pane"
            >
              <section className="security-card" aria-labelledby="settings-vision-heading">
                <div className="security-card-header">
                  <div className="security-card-title-group">
                    <h2 id="settings-vision-heading">Accessibility &amp; readability</h2>
                    <p className="security-card-sub">
                      Strengthen contrast, adjust text scale, and keep link affordances clear
                    </p>
                  </div>
                </div>

                <div className="settings-list">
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
                      <span className="settings-row-label">Text &amp; control size</span>
                      <p className="settings-row-desc">
                        Scales typography and form controls cleanly across desktop and phone views.
                      </p>
                    </div>
                    <div className="settings-row-control">
                      <OptionButtonGroup<SizePreference>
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
                      <span className="settings-row-label" id={underlineLabelId}>
                        Always underline navigation links
                      </span>
                      <p className="settings-row-desc" id={underlineDescId}>
                        Keeps underlines visible on navigation and inline links so links never rely
                        on colour alone.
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

              <section className="security-card" aria-labelledby="settings-motion-heading">
                <div className="security-card-header">
                  <div className="security-card-title-group">
                    <h2 id="settings-motion-heading">Motion</h2>
                    <p className="security-card-sub">
                      Control Transitions.dev micro-interactions independently of system settings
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
                        Turns off spatial motion, blur, and shake effects.{' '}
                        {getOsReducedMotionLabel()}.
                      </p>
                    </div>
                    <div className="settings-row-control">
                      <OptionButtonGroup<MotionPreference>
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
                </div>
              </section>

              {livePreviewCard}
            </div>
          ) : null}

          {activeSection === 'account' ? (
            <div
              id="settings-panel-account"
              role="tabpanel"
              aria-labelledby="settings-tab-account"
              className="settings-pane"
            >
              <section className="security-card" aria-labelledby="settings-account-heading">
                <div className="security-card-header">
                  <div className="security-card-title-group">
                    <h2 id="settings-account-heading">Account &amp; access</h2>
                    <p className="security-card-sub">
                      Signed-in identity, clinic branch scopes, and server-enforced roles
                    </p>
                  </div>
                  {me ? (
                    <span className="status-badge" data-state={hasAnyMfa ? 'ok' : 'warn'}>
                      {hasAnyMfa ? 'MFA active' : 'MFA off'}
                    </span>
                  ) : null}
                </div>

                <div className="settings-list">
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Work email</span>
                      <p className="settings-row-desc">
                        {me ? me.user.email : 'Sign in to view your workspace account details.'}
                      </p>
                    </div>
                    {onNavigate ? (
                      <div className="settings-row-control">
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm t-press t-focus-ring"
                          onClick={() => onNavigate('/account')}
                        >
                          Change email
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Assigned roles &amp; branch scope</span>
                      <p className="settings-row-desc">
                        Checked on every server request. Role assignments are managed by an
                        administrator.
                      </p>
                      {me && me.assignments.length > 0 ? (
                        <ul
                          className="role-chip-list"
                          aria-label="Account role assignments"
                          style={{ marginBlockStart: '0.5rem' }}
                        >
                          {me.assignments.map((assignment) => (
                            <li
                              key={`${assignment.roleId}:${assignment.branchId ?? 'all'}`}
                              className={`role-chip${assignment.branchId === null ? ' role-chip--brand' : ''}`}
                            >
                              {formatRoleScope(assignment.roleSlug, assignment.branchName)}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                </div>
              </section>

              <section className="security-card" aria-labelledby="settings-security-heading">
                <div className="security-card-header">
                  <div className="security-card-title-group">
                    <h2 id="settings-security-heading">Security &amp; sessions</h2>
                    <p className="security-card-sub">
                      Multi-factor authentication, credentials, and session timeout rules
                    </p>
                  </div>
                </div>

                <div className="settings-list">
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Multi-factor authentication</span>
                      <p className="settings-row-desc">
                        {mfaSummary
                          ? `${mfaSummary}${me?.mfa.mfaRequiredByRole ? ' · Required by your role' : ''}`
                          : 'Configure authenticator app (TOTP), passkeys, and one-time recovery codes.'}
                      </p>
                    </div>
                    {onNavigate ? (
                      <div className="settings-row-control">
                        <button
                          type="button"
                          className="btn btn--primary btn--sm t-press t-focus-ring"
                          onClick={() => onNavigate('/account')}
                        >
                          Manage account &amp; security
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Session policy</span>
                      <p className="settings-row-desc">
                        12-hour maximum lifetime, 30-minute idle timeout, and 5-minute step-up
                        re-authentication before sensitive security changes.
                      </p>
                    </div>
                    <div className="settings-row-control">
                      <span className="status-badge" data-state="neutral">
                        Server enforced
                      </span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
