import type { AuthMeResponse } from '@eye-clinic/shared';
import { useState } from 'react';
import { AlertBanner } from '../../../components/AlertBanner.js';
import { AuthLayout } from '../components/AuthLayout.js';
import { MfaSetupFlow } from '../components/MfaSetupFlow.js';
import { performSignOut } from '../sign-out.js';

export type MfaSetupPageProps = {
  me: AuthMeResponse;
  onEnrolled: () => Promise<void>;
  onSignedOut: () => void;
  /** Optional sign-out handler override (used by tests). */
  logoutFn?: () => Promise<unknown>;
  /** Initial sign-out error message (used by render tests). */
  initialSignOutError?: string | null;
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
};

export async function runMfaSetupSignOut(params: {
  logoutFn?: () => Promise<unknown>;
  setSigningOut: (signingOut: boolean) => void;
  setSignOutError: (message: string | null) => void;
  onSignedOut: () => void;
}): Promise<void> {
  const { logoutFn, setSigningOut, setSignOutError, onSignedOut } = params;
  setSigningOut(true);
  setSignOutError(null);
  try {
    const result = await performSignOut({ logoutFn });
    if (result.signedOut) {
      onSignedOut();
    } else {
      setSignOutError(result.errorMessage);
    }
  } finally {
    setSigningOut(false);
  }
}

export function MfaSetupPage({
  me,
  onEnrolled,
  onSignedOut,
  logoutFn,
  initialSignOutError = null,
  sessionNotice = null,
  onDismissSessionNotice,
}: MfaSetupPageProps) {
  const [signingOut, setSigningOut] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(initialSignOutError);

  async function handleSignOut() {
    await runMfaSetupSignOut({
      logoutFn,
      setSigningOut,
      setSignOutError,
      onSignedOut,
    });
  }

  return (
    <AuthLayout labelledBy="mfa-setup-title" wide>
      <h1 id="mfa-setup-title">Set up multi-factor authentication</h1>
      <p className="auth-subtitle">
        Your role requires multi-factor authentication for <strong>{me.user.email}</strong>. Enrol
        an authenticator app or passkey to continue. Completing enrolment signs out any other open
        sessions on your account.
      </p>

      {sessionNotice ? (
        <AlertBanner kind="warn" onDismiss={onDismissSessionNotice}>
          {sessionNotice}
        </AlertBanner>
      ) : null}

      {signOutError ? (
        <AlertBanner kind="error" onDismiss={() => setSignOutError(null)}>
          {signOutError}
        </AlertBanner>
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
    </AuthLayout>
  );
}
