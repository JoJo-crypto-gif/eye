import type { AuthMeResponse, HealthResponse, PasskeySummary } from '@eye-clinic/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  adminResetUserMfa,
  changePassword,
  deletePasskey,
  disableTotp,
  fetchPasskeys,
  fetchRecoveryCodesStatus,
  logout,
  logoutAll,
  regenerateRecoveryCodes,
  requestEmailChange,
} from '../../../api/auth.js';
import { AlertBanner } from '../../../components/AlertBanner.js';
import { FloatingField } from '../../../components/FloatingField.js';
import { PageHeader } from '../../../components/PageHeader.js';
import { Spinner } from '../../../components/Spinner.js';
import { formatAssignmentBranch, isGlobalAdminUser } from '../access.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { MfaSetupFlow } from '../components/MfaSetupFlow.js';
import { PasswordField } from '../components/PasswordField.js';
import { ReauthDialog } from '../components/ReauthDialog.js';
import { RecoveryCodesBox } from '../components/RecoveryCodesBox.js';
import { formatAuthError, isReauthRequiredError } from '../errors.js';
import { performSignOut } from '../sign-out.js';

export type AccountSecurityPageProps = {
  me: AuthMeResponse;
  health?:
    | { kind: 'loading' }
    | { kind: 'ok'; data: HealthResponse }
    | { kind: 'error'; message: string };
  onRefreshMe: () => Promise<void>;
  onSignedOut: () => void;
  embeddedInShell?: boolean;
};

