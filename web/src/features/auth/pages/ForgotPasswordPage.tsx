import { useState } from 'react';
import { requestPasswordReset } from '../../../api/auth.js';
import { SuccessCheck } from '../components/SuccessCheck.js';
import { formatAuthError } from '../errors.js';

export type ForgotPasswordPageProps = {
  onNavigate: (path: string) => void;
};

export function ForgotPasswordPage({ onNavigate }: ForgotPasswordPageProps) {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await requestPasswordReset(email.trim());
      setSubmittedMessage(res.message);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Unable to submit password reset request.'));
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
        aria-labelledby="forgot-title"
      >
        <h1 id="forgot-title">Reset your password</h1>
        <p className="auth-subtitle">
          Enter your work email and we will send a one-time reset link valid for 1 hour.
        </p>

        {error ? (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        ) : null}

        {submittedMessage ? (
          <div>
            <div className="success-banner">
              <SuccessCheck />
              <div role="status" aria-live="polite">
                <strong>Check your inbox</strong>
                <p className="field-hint" style={{ marginBlockStart: '0.25rem' }}>
                  {submittedMessage}
                </p>
              </div>
            </div>
            <p className="field-hint" style={{ marginBlockEnd: '1rem' }}>
              Note: resetting your password signs out all devices and never removes multi-factor
              authentication.
            </p>
            <button
              type="button"
              className="btn btn--secondary btn--full t-press t-focus-ring"
              onClick={() => onNavigate('/login')}
            >
              Back to sign in
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} aria-labelledby="forgot-title">
            <div className="field">
              <label htmlFor="forgot-email">
                Work email <span aria-hidden="true">*</span>
              </label>
              <input
                id="forgot-email"
                name="email"
                type="email"
                className="input-control t-focus-ring"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                autoFocus
                enterKeyHint="done"
              />
            </div>

            <button
              type="submit"
              className="btn btn--primary btn--full t-press t-focus-ring"
              disabled={submitting}
            >
              {submitting ? 'Sending link…' : 'Send reset link'}
            </button>
          </form>
        )}

        <div className="auth-footer">
          <a
            href="/login"
            className="t-focus-ring"
            onClick={(event) => {
              event.preventDefault();
              onNavigate('/login');
            }}
          >
            Back to sign in
          </a>
        </div>
      </section>
    </main>
  );
}
