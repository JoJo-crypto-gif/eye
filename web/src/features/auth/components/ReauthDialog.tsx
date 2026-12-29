import type { AuthMeResponse } from '@eye-clinic/shared';
import { useEffect, useId, useRef, useState } from 'react';
import {
  getPasskeyReauthOptions,
  reauthenticateWithPassword,
  verifyPasskeyReauth,
} from '../../../api/auth.js';
import { AlertBanner } from '../../../components/AlertBanner.js';
import { Spinner } from '../../../components/Spinner.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../../styles/motion-utils.js';
import { formatAuthError } from '../errors.js';
import {
  authenticateWithPasskeyCredential,
  formatWebAuthnError,
  isWebAuthnSupported,
} from '../webauthn.js';
import { PasswordField } from './PasswordField.js';
import { SlidingTabs } from './SlidingTabs.js';

type ReauthMethod = 'password' | 'passkey';
type SecondFactorKind = 'totp' | 'recovery_code';

export type ReauthDialogProps = {
  open: boolean;
  mfa: AuthMeResponse['mfa'];
  reasonText?: string;
  onSuccess: (reauthenticatedUntil: string) => void;
  onCancel: () => void;
};

/**
 * Native modal `<dialog>` for 5-minute step-up re-authentication.
 * Uses `showModal()`, native Escape handling, and Transitions.dev `.t-modal`.
 */
