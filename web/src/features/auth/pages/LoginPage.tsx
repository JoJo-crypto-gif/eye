import { useRef, useState } from 'react';
import { ApiClientError } from '../../../api/client.js';
import {
  getPasskeyLoginOptions,
  loginWithPassword,
  verifyPasskeyLogin,
} from '../../../api/auth.js';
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
};

export function LoginPage({ onAuthenticated, onNavigate }: LoginPageProps) {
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
    window.setTimeout(() => box.classList.remove('is-shaking'), 300);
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
      if (err instanceof Error && ['NotAllowedError', 'InvalidStateError', 'SecurityError', 'AbortError'].includes(err.name)) {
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
    <main className="auth-page">
      <div className="auth-brand">
        <span className="auth-brand-mark" aria-hidden="true">
          EC
        </span>
        <span className="auth-brand-name">Eye Clinic ERP</span>
      </div>

      <section className="auth-card t-panel-slide" data-open="true" aria-labelledby="login-title">
        <h1 id="login-title">Sign in</h1>
        <p id="login-subtitle" className="auth-subtitle">
          Enter your clinic staff email and password, or use a registered passkey.
        </p>

        {error ? (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        ) : null}

        <div ref={formBoxRef} className={`t-input${error ? ' is-error' : ''}`}>
          <form onSubmit={handleSubmit} aria-labelledby="login-title">
            <div className="field">
              <label htmlFor="login-email">
                Work email <span aria-hidden="true">*</span>
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                className="input-control t-focus-ring"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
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

            <PasswordField
              id="login-password"
              name="password"
              label="Password"
              value={password}
              onChange={(val) => {
                setPassword(val);
                if (error) setError(null);
              }}
              autoComplete="current-password"
              enterKeyHint="done"
            />

            <button
              type="submit"
              className="btn btn--primary btn--full t-press t-focus-ring"
              disabled={submitting || passkeyBusy}
            >
              {submitting ? 'Signing in…' : 'Sign in'}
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
              className="btn btn--secondary btn--full t-press t-focus-ring"
              onClick={handlePasskeySignIn}
              disabled={submitting || passkeyBusy}
            >
              {passkeyBusy ? 'Waiting for passkey…' : 'Sign in with a passkey'}
            </button>
          </>
        ) : null}

        <div className="auth-footer">
          <a
            href="/forgot-password"
            className="t-focus-ring"
            onClick={(event) => {
              event.preventDefault();
              onNavigate('/forgot-password');
            }}
          >
            Forgot password?
          </a>
          <span>Staff accounts are provisioned by HR.</span>
        </div>
      </section>
    </main>
  );
}
