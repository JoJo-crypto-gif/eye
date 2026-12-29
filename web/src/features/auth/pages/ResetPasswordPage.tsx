import { useEffect, useState } from 'react';
import { confirmPasswordReset } from '../../../api/auth.js';
import { PasswordField } from '../components/PasswordField.js';
import { SuccessCheck } from '../components/SuccessCheck.js';
import { formatAuthError } from '../errors.js';

export type ResetPasswordPageProps = {
  isSetPasswordFlow: boolean;
  initialToken: string;
  onNavigate: (path: string) => void;
  onSessionCleared: () => void;
};

export function ResetPasswordPage({
  isSetPasswordFlow,
  initialToken,
  onNavigate,
  onSessionCleared,
}: ResetPasswordPageProps) {
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  // Strip raw one-time token from the URL query string once captured into state.
  useEffect(() => {
    if (window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await confirmPasswordReset({
        token: token.trim(),
        newPassword,
      });
      onSessionCleared();
      setCompleted(true);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Invalid or expired reset link.'));
    } finally {
      setSubmitting(false);
    }
  }

  const title = isSetPasswordFlow ? 'Set your password' : 'Choose a new password';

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
        aria-labelledby="reset-title"
      >
        <h1 id="reset-title">{title}</h1>
        <p className="auth-subtitle">
          {isSetPasswordFlow
            ? 'Finish setting up your staff account by choosing a strong password.'
            : 'Choose a new password. Existing sessions will be signed out and MFA stays active.'}
        </p>

        {error ? (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        ) : null}

        {completed ? (
          <div>
            <div className="success-banner">
              <SuccessCheck />
              <div role="status" aria-live="polite">
                <strong>Password updated</strong>
                <p className="field-hint" style={{ marginBlockStart: '0.25rem' }}>
                  You can now sign in with your new password.
                </p>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--primary btn--full t-press t-focus-ring"
              onClick={() => onNavigate('/login')}
            >
              Sign in
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} aria-labelledby="reset-title">
            {!initialToken ? (
              <div className="field">
                <label htmlFor="reset-token">
                  One-time reset token <span aria-hidden="true">*</span>
                </label>
                <input
                  id="reset-token"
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
                  enterKeyHint="next"
                />
              </div>
            ) : null}

            <PasswordField
              id="reset-new-password"
              name="newPassword"
              label="New password"
              value={newPassword}
              onChange={(val) => {
                setNewPassword(val);
                if (error) setError(null);
              }}
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              hint="At least 12 characters. Password managers and pasting are supported."
              autoFocus={Boolean(initialToken)}
              enterKeyHint="done"
            />

            <button
              type="submit"
              className="btn btn--primary btn--full t-press t-focus-ring"
              disabled={submitting}
            >
              {submitting ? 'Updating password…' : 'Save new password'}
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