export function ReauthDialog({
  open,
  mfa,
  reasonText,
  onSuccess,
  onCancel,
}: ReauthDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const hasMfa = mfa.totpEnabled || mfa.passkeyCount > 0;
  const canUsePasskey = mfa.passkeyCount > 0 && isWebAuthnSupported();

  const defaultMethod: ReauthMethod =
    canUsePasskey && !mfa.totpEnabled ? 'passkey' : 'password';

  const [method, setMethod] = useState<ReauthMethod>(defaultMethod);
  const [password, setPassword] = useState('');
  const [secondFactorKind, setSecondFactorKind] = useState<SecondFactorKind>(
    mfa.totpEnabled ? 'totp' : 'recovery_code',
  );
  const [secondFactorCode, setSecondFactorCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setMethod(canUsePasskey && !mfa.totpEnabled ? 'passkey' : 'password');
      setSecondFactorKind(mfa.totpEnabled ? 'totp' : 'recovery_code');
      setPassword('');
      setSecondFactorCode('');
      setError(null);
      setSubmitting(false);

      if (!dialog.open) {
        dialog.classList.remove('is-closing');
        dialog.showModal();
        window.requestAnimationFrame(() => {
          dialog.classList.add('is-open');
        });
      }
      return;
    }

    if (dialog.open) {
      dialog.classList.remove('is-open');
      if (isReducedMotionActive()) {
        dialog.classList.remove('is-closing');
        dialog.close();
        return;
      }
      dialog.classList.add('is-closing');
      const closeMs = readMotionTokenMs('--modal-close-dur', 150);
      const timer = window.setTimeout(() => {
        dialog.classList.remove('is-closing');
        if (dialog.open) {
          dialog.close();
        }
      }, closeMs);
      return () => window.clearTimeout(timer);
    }
  }, [open, canUsePasskey, mfa.totpEnabled]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (!submitting) {
        onCancel();
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    return () => dialog.removeEventListener('cancel', handleCancel);
  }, [onCancel, submitting]);

  async function handlePasswordSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const payload =
        hasMfa && secondFactorKind === 'totp'
          ? { password, totpCode: secondFactorCode.trim() }
          : hasMfa && secondFactorKind === 'recovery_code'
            ? { password, recoveryCode: secondFactorCode.trim() }
            : { password };

      const result = await reauthenticateWithPassword(payload);
      onSuccess(result.reauthenticatedUntil);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Unable to verify your identity.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePasskeyReauth() {
    setError(null);
    setSubmitting(true);
    try {
      const { options } = await getPasskeyReauthOptions();
      const assertion = await authenticateWithPasskeyCredential(options);
      const result = await verifyPasskeyReauth(assertion);
      onSuccess(result.reauthenticatedUntil);
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        ['NotAllowedError', 'InvalidStateError', 'SecurityError', 'AbortError'].includes(err.name)
      ) {
        setError(formatWebAuthnError(err));
      } else {
        setError(formatAuthError(err, 'Passkey verification failed.'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="app-dialog t-modal" aria-labelledby={titleId}>
      <div className="app-dialog-body">
        <div className="app-dialog-header">
          <span className="app-dialog-icon" aria-hidden="true">
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="4" y="9" width="12" height="8" rx="1.75" />
              <path d="M6.75 9V6.75a3.25 3.25 0 0 1 6.5 0V9" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>Verify your identity</h1>
            <p className="app-dialog-desc">
              {reasonText ??
                'Re-authentication is required before changing sensitive security settings. Verification remains active for 5 minutes.'}
            </p>
          </div>
        </div>

        {canUsePasskey ? (
          <div style={{ marginBlockEnd: '1rem' }}>
            <SlidingTabs
              ariaLabel="Re-authentication method"
              value={method}
              onChange={(next) => {
                setMethod(next);
                setError(null);
              }}
              options={[
                { value: 'password', label: 'Password' },
                { value: 'passkey', label: 'Passkey' },
              ]}
            />
          </div>
        ) : null}

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        {method === 'passkey' && canUsePasskey ? (
          <div>
            <p className="field-hint" style={{ marginBlockEnd: '1rem' }}>
              Confirm with a passkey already registered on this account (user verification
              required).
            </p>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={onCancel}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary btn--sm t-press t-focus-ring"
                onClick={handlePasskeyReauth}
                disabled={submitting}
                aria-busy={submitting || undefined}
                autoFocus
              >
                {submitting ? (
                  <>
                    <Spinner size={15} decorative />
                    <span>Waiting for passkey…</span>
                  </>
                ) : (
                  'Verify with passkey'
                )}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handlePasswordSubmit}>
            <PasswordField
              id="reauth-password"
              name="password"
              label="Current password"
              value={password}
              onChange={(val) => {
                setPassword(val);
                if (error) setError(null);
              }}
              autoComplete="current-password"
              enterKeyHint={hasMfa ? 'next' : 'done'}
              autoFocus
            />

            {hasMfa ? (
              <>
                {mfa.totpEnabled ? (
                  <div style={{ marginBlockEnd: '0.875rem' }}>
                    <SlidingTabs
                      ariaLabel="Second factor type"
                      value={secondFactorKind}
                      onChange={(next) => {
                        setSecondFactorKind(next);
                        setSecondFactorCode('');
                        setError(null);
                      }}
                      options={[
                        { value: 'totp', label: 'Authenticator code' },
                        { value: 'recovery_code', label: 'Recovery code' },
                      ]}
                    />
                  </div>
                ) : null}

                <div className="field">
                  <label htmlFor="reauth-second-factor">
                    {secondFactorKind === 'totp'
                      ? '6-digit authenticator code'
                      : 'One-time recovery code'}
                    <span aria-hidden="true"> *</span>
                  </label>
                  <input
                    id="reauth-second-factor"
                    name={secondFactorKind === 'totp' ? 'totpCode' : 'recoveryCode'}
                    type="text"
                    className="input-control input-control--code t-focus-ring"
                    value={secondFactorCode}
                    onChange={(event) => {
                      setSecondFactorCode(event.target.value);
                      if (error) setError(null);
                    }}
                    inputMode={secondFactorKind === 'totp' ? 'numeric' : 'text'}
                    autoComplete={secondFactorKind === 'totp' ? 'one-time-code' : 'off'}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    enterKeyHint="done"
                  />
                </div>
              </>
            ) : null}

            <div className="app-dialog-actions">
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={onCancel}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn--primary btn--sm t-press t-focus-ring"
                disabled={submitting}
                aria-busy={submitting || undefined}
              >
                {submitting ? (
                  <>
                    <Spinner size={15} decorative />
                    <span>Verifying…</span>
                  </>
                ) : (
                  'Verify identity'
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
