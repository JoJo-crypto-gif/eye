import type { AuthMeResponse } from '@eye-clinic/shared';
import { useState } from 'react';
import { MfaSetupFlow } from '../components/MfaSetupFlow.js';
import { performSignOut } from '../sign-out.js';

export type MfaSetupPageProps = {
  me: AuthMeResponse;
  onEnrolled: () => Promise<void>;
  onSignedOut: () => void;
};

export function MfaSetupPage({ me, onEnrolled, onSignedOut }: MfaSetupPageProps) {
  const [signingOut, setSigningOut] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const result = await performSignOut();
      if (result.signedOut) {
        onSignedOut();
      } else {
        setSignOutError(result.errorMessage);
      }
    } finally {
      setSigningOut(false);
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
        className="auth-card auth-card--wide t-panel-slide"
        data-open="true"
        aria-labelledby="mfa-setup-title"
      >
        <h1 id="mfa-setup-title">Set up multi-factor authentication</h1>
        <p className="auth-subtitle">
          Your role requires multi-factor authentication for <strong>{me.user.email}</strong>.
          Enrol an authenticator app or passkey to continue. Completing enrolment signs out any
          other open sessions on your account.
        </p>

        {signOutError ? (
          <div className="alert alert--error" role="alert">
            {signOutError}
          </div>
        ) : null}

        <MfaSetupFlow
          mode="pending_setup"
          allowTotp
          allowPasskey
          onEnrolled={() => {
            setEnrolled(true);
          }}
          onCompleted={async () => {
            await onEnrolled();
          }}
        />

        <div className="auth-footer">
          <span>
            {enrolled
              ? 'Save your 10 one-time recovery codes before continuing.'
              : 'You will receive 10 one-time recovery codes upon completion.'}
          </span>
          <button
            type="button"
            className="btn btn--link t-focus-ring"
            onClick={handleSignOut}
            disabled={signingOut}
          >
            Sign out
          </button>
        </div>
      </section>
    </main>
  );
}
