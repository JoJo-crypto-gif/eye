import type { AuthMeResponse, HealthResponse } from '@eye-clinic/shared';
import { useCallback, useEffect, useState } from 'react';
import { fetchAuthMe } from '../../api/auth.js';
import {
  clearCsrfToken,
  CSRF_SESSION_CHANGED_MESSAGE,
  fetchHealth,
  onCsrfFailure,
} from '../../api/client.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { AppShell } from '../../components/AppShell.js';
import { Spinner } from '../../components/Spinner.js';
import { BranchesPage } from '../branches/BranchesPage.js';
import { DashboardPage } from '../dashboard/DashboardPage.js';
import { SettingsPage } from '../settings/SettingsPage.js';
import { AuthLayout } from './components/AuthLayout.js';
import { formatAuthError } from './errors.js';
import { AccountSecurityPage } from './pages/AccountSecurityPage.js';
import { ConfirmEmailPage } from './pages/ConfirmEmailPage.js';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { MfaChallengePage } from './pages/MfaChallengePage.js';
import { MfaSetupPage } from './pages/MfaSetupPage.js';
import { ResetPasswordPage } from './pages/ResetPasswordPage.js';

type RouteLocation = {
  pathname: string;
  tokenParam: string;
};

type SessionState =
  | { kind: 'loading' }
  | { kind: 'anonymous' }
  | { kind: 'authenticated'; me: AuthMeResponse }
  | { kind: 'error'; message: string };

type HealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'error'; message: string };

function readLocation(): RouteLocation {
  const params = new URLSearchParams(window.location.search);
  return {
    pathname: window.location.pathname,
    tokenParam: params.get('token') ?? '',
  };
}

/**
 * Handles a CSRF failure without retrying the user's action: informs the user
 * that their session changed in another tab and reloads `/auth/me`.
 */
export function handleCsrfSessionChange(params: {
  setSessionNotice: (message: string | null) => void;
  refreshSession: () => Promise<void>;
}): void {
  params.setSessionNotice(CSRF_SESSION_CHANGED_MESSAGE);
  void params.refreshSession();
}

