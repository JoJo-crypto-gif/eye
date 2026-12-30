import type { AuthMeResponse } from '@eye-clinic/shared';
import { useRef, useState } from 'react';
import {
  getPasskeyMfaOptions,
  verifyMfaChallenge,
  verifyPasskeyMfa,
} from '../../../api/auth.js';
import { AlertBanner } from '../../../components/AlertBanner.js';
import { Spinner } from '../../../components/Spinner.js';
import { readMotionTokenMs } from '../../../styles/motion-utils.js';
import { AuthLayout } from '../components/AuthLayout.js';
import { SlidingTabs } from '../components/SlidingTabs.js';
import { formatAuthError } from '../errors.js';
import { performSignOut } from '../sign-out.js';
import {
  authenticateWithPasskeyCredential,
  formatWebAuthnError,
  isWebAuthnSupported,
} from '../webauthn.js';

type ChallengeMethod = 'totp' | 'passkey' | 'recovery_code';

export type MfaChallengePageProps = {
  me: AuthMeResponse;
  onVerified: () => Promise<void>;
  onSignedOut: () => void;
  /** Optional sign-out handler override (used by tests). */
  logoutFn?: () => Promise<unknown>;
  /** Initial error message (used by render tests). */
  initialError?: string | null;
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
};

export async function runMfaChallengeSignOut(params: {
  logoutFn?: () => Promise<unknown>;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null) => void;
  onSignedOut: () => void;
}): Promise<void> {
  const { logoutFn, setBusy, setError, onSignedOut } = params;
  setBusy(true);
  setError(null);
  try {
    const result = await performSignOut({ logoutFn });
    if (result.signedOut) {
      onSignedOut();
    } else {
      setError(result.errorMessage);
    }
  } finally {
    setBusy(false);
  }
}

export function MfaChallengePage({
  me,
  onVerified,
  onSignedOut,
  logoutFn,
  initialError = null,
  sessionNotice = null,
  onDismissSessionNotice,
}: MfaChallengePageProps) {
  const canUsePasskey = me.mfa.passkeyCount > 0 && isWebAuthnSupported();
  const options: Array<{ value: ChallengeMethod; label: string }> = [];
  if (me.mfa.totpEnabled) options.push({ value: 'totp', label: 'Authenticator app' });
  if (canUsePasskey) options.push({ value: 'passkey', label: 'Passkey' });
  options.push({ value: 'recovery_code', label: 'Recovery code' });

  const [method, setMethod] = useState<ChallengeMethod>(options[0]?.value ?? 'recovery_code');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const inputBoxRef = useRef<HTMLDivElement | null>(null);

  function triggerShake() {
    const box = inputBoxRef.current;
    if (!box) return;
    box.classList.remove('is-shaking');
    void box.offsetWidth;
    box.classList.add('is-shaking');
    const shakeMs =
      readMotionTokenMs('--shake-dur-a', 80) * 2 + readMotionTokenMs('--shake-dur-b', 60) * 2;
    window.setTimeout(() => box.classList.remove('is-shaking'), shakeMs + 20);
  }

  async function handleCodeSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (method === 'passkey') return;
    setError(null);
    setBusy(true);
    try {
      await verifyMfaChallenge({ method, code: code.trim() });
      await onVerified();
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Invalid verification code.'));
      triggerShake();
    } finally {
      setBusy(false);
    }
  }

  async function handlePasskeyVerify() {
    setError(null);
    setBusy(true);
    try {
      const { options: webauthnOptions } = await getPasskeyMfaOptions();
      const assertion = await authenticateWithPasskeyCredential(webauthnOptions);
      await verifyPasskeyMfa(assertion);
      await onVerified();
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
      setBusy(false);
    }
  }

  async function handleSignOut() {
    await runMfaChallengeSignOut({
      logoutFn,
      setBusy,
      setError,
      onSignedOut,
    });
  }

  return (
    <AuthLayout labelledBy="mfa-challenge-title">
      <h1 id="mfa-challenge-title">Two-step verification</h1>
      <p className="auth-subtitle">
        Signed in as <strong>{me.user.email}</strong>. Complete verification to finish signing in.
      </p>

      {options.length > 1 ? (
        <div style={{ marginBlockEnd: '1.125rem' }}>
          <SlidingTabs
            ariaLabel="Verification method"
            value={method}
            onChange={(next) => {
              setMethod(next);
              setCode('');
              setError(null);
            }}
            options={options}
          />
        </div>
      ) : null}

      {sessionNotice ? (
        <AlertBanner kind="warn" onDismiss={onDismissSessionNotice}>
          {sessionNotice}
        </AlertBanner>
      ) : null}

      {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

      {method === 'passkey' && canUsePasskey ? (
        <div>
          <p className="field-hint" style={{ marginBlockEnd: '1rem' }}>
            Verify with a passkey registered on your account (user verification required).
          </p>
          <button
            type="button"
            className="btn btn--primary btn--lg btn--full t-press t-focus-ring"
            onClick={handlePasskeyVerify}
            disabled={busy}
            aria-busy={busy || undefined}
            autoFocus
          >
            {busy ? (
              <>
                <Spinner size={16} decorative />
                <span>Waiting for passkey…</span>
              </>
            ) : (
              'Verify with passkey'
            )}
          </button>
        </div>
      ) : (
        <div ref={inputBoxRef} className={`t-input${error ? ' is-error' : ''}`}>
          <form onSubmit={handleCodeSubmit} aria-labelledby="mfa-challenge-title">
            <div className="field">
              <label htmlFor="mfa-challenge-code">
                {method === 'totp' ? '6-digit authenticator code' : 'One-time recovery code'}{' '}
                <span aria-hidden="true">*</span>
              </label>
              <input
                id="mfa-challenge-code"
                name="code"
                type="text"
                className="input-control input-control--code t-focus-ring"
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  if (error) setError(null);
                }}
                inputMode={method === 'totp' ? 'numeric' : 'text'}
                autoComplete={method === 'totp' ? 'one-time-code' : 'off'}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                autoFocus
                enterKeyHint="done"
                aria-invalid={error ? 'true' : undefined}
              />
              <p className="field-hint">
                {method === 'totp'
                  ? 'Enter the current 6-digit code from your authenticator app.'
                  : 'Enter one of your unused 16-character recovery codes (hyphens optional).'}
              </p>
            </div>

            <button
              type="submit"
              className="btn btn--primary btn--lg btn--full t-press t-focus-ring"
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? (
                <>
                  <Spinner size={16} decorative />
                  <span>Verifying…</span>
                </>
              ) : (
                'Verify and continue'
              )}
            </button>
          </form>
        </div>
      )}

      <div className="auth-footer">
        <span>Each recovery code works once.</span>
        <button
          type="button"
          className="btn btn--link t-focus-ring"
          onClick={handleSignOut}
          disabled={busy}
        >
          Sign out
        </button>
      </div>
    </AuthLayout>
  );
}