type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
};

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function AccountSecurityPage({
  me,
  health,
  onRefreshMe,
  onSignedOut,
  embeddedInShell = false,
}: AccountSecurityPageProps) {
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [recoveryRemaining, setRecoveryRemaining] = useState<number | null>(null);
  const [reauthenticatedUntil, setReauthenticatedUntil] = useState<string | null>(
    me.reauthenticatedUntil,
  );
  const [loadingDetails, setLoadingDetails] = useState(true);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const [banner, setBanner] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(
    null,
  );
  const [activeInlineSetup, setActiveInlineSetup] = useState<'none' | 'totp' | 'passkey'>('none');
  const [regeneratedCodes, setRegeneratedCodes] = useState<string[] | null>(null);

  // Forms state
  const [newPassword, setNewPassword] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [adminTargetEmail, setAdminTargetEmail] = useState('');
  const [adminReason, setAdminReason] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Re-auth modal orchestration
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthReason, setReauthReason] = useState<string | undefined>(undefined);
  const pendingReauthActionRef = useRef<(() => Promise<void>) | null>(null);

  // Destructive confirmation dialog
  const [confirmState, setConfirmState] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const isGlobalAdmin = isGlobalAdminUser(me);

  useEffect(() => {
    setReauthenticatedUntil(me.reauthenticatedUntil);
  }, [me.reauthenticatedUntil]);

  const loadSecurityDetails = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoadingDetails(true);
    }
    setDetailsError(null);
    try {
      const [pkRes, rcRes] = await Promise.all([fetchPasskeys(), fetchRecoveryCodesStatus()]);
      setPasskeys(pkRes.passkeys);
      setRecoveryRemaining(rcRes.remainingCount);
    } catch (err: unknown) {
      const message = formatAuthError(err, 'Could not load MFA details.');
      setDetailsError(message);
      setBanner({
        kind: 'error',
        text: message,
      });
    } finally {
      setLoadingDetails(false);
    }
  }, []);

  useEffect(() => {
    void loadSecurityDetails();
  }, [loadSecurityDetails]);

  function hasFreshReauthWindow(): boolean {
    if (!reauthenticatedUntil) return false;
    const untilMs = Date.parse(reauthenticatedUntil);
    return Number.isFinite(untilMs) && untilMs > Date.now() + 5_000;
  }

  function runWithReauth(reason: string, action: () => Promise<void>) {
    const wrapped = async () => {
      try {
        await action();
      } catch (err: unknown) {
        if (isReauthRequiredError(err)) {
          setReauthenticatedUntil(null);
          pendingReauthActionRef.current = action;
          setReauthReason(reason);
          setReauthOpen(true);
          return;
        }
        setBanner({ kind: 'error', text: formatAuthError(err) });
      }
    };

    if (hasFreshReauthWindow()) {
      void wrapped();
    } else {
      pendingReauthActionRef.current = action;
      setReauthReason(reason);
      setReauthOpen(true);
    }
  }

  async function handleReauthSuccess(nextUntil: string) {
    setReauthenticatedUntil(nextUntil);
    setReauthOpen(false);
    const pending = pendingReauthActionRef.current;
    pendingReauthActionRef.current = null;
    if (pending) {
      try {
        await pending();
      } catch (err: unknown) {
        setBanner({ kind: 'error', text: formatAuthError(err) });
      }
    }
  }

  async function handleSignOut(allDevices: boolean) {
    setBusyAction(allDevices ? 'logout-all' : 'logout');
    try {
      const result = await performSignOut({
        logoutFn: () => (allDevices ? logoutAll() : logout()),
      });
      if (result.signedOut) {
        onSignedOut();
      } else {
        setBanner({ kind: 'error', text: result.errorMessage });
      }
    } finally {
      setBusyAction(null);
    }
  }

  function handlePasswordChangeSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBanner(null);
    runWithReauth(
      'Confirm your identity to change your password. All other devices will be signed out.',
      async () => {
        setBusyAction('password');
        try {
          await changePassword({ newPassword });
          setNewPassword('');
          setReauthenticatedUntil(null);
          await onRefreshMe();
          setBanner({
            kind: 'success',
            text: 'Password updated. All other sessions were signed out and pending reset/email-change links were voided.',
          });
        } finally {
          setBusyAction(null);
        }
      },
    );
  }

  function handleEmailChangeSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBanner(null);
    const trimmed = newEmail.trim();
    runWithReauth(
      'Confirm your identity before requesting an email address change.',
      async () => {
        setBusyAction('email');
        try {
          const res = await requestEmailChange({ newEmail: trimmed });
          setNewEmail('');
          setBanner({
            kind: 'success',
            text: `${res.message} A security notice was also sent to ${me.user.email}.`,
          });
        } finally {
          setBusyAction(null);
        }
      },
    );
  }

  function requestDisableTotp() {
    setConfirmState({
      title: 'Disable authenticator app?',
      description:
        'Authenticator codes will stop working immediately. If your role requires MFA, you must keep at least one registered passkey.',
      confirmLabel: 'Disable authenticator',
      danger: true,
      onConfirm: async () => {
        runWithReauth('Confirm your identity before disabling TOTP.', async () => {
          setBusyAction('disable-totp');
          try {
            await disableTotp();
            await Promise.all([onRefreshMe(), loadSecurityDetails()]);
            setBanner({ kind: 'success', text: 'Authenticator app disabled.' });
          } finally {
            setBusyAction(null);
          }
        });
      },
    });
  }

  function requestDeletePasskey(pk: PasskeySummary) {
    setConfirmState({
      title: `Remove passkey "${pk.label}"?`,
      description:
        'This passkey will no longer be accepted for sign-in, MFA, or re-authentication.',
      confirmLabel: 'Remove passkey',
      danger: true,
      onConfirm: async () => {
        runWithReauth('Confirm your identity before removing a passkey.', async () => {
          setBusyAction(`delete-pk-${pk.id}`);
          try {
            await deletePasskey(pk.id);
            await Promise.all([onRefreshMe(), loadSecurityDetails()]);
            setBanner({ kind: 'success', text: `Passkey "${pk.label}" removed.` });
          } finally {
            setBusyAction(null);
          }
        });
      },
    });
  }

  function requestRegenerateRecoveryCodes() {
    setConfirmState({
      title: 'Regenerate recovery codes?',
      description:
        'This replaces all existing unused recovery codes with 10 new one-time codes. Old codes will stop working immediately.',
      confirmLabel: 'Regenerate codes',
      danger: false,
      onConfirm: async () => {
        runWithReauth('Confirm your identity before regenerating recovery codes.', async () => {
          setBusyAction('regen-codes');
          try {
            const res = await regenerateRecoveryCodes();
            setRegeneratedCodes(res.recoveryCodes);
            await loadSecurityDetails();
            setBanner({
              kind: 'success',
              text: 'Generated 10 new one-time recovery codes. Save them below now.',
            });
          } finally {
            setBusyAction(null);
          }
        });
      },
    });
  }

  function handleAdminResetMfaSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const targetEmail = adminTargetEmail.trim();
    const reason = adminReason.trim();
    if (!targetEmail) return;

    setConfirmState({
      title: 'Reset user MFA?',
      description: `This removes all TOTP secrets, passkeys, recovery codes, and active sessions for ${targetEmail}, and writes an audit entry.`,
      confirmLabel: 'Reset user MFA',
      danger: true,
      onConfirm: async () => {
        runWithReauth('Confirm your identity before resetting another user’s MFA.', async () => {
          setBusyAction('admin-reset-mfa');
          try {
            const res = await adminResetUserMfa({
              email: targetEmail,
              ...(reason ? { reason } : {}),
            });
            setAdminTargetEmail('');
            setAdminReason('');
            setBanner({
              kind: 'success',
              text: `${res.message} for ${res.email} (${res.deletedSessions} active session${res.deletedSessions === 1 ? '' : 's'} ended).`,
            });
          } finally {
            setBusyAction(null);
          }
        });
      },
    });
  }

  const hasAnyMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;
  const freshReauth = hasFreshReauthWindow();

  const content = (
    <div className="dashboard-stack">
      {embeddedInShell ? (
        <>
          <PageHeader
            title="Account & Security"
            description="Manage multi-factor authentication, passkeys, recovery codes, password, and work email."
            actions={
              <>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm t-press t-focus-ring"
                  onClick={() => {
                    pendingReauthActionRef.current = null;
                    setReauthReason(
                      'Verify your identity for the next 5 minutes of security changes.',
                    );
                    setReauthOpen(true);
                  }}
                >
                  {freshReauth ? 'Identity verified (5m)' : 'Verify identity'}
                </button>
                <button
                  type="button"
                  className="btn btn--danger btn--sm t-press t-focus-ring"
                  onClick={() => handleSignOut(true)}
                  disabled={busyAction !== null}
                >
                  Sign out all devices
                </button>
              </>
            }
          />
          <div className="account-toolbar">
            <div className="workspace-header-meta">
              <span className="status-badge" data-state={hasAnyMfa ? 'ok' : 'warn'}>
                {hasAnyMfa ? 'MFA active' : 'MFA not enabled'}
              </span>
              {me.assignments.length > 0 ? (
                <ul className="role-chip-list" aria-label="Assigned roles">
                  {me.assignments.map((a) => (
                    <li
                      key={`${a.roleId}-${a.branchId ?? 'all'}`}
                      className={`role-chip${a.branchId === null ? ' role-chip--brand' : ''}`}
                    >
                      {a.roleSlug} · {formatAssignmentBranch(a)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <span className="field-hint">{me.user.email}</span>
          </div>
        </>
      ) : (
        <header className="workspace-header">
          <div className="workspace-header-left">
            <h1 className="workspace-header-title">Third Eyecare &amp; Vision Centre — Account &amp; Security</h1>
            <div className="workspace-header-meta">
              <span>
                Signed in as <strong>{me.user.email}</strong>
              </span>
              <span className="status-badge" data-state={hasAnyMfa ? 'ok' : 'warn'}>
                {hasAnyMfa ? 'MFA active' : 'MFA not enabled'}
              </span>
              {health?.kind === 'ok' ? (
                <span className="status-badge" data-state="ok">
                  API OK · DB {health.data.database.toUpperCase()}
                </span>
              ) : null}
            </div>
            {me.assignments.length > 0 ? (
              <ul className="role-chip-list" aria-label="Assigned roles">
                {me.assignments.map((a) => (
                  <li
                    key={`${a.roleId}-${a.branchId ?? 'all'}`}
                    className={`role-chip${a.branchId === null ? ' role-chip--brand' : ''}`}
                  >
                    {a.roleSlug} · {formatAssignmentBranch(a)}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="workspace-header-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => {
                pendingReauthActionRef.current = null;
                setReauthReason('Verify your identity for the next 5 minutes of security changes.');
                setReauthOpen(true);
              }}
            >
              {freshReauth ? 'Identity verified (5m)' : 'Verify identity'}
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => handleSignOut(false)}
              disabled={busyAction !== null}
            >
              Sign out
            </button>
            <button
              type="button"
              className="btn btn--danger btn--sm t-press t-focus-ring"
              onClick={() => handleSignOut(true)}
              disabled={busyAction !== null}
            >
              Sign out all devices
            </button>
          </div>
        </header>
      )}

      {banner ? (
        <AlertBanner kind={banner.kind} onDismiss={() => setBanner(null)}>
          {banner.text}
        </AlertBanner>
      ) : null}

      <div className="security-grid">
        <section className="security-card" aria-labelledby="totp-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="totp-heading">Authenticator app (TOTP)</h2>
              <p className="security-card-sub">6-digit time-based verification codes</p>
            </div>
            <span className="status-badge" data-state={me.mfa.totpEnabled ? 'ok' : 'neutral'}>
              {me.mfa.totpEnabled ? 'Enabled' : 'Not enabled'}
            </span>
          </div>
          <p>
            Time-based 6-digit verification codes from an authenticator app. Reused codes are
            rejected automatically.
          </p>

          {activeInlineSetup === 'totp' ? (
            <MfaSetupFlow
              mode="manage"
              allowTotp
              allowPasskey={false}
              cancelLabel="Cancel setup"
              onCancel={() => setActiveInlineSetup('none')}
              onEnrolled={async ({ recoveryCodes }) => {
                if (recoveryCodes) {
                  setRecoveryRemaining(recoveryCodes.length);
                }
                await Promise.all([onRefreshMe(), loadSecurityDetails({ silent: true })]);
              }}
              onCompleted={() => {
                setActiveInlineSetup('none');
                setBanner({ kind: 'success', text: 'Authenticator app enabled.' });
              }}
            />
          ) : me.mfa.totpEnabled ? (
            <button
              type="button"
              className="btn btn--danger btn--sm t-press t-focus-ring"
              onClick={requestDisableTotp}
              disabled={busyAction !== null}
            >
              Disable authenticator app
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              onClick={() =>
                runWithReauth(
                  'Confirm your identity before setting up an authenticator app.',
                  async () => {
                    setActiveInlineSetup('totp');
                  },
                )
              }
              disabled={busyAction !== null}
            >
              Enable authenticator app
            </button>
          )}
        </section>

        <section className="security-card" aria-labelledby="passkeys-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="passkeys-heading">Passkeys</h2>
              <p className="security-card-sub">Device passkeys and hardware security keys</p>
            </div>
            <span
              className="status-badge"
              data-state={me.mfa.passkeyCount > 0 ? 'ok' : 'neutral'}
            >
              {me.mfa.passkeyCount} registered
            </span>
          </div>
          <p>
            Use device passkeys or hardware security keys with user verification for both MFA and
            passwordless sign-in.
          </p>

          {loadingDetails ? (
            <div
              className="skel-list"
              role="status"
              aria-live="polite"
              aria-label="Loading passkeys"
              style={{ marginBlockEnd: '1rem' }}
            >
              <div className="t-skel-skeleton is-pulsing skel-card-row">
                <span className="t-skel-bar" style={{ width: '48%' }} />
                <span className="t-skel-bar" style={{ width: '76%', height: '0.75rem' }} />
              </div>
            </div>
          ) : passkeys.length > 0 ? (
            <ul className="item-list">
              {passkeys.map((pk) => (
                <li key={pk.id} className="item-list-row">
                  <div>
                    <div className="item-list-title">{pk.label}</div>
                    <div className="item-list-meta">
                      {pk.deviceType === 'multiDevice' ? 'Synced passkey' : 'Device-bound key'}
                      {pk.backedUp ? ' · Backed up' : ''} · Last used:{' '}
                      {formatDateTime(pk.lastUsedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn--danger btn--sm t-press t-focus-ring"
                    onClick={() => requestDeletePasskey(pk)}
                    disabled={busyAction !== null}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : detailsError && passkeys.length === 0 ? (
            <div className="empty-state" style={{ marginBlockEnd: '1rem', padding: '1.25rem' }}>
              <p className="empty-state-title">Could not load passkeys</p>
              <p className="empty-state-desc">
                Try reloading your MFA details to view registered passkeys.
              </p>
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={() => void loadSecurityDetails()}
                disabled={loadingDetails}
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="empty-state" style={{ marginBlockEnd: '1rem', padding: '1.25rem' }}>
              <p className="empty-state-title">No passkeys registered yet</p>
              <p className="empty-state-desc">
                Register a device passkey or hardware key for faster, phishing-resistant sign-in.
              </p>
            </div>
          )}

          {activeInlineSetup === 'passkey' ? (
            <MfaSetupFlow
              mode="manage"
              allowTotp={false}
              allowPasskey
              cancelLabel="Cancel registration"
              onCancel={() => setActiveInlineSetup('none')}
              onEnrolled={async ({ recoveryCodes }) => {
                if (recoveryCodes) {
                  setRecoveryRemaining(recoveryCodes.length);
                }
                await Promise.all([onRefreshMe(), loadSecurityDetails({ silent: true })]);
              }}
              onCompleted={() => {
                setActiveInlineSetup('none');
                setBanner({ kind: 'success', text: 'Passkey registered.' });
              }}
            />
          ) : (
            <button
              type="button"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              onClick={() =>
                runWithReauth('Confirm your identity before registering a passkey.', async () => {
                  setActiveInlineSetup('passkey');
                })
              }
              disabled={busyAction !== null}
            >
              Register a passkey
            </button>
          )}
        </section>

        <section className="security-card security-card--full" aria-labelledby="recovery-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="recovery-heading">One-time recovery codes</h2>
              <p className="security-card-sub">
                Emergency backup access stored strictly as cryptographic hashes
              </p>
            </div>
            <span
              className="status-badge"
              data-state={!hasAnyMfa ? 'neutral' : (recoveryRemaining ?? 0) > 2 ? 'ok' : 'warn'}
            >
              {loadingDetails ? 'Checking…' : `${recoveryRemaining ?? 0} unused remaining`}
            </span>
          </div>
          <p>
            Recovery codes let you sign in if you lose access to your authenticator app or passkey.
            Codes are shown only once when generated.
          </p>

          {regeneratedCodes ? (
            <RecoveryCodesBox
              codes={regeneratedCodes}
              acknowledgeLabel="Hide recovery codes"
              onAcknowledge={() => setRegeneratedCodes(null)}
            />
          ) : null}

          <button
            type="button"
            className="btn btn--secondary btn--sm t-press t-focus-ring"
            onClick={requestRegenerateRecoveryCodes}
            disabled={!hasAnyMfa || busyAction !== null}
          >
            Regenerate 10 recovery codes
          </button>
          {!hasAnyMfa ? (
            <p className="field-hint" style={{ marginBlockStart: '0.5rem' }}>
              Enable an authenticator app or register a passkey first to generate recovery codes.
            </p>
          ) : null}
        </section>

        <section className="security-card" aria-labelledby="change-password-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="change-password-heading">Change password</h2>
              <p className="security-card-sub">Rotates this session and signs out other devices</p>
            </div>
          </div>
          <p>
            Updating your password voids pending reset or email-change links and keeps MFA active.
          </p>
          <form onSubmit={handlePasswordChangeSubmit} aria-labelledby="change-password-heading">
            <PasswordField
              id="account-new-password"
              name="newPassword"
              label="New password"
              value={newPassword}
              onChange={setNewPassword}
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              hint="Minimum 12 characters."
              enterKeyHint="done"
            />
            <button
              type="submit"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              disabled={busyAction !== null}
              aria-busy={busyAction === 'password' || undefined}
            >
              {busyAction === 'password' ? (
                <>
                  <Spinner size={15} decorative />
                  <span>Updating password…</span>
                </>
              ) : (
                'Update password'
              )}
            </button>
          </form>
        </section>

        <section className="security-card" aria-labelledby="change-email-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="change-email-heading">Change email address</h2>
              <p className="security-card-sub">Verified by link before changing sign-in email</p>
            </div>
          </div>
          <p>
            We verify your new email address before making the change and notify{' '}
            <strong>{me.user.email}</strong> immediately.
          </p>
          <form onSubmit={handleEmailChangeSubmit} aria-labelledby="change-email-heading">
            <FloatingField
              id="account-new-email"
              name="newEmail"
              type="email"
              label="New work email"
              value={newEmail}
              onChange={(val) => setNewEmail(val)}
              hint="We will send a confirmation link to this address."
              validHint="Valid email address"
              autoComplete="email"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              enterKeyHint="done"
            />
            <button
              type="submit"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              disabled={busyAction !== null}
              aria-busy={busyAction === 'email' || undefined}
            >
              {busyAction === 'email' ? (
                <>
                  <Spinner size={15} decorative />
                  <span>Sending verification…</span>
                </>
              ) : (
                'Send verification link'
              )}
            </button>
          </form>
        </section>

        {isGlobalAdmin ? (
          <section
            className="security-card security-card--full security-card--danger"
            aria-labelledby="admin-mfa-reset-heading"
          >
            <div className="security-card-header">
              <div className="security-card-title-group">
                <h2 id="admin-mfa-reset-heading">Admin: Reset another user’s lost MFA</h2>
                <p className="security-card-sub">
                  Clears target factors and active sessions with a permanent audit record
                </p>
              </div>
              <span className="status-badge" data-state="warn">
                Global Admin · Audited
              </span>
            </div>
            <p>
              Clears a user’s TOTP secret, passkeys, recovery codes, and active sessions so they
              can enrol fresh MFA. Admins cannot reset their own MFA here (use the server CLI{' '}
              <code>npm run cli:reset-mfa</code> for sole-Admin recovery).
            </p>
            <form onSubmit={handleAdminResetMfaSubmit} aria-labelledby="admin-mfa-reset-heading">
              <div className="security-grid" style={{ marginBlockEnd: '0.25rem' }}>
                <FloatingField
                  id="admin-reset-email"
                  name="email"
                  type="email"
                  label="Target user email"
                  value={adminTargetEmail}
                  onChange={(val) => setAdminTargetEmail(val)}
                  hint="Enter the user’s sign-in email address."
                  validHint="Valid email address"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
                <FloatingField
                  id="admin-reset-reason"
                  name="reason"
                  type="text"
                  label="Reason (recorded in audit log)"
                  value={adminReason}
                  onChange={(val) => setAdminReason(val)}
                  hint="e.g. Lost phone verified in person at main clinic"
                  maxLength={500}
                />
              </div>
              <button
                type="submit"
                className="btn btn--danger btn--sm t-press t-focus-ring"
                disabled={busyAction !== null}
                aria-busy={busyAction === 'admin-reset-mfa' || undefined}
              >
                {busyAction === 'admin-reset-mfa' ? (
                  <>
                    <Spinner size={15} decorative />
                    <span>Resetting MFA…</span>
                  </>
                ) : (
                  'Reset user MFA'
                )}
              </button>
            </form>
          </section>
        ) : null}
      </div>

      <ReauthDialog
        open={reauthOpen}
        mfa={me.mfa}
        reasonText={reauthReason}
        onSuccess={(until) => void handleReauthSuccess(until)}
        onCancel={() => {
          pendingReauthActionRef.current = null;
          setReauthOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
        danger={confirmState?.danger ?? true}
        busy={confirmBusy}
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (!confirmState) return;
          const action = confirmState.onConfirm;
          setConfirmBusy(true);
          try {
            setConfirmState(null);
            await action();
          } finally {
            setConfirmBusy(false);
          }
        }}
      />
    </div>
  );

  return embeddedInShell ? content : <main className="workspace-shell">{content}</main>;
}