export function AuthApp() {
  const [route, setRoute] = useState<RouteLocation>(() => readLocation());
  const [session, setSession] = useState<SessionState>({ kind: 'loading' });
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const navigate = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath || window.location.search.length > 0) {
      window.history.pushState(null, '', nextPath);
    }
    setRoute({ pathname: nextPath, tokenParam: '' });
  }, []);

  const refreshSession = useCallback(async (signal?: AbortSignal) => {
    try {
      const me = await fetchAuthMe({ signal });
      if (signal?.aborted) return;
      if (me) {
        setSession({ kind: 'authenticated', me });
      } else {
        setSession({ kind: 'anonymous' });
      }
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setSession({
        kind: 'error',
        message: formatAuthError(error, 'Unable to reach the clinic server.'),
      });
    }
  }, []);

  useEffect(() => {
    return onCsrfFailure(() => {
      handleCsrfSessionChange({ setSessionNotice, refreshSession });
    });
  }, [refreshSession]);

  useEffect(() => {
    const onPopState = () => setRoute(readLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refreshSession(controller.signal);

    fetchHealth({ signal: controller.signal })
      .then((data) => setHealth({ kind: 'ok', data }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setHealth({
          kind: 'error',
          message: formatAuthError(error, 'Unable to reach the clinic server.'),
        });
      });

    return () => controller.abort();
  }, [refreshSession]);

  // Token-link routes work regardless of whether a user already has a session.
  if (route.pathname === '/reset-password' || route.pathname === '/set-password') {
    return (
      <ResetPasswordPage
        isSetPasswordFlow={route.pathname === '/set-password'}
        initialToken={route.tokenParam}
        onNavigate={navigate}
        onSessionCleared={() => {
          clearCsrfToken();
          setSessionNotice(null);
          setSession({ kind: 'anonymous' });
        }}
      />
    );
  }

  if (route.pathname === '/confirm-email') {
    return (
      <ConfirmEmailPage
        initialToken={route.tokenParam}
        isSignedIn={session.kind === 'authenticated' && session.me.mfaStatus === 'verified'}
        onEmailConfirmed={async () => {
          await refreshSession();
        }}
        onNavigate={navigate}
      />
    );
  }

  if (session.kind === 'loading') {
    return (
      <AuthLayout busy>
        <h1>Checking your session</h1>
        <div className="auth-loading-row" role="status" aria-live="polite">
          <Spinner size={20} decorative />
          <span>Connecting to Eye Clinic ERP…</span>
        </div>
      </AuthLayout>
    );
  }

  if (session.kind === 'error') {
    return (
      <AuthLayout>
        <h1>Connection issue</h1>
        <p className="auth-subtitle">
          We could not verify your session with the clinic server.
        </p>
        <AlertBanner kind="error">{session.message}</AlertBanner>
        <button
          type="button"
          className="btn btn--primary btn--lg btn--full t-press t-focus-ring"
          onClick={() => {
            setSession({ kind: 'loading' });
            void refreshSession();
          }}
        >
          Retry connection
        </button>
      </AuthLayout>
    );
  }

  if (session.kind === 'authenticated') {
    if (session.me.mfaStatus === 'pending_challenge') {
      return (
        <MfaChallengePage
          me={session.me}
          sessionNotice={sessionNotice}
          onDismissSessionNotice={() => setSessionNotice(null)}
          onVerified={async () => {
            setSessionNotice(null);
            await refreshSession();
            navigate('/');
          }}
          onSignedOut={() => {
            clearCsrfToken();
            setSessionNotice(null);
            setSession({ kind: 'anonymous' });
            navigate('/login');
          }}
        />
      );
    }

    if (session.me.mfaStatus === 'pending_setup') {
      return (
        <MfaSetupPage
          me={session.me}
          sessionNotice={sessionNotice}
          onDismissSessionNotice={() => setSessionNotice(null)}
          onEnrolled={async () => {
            setSessionNotice(null);
            await refreshSession();
            navigate('/');
          }}
          onSignedOut={() => {
            clearCsrfToken();
            setSessionNotice(null);
            setSession({ kind: 'anonymous' });
            navigate('/login');
          }}
        />
      );
    }

    const handleSignedOut = () => {
      clearCsrfToken();
      setSessionNotice(null);
      setSession({ kind: 'anonymous' });
      navigate('/login');
    };

    const activeRoute =
      route.pathname === '/account'
        ? '/account'
        : route.pathname === '/branches'
          ? '/branches'
          : route.pathname === '/settings'
            ? '/settings'
            : '/';

    const pageTitle =
      activeRoute === '/account'
        ? 'Account & Security'
        : activeRoute === '/branches'
          ? 'Branches'
          : activeRoute === '/settings'
            ? 'Settings'
            : 'Dashboard';

    const pageSubtitle =
      activeRoute === '/account'
        ? 'Manage MFA, passkeys, recovery codes, password, and email.'
        : activeRoute === '/branches'
          ? 'Clinic branch directory and branch status'
          : activeRoute === '/settings'
            ? 'Appearance, contrast, reduced motion, and layout sizing.'
            : 'Eye Clinic ERP workspace overview';

    return (
      <AppShell
        me={session.me}
        health={health}
        currentPath={activeRoute}
        pageTitle={pageTitle}
        pageSubtitle={pageSubtitle}
        onNavigate={navigate}
        onSignedOut={handleSignedOut}
        sessionNotice={sessionNotice}
        onDismissSessionNotice={() => setSessionNotice(null)}
      >
        {activeRoute === '/account' ? (
          <AccountSecurityPage
            me={session.me}
            health={health}
            embeddedInShell
            onRefreshMe={async () => {
              await refreshSession();
            }}
            onSignedOut={handleSignedOut}
          />
        ) : activeRoute === '/branches' ? (
          <BranchesPage me={session.me} onNavigate={navigate} />
        ) : activeRoute === '/settings' ? (
          <SettingsPage me={session.me} onNavigate={navigate} />
        ) : (
          <DashboardPage me={session.me} health={health} onNavigate={navigate} />
        )}
      </AppShell>
    );
  }

  if (route.pathname === '/forgot-password') {
    return <ForgotPasswordPage onNavigate={navigate} />;
  }

  return (
    <LoginPage
      sessionNotice={sessionNotice}
      onDismissSessionNotice={() => setSessionNotice(null)}
      onAuthenticated={async () => {
        setSessionNotice(null);
        await refreshSession();
        navigate('/');
      }}
      onNavigate={navigate}
    />
  );
}
