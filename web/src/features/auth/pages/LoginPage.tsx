import { useRef, useState } from 'react';
import {
  getPasskeyLoginOptions,
  loginWithPassword,
  verifyPasskeyLogin,
} from '../../../api/auth.js';
import { ApiClientError } from '../../../api/client.js';
import { AlertBanner } from '../../../components/AlertBanner.js';
import { Spinner } from '../../../components/Spinner.js';
import { readMotionTokenMs } from '../../../styles/motion-utils.js';
import { AuthLayout } from '../components/AuthLayout.js';
import { PasswordField } from '../components/PasswordField.js';
import { formatAuthError } from '../errors.js';
import {
  authenticateWithPasskeyCredential,
  extractRpIdFromOptions,
  formatWebAuthnError,
  isWebAuthnSupported,
  signalUnknownCredentialSafe,
} from '../webauthn.js';

export type LoginPageProps = {
  onAuthenticated: () => Promise<void>;
  onNavigate: (path: string) => void;
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
};

export function LoginPage({
  onAuthenticated,
  onNavigate,
  sessionNotice = null,
  onDismissSessionNotice,
}: LoginPageProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formBoxRef = useRef<HTMLDivElement | null>(null);

  const passkeyAvailable = isWebAuthnSupported();

  function triggerErrorShake() {
    const box = formBoxRef.current;
    if (!box) return;
    box.classList.remove('is-shaking');
    void box.offsetWidth;
    box.classList.add('is-shaking');
    const shakeMs =
      readMotionTokenMs('--shake-dur-a', 80) * 2 + readMotionTokenMs('--shake-dur-b', 60) * 2;
    window.setTimeout(() => box.classList.remove('is-shaking'), shakeMs + 20);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginWithPassword({ email: email.trim(), password });
      await onAuthenticated();
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Invalid email or password.'));
      triggerErrorShake();
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePasskeySignIn() {
    setError(null);
    setPasskeyBusy(true);
    let rpId: string | null = null;
    let assertion: Record<string, unknown> | null = null;

    try {
      const { options } = await getPasskeyLoginOptions();
      rpId = extractRpIdFromOptions(options);
      assertion = await authenticateWithPasskeyCredential(options);
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        ['NotAllowedError', 'InvalidStateError', 'SecurityError', 'AbortError'].includes(err.name)
      ) {
        setError(formatWebAuthnError(err));
      } else {
        setError(formatAuthError(err, 'Could not start passkey sign-in.'));
      }
      setPasskeyBusy(false);
      return;
    }

    try {
      await verifyPasskeyLogin(assertion);
      await onAuthenticated();
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.status === 404) {
        await signalUnknownCredentialSafe(rpId, assertion.id);
      }
      setError(formatAuthError(err, 'Passkey sign-in failed.'));
      triggerErrorShake();
    } finally {
      setPasskeyBusy(false);
    }
  }

  return (
    <AuthLayout labelledBy="login-title">
      <h1 id="login-title">Welcome back</h1>
      <p id="login-subtitle" className="auth-subtitle">
        Sign in to continue to your clinic workspace.
      </p>

      {sessionNotice ? (
        <AlertBanner kind="warn" onDismiss={onDismissSessionNotice}>
          {sessionNotice}
        </AlertBanner>
      ) : null}

      {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

      <div ref={formBoxRef} className={`t-input${error ? ' is-error' : ''}`}>
        <form onSubmit={handleSubmit} aria-labelledby="login-title">
          <div className="field">
            <label htmlFor="login-email">
              Work email <span aria-hidden="true">*</span>
            </label>
            <div className="input-icon-wrap">
              <span className="input-leading-icon" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2.5" y="4.5" width="15" height="11" rx="1.5" />
                  <path d="m3.25 5.5 6.75 5 6.75-5" />
                </svg>
              </span>
              <input
                id="login-email"
                name="email"
                type="email"
                className="input-control input-control--with-icon t-focus-ring"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="admin@clinic.example"
                autoComplete="username webauthn"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                autoFocus
                enterKeyHint="next"
                aria-describedby="login-subtitle"
                aria-invalid={error ? 'true' : undefined}
              />
            </div>
          </div>

          <PasswordField
            id="login-password"
            name="password"
            label="Password"
            value={password}
            onChange={(val) => {
              setPassword(val);
              if (error) setError(null);
            }}
            placeholder="••••••••"
            autoComplete="current-password"
            enterKeyHint="done"
            showLeadingIcon
            labelExtra={
              <a
                href="/forgot-password"
                className="t-focus-ring"
                style={{ fontSize: 'var(--text-xs)', fontWeight: 500 }}
                onClick={(event) => {
                  event.preventDefault();
                  onNavigate('/forgot-password');
                }}
              >
                Forgot password?
              </a>
            }
          />

          <button
            type="submit"
            className="btn btn--primary btn--lg btn--full t-press t-learn t-focus-ring"
            disabled={submitting || passkeyBusy}
            aria-busy={submitting || undefined}
          >
            {submitting ? (
              <>
                <Spinner size={16} decorative />
                <span>Signing in…</span>
              </>
            ) : (
              <>
                <span>Sign in</span>
                <span className="t-learn-chevron" aria-hidden="true">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3 8h9" />
                    <path className="t-learn-arm t-learn-arm-top" d="M8.5 4.5 12 8" />
                    <path className="t-learn-arm t-learn-arm-bot" d="M12 8 8.5 11.5" />
                  </svg>
                </span>
              </>
            )}
          </button>
        </form>
      </div>

      {passkeyAvailable ? (
        <>
          <div className="divider" aria-hidden="true">
            or
          </div>
          <button
            type="button"
            className="btn btn--secondary btn--lg btn--full t-press t-focus-ring"
            onClick={handlePasskeySignIn}
            disabled={submitting || passkeyBusy}
            aria-busy={passkeyBusy || undefined}
          >
            {passkeyBusy ? (
              <>
                <Spinner size={16} decorative />
                <span>Waiting for passkey…</span>
              </>
            ) : (
              <>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="7.5" cy="8.5" r="3.25" />
                  <path d="M10 10.75 16.5 17.25M13.75 14.5l2-2M15.25 16l2-2" />
                </svg>
                <span>Sign in with a passkey</span>
              </>
            )}
          </button>
        </>
      ) : null}

      <div className="auth-footer">
        <span>Staff accounts are provisioned by HR.</span>
        <span>MFA &amp; passkeys supported</span>
      </div>
    </AuthLayout>
  );
}
