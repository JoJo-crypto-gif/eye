import { useEffect, useState } from 'react';
import { confirmEmailChange } from '../../../api/auth.js';
import { SuccessCheck } from '../components/SuccessCheck.js';
import { formatAuthError } from '../errors.js';

export type ConfirmEmailPageProps = {
  initialToken: string;
  isSignedIn: boolean;
  onEmailConfirmed: () => Promise<void>;
  onNavigate: (path: string) => void;
};

export function ConfirmEmailPage({
  initialToken,
  isSignedIn,
  onEmailConfirmed,
  onNavigate,
}: ConfirmEmailPageProps) {
  const [token, setToken] = useState(initialToken);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedEmail, setUpdatedEmail] = useState<string | null>(null);

  useEffect(() => {
    if (window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  async function handleConfirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await confirmEmailChange(token.trim());
      setUpdatedEmail(res.email);
      await onEmailConfirmed();
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Invalid or expired email verification link.'));
    } finally {
      setSubmitting(false);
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

      <section
        className="auth-card t-panel-slide"
        data-open="true"
        aria-labelledby="confirm-email-title"
      >
        <h1 id="confirm-email-title">Confirm new email address</h1>
        <p className="auth-subtitle">
          Confirm below to finish changing the email address on your account.
        </p>

        {error ? (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        ) : null}

        {updatedEmail ? (
          <div>
            <div className="success-banner">
              <SuccessCheck />
              <div role="status" aria-live="polite">
                <strong>Email address updated</strong>
                <p className="field-hint" style={{ marginBlockStart: '0.25rem' }}>
                  Your account email is now <strong>{updatedEmail}</strong>. A notification was sent
                  to your previous email address.
                </p>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--primary btn--full t-press t-focus-ring"
              onClick={() => onNavigate(isSignedIn ? '/account' : '/login')}
            >
              {isSignedIn ? 'Return to account security' : 'Go to sign in'}
            </button>
          </div>
        ) : (
          <form onSubmit={handleConfirm} aria-labelledby="confirm-email-title">
            {!initialToken ? (
              <div className="field">
                <label htmlFor="confirm-email-token">
                  Verification token <span aria-hidden="true">*</span>
                </label>
                <input
                  id="confirm-email-token"
                  name="token"
                  type="text"
                  className="input-control input-control--code t-focus-ring"
                  value={token}
                  onChange={(event) => {
                    setToken(event.target.value);
                    if (error) setError(null);
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  autoFocus
                />
              </div>
            ) : null}

            <button
              type="submit"
              className="btn btn--primary btn--full t-press t-focus-ring"
              disabled={submitting}
            >
              {submitting ? 'Confirming…' : 'Confirm new email address'}
            </button>
          </form>
        )}

        <div className="auth-footer">
          <a
            href={isSignedIn ? '/account' : '/login'}
            className="t-focus-ring"
            onClick={(event) => {
              event.preventDefault();
              onNavigate(isSignedIn ? '/account' : '/login');
            }}
          >
            {isSignedIn ? 'Back to account security' : 'Back to sign in'}
          </a>
        </div>
      </section>
    </main>
  );
}
