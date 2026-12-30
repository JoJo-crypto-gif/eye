import type { AuthMeResponse, HealthResponse } from '@eye-clinic/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchAuthMe } from '../../api/auth.js';
import {
  clearCsrfToken,
  CSRF_SESSION_CHANGED_MESSAGE,
  fetchHealth,
  onCsrfFailure,
  onUnauthorized,
  SESSION_EXPIRED_MESSAGE,
} from '../../api/client.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { AppShell } from '../../components/AppShell.js';
import { Spinner } from '../../components/Spinner.js';
import { useToast } from '../../components/ToastProvider.js';
import { AuditLogPage } from '../audit/AuditLogPage.js';
import { BranchesPage } from '../branches/BranchesPage.js';
import { DashboardPage } from '../dashboard/DashboardPage.js';
import { StaffDetailPage } from '../hr/StaffDetailPage.js';
import { StaffPage } from '../hr/StaffPage.js';
import { RolesPage } from '../roles/RolesPage.js';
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

const PUBLIC_LINK_ROUTES = new Set([
  '/login',
  '/forgot-password',
  '/reset-password',
  '/set-password',
  '/confirm-email',
]);

/**
 * Handles explicit sign-out cleanup: clears in-memory CSRF token, active toasts,
 * session state, and navigates to the sign-in screen.
 */
export function handleSignOutCleanup(params: {
  clearSession: () => void;
  clearToasts: () => void;
  setSessionNotice: (message: string | null) => void;
  navigate: (path: string) => void;
}): void {
  clearCsrfToken();
  params.clearToasts();
  params.setSessionNotice(null);
  params.clearSession();
  params.navigate('/login');
}

/**
 * Handles a 401 session-expired response while the app believes the user is signed in:
 * clears the in-memory session/CSRF state and active toasts, and shows the sign-in screen
 * with a short notice.
 */
export function handleSessionUnauthorized(params: {
  isSignedIn: boolean;
  currentPathname: string;
  clearSession: () => void;
  clearToasts?: () => void;
  setSessionNotice: (message: string | null) => void;
  navigate: (path: string) => void;
}): boolean {
  if (!params.isSignedIn) {
    return false;
  }
  clearCsrfToken();
  params.clearToasts?.();
  params.clearSession();
  params.setSessionNotice(SESSION_EXPIRED_MESSAGE);
  if (!PUBLIC_LINK_ROUTES.has(params.currentPathname)) {
    params.navigate('/login');
  }
  return true;
}

/**
 * Renders the authenticated view (`MfaChallengePage`, `MfaSetupPage`, or `AppShell`)
 * keyed by `me.user.id` so switching accounts in another tab cleanly unmounts the
 * previous user's page state, loaded lists, and open dialogs while keeping `sessionNotice`.
 */
export function renderAuthenticatedSession(params: {
  me: AuthMeResponse;
  health: HealthState;
  pathname: string;
  sessionNotice: string | null;
  onDismissSessionNotice: () => void;
  onNavigate: (path: string) => void;
  onRefreshSession: () => Promise<void>;
  onVerifiedOrEnrolled: () => Promise<void>;
  onSignedOut: () => void;
}) {
  const {
    me,
    health,
    pathname,
    sessionNotice,
    onDismissSessionNotice,
    onNavigate,
    onRefreshSession,
    onVerifiedOrEnrolled,
    onSignedOut,
  } = params;

  if (me.mfaStatus === 'pending_challenge') {
    return (
      <MfaChallengePage
        key={me.user.id}
        me={me}
        sessionNotice={sessionNotice}
        onDismissSessionNotice={onDismissSessionNotice}
        onVerified={onVerifiedOrEnrolled}
        onSignedOut={onSignedOut}
      />
    );
  }

  if (me.mfaStatus === 'pending_setup') {
    return (
      <MfaSetupPage
        key={me.user.id}
        me={me}
        sessionNotice={sessionNotice}
        onDismissSessionNotice={onDismissSessionNotice}
        onEnrolled={onVerifiedOrEnrolled}
        onSignedOut={onSignedOut}
      />
    );
  }

  const staffDetailMatch = /^\/staff\/([0-9a-f-]{36})$/i.exec(pathname);
  const staffDetailId = staffDetailMatch?.[1] ?? null;

  const activeRoute =
    pathname === '/account'
      ? '/account'
      : pathname === '/branches'
        ? '/branches'
        : pathname === '/staff' || staffDetailId !== null
          ? '/staff'
          : pathname === '/roles'
            ? '/roles'
            : pathname === '/audit-logs'
              ? '/audit-logs'
              : pathname === '/settings'
                ? '/settings'
                : '/';

  const pageTitle =
    activeRoute === '/account'
      ? 'Account & Security'
      : activeRoute === '/branches'
        ? 'Branches'
        : activeRoute === '/staff'
          ? staffDetailId
            ? 'Staff profile'
            : 'Staff'
          : activeRoute === '/roles'
            ? 'Roles & Permissions'
            : activeRoute === '/audit-logs'
              ? 'Audit Log'
              : activeRoute === '/settings'
                ? 'Settings'
                : 'Dashboard';

  const pageSubtitle =
    activeRoute === '/account'
      ? 'Manage MFA, passkeys, recovery codes, password, and email.'
      : activeRoute === '/branches'
        ? 'Clinic branch directory and branch status'
        : activeRoute === '/staff'
          ? 'Branch-scoped clinic staff directory and profiles'
          : activeRoute === '/roles'
            ? 'Role definitions, permissions, and MFA requirements'
            : activeRoute === '/audit-logs'
              ? 'Read-only security and HR activity trail'
              : activeRoute === '/settings'
                ? 'Appearance, contrast, reduced motion, and layout sizing.'
                : 'Third Eyecare & Vision Centre workspace overview';

  return (
    <AppShell
      key={me.user.id}
      me={me}
      health={health}
      currentPath={activeRoute}
      pageTitle={pageTitle}
      pageSubtitle={pageSubtitle}
      onNavigate={onNavigate}
      onSignedOut={onSignedOut}
      sessionNotice={sessionNotice}
      onDismissSessionNotice={onDismissSessionNotice}
    >
      {activeRoute === '/account' ? (
        <AccountSecurityPage
          me={me}
          health={health}
          embeddedInShell
          onRefreshMe={onRefreshSession}
          onSignedOut={onSignedOut}
        />
      ) : activeRoute === '/branches' ? (
        <BranchesPage me={me} onNavigate={onNavigate} />
      ) : activeRoute === '/staff' ? (
        staffDetailId ? (
          <StaffDetailPage me={me} staffId={staffDetailId} onNavigate={onNavigate} />
        ) : (
          <StaffPage me={me} onNavigate={onNavigate} />
        )
      ) : activeRoute === '/roles' ? (
        <RolesPage me={me} onNavigate={onNavigate} />
      ) : activeRoute === '/audit-logs' ? (
        <AuditLogPage me={me} onNavigate={onNavigate} />
      ) : activeRoute === '/settings' ? (
        <SettingsPage me={me} onNavigate={onNavigate} />
      ) : (
        <DashboardPage me={me} health={health} onNavigate={onNavigate} />
      )}
    </AppShell>
  );
}

export function AuthApp() {
  const toast = useToast();
  const [route, setRoute] = useState<RouteLocation>(() => readLocation());
  const [session, setSession] = useState<SessionState>({ kind: 'loading' });
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const isSignedInRef = useRef(false);
  const lastUserIdRef = useRef<string | null>(null);
  const pathnameRef = useRef(route.pathname);

  useEffect(() => {
    const nextUserId = session.kind === 'authenticated' ? session.me.user.id : null;
    if (lastUserIdRef.current !== null && lastUserIdRef.current !== nextUserId) {
      toast.clearAll();
    }
    lastUserIdRef.current = nextUserId;
    isSignedInRef.current = session.kind === 'authenticated';
  }, [session, toast]);

  useEffect(() => {
    pathnameRef.current = route.pathname;
  }, [route.pathname]);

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
    return onUnauthorized(() => {
      handleSessionUnauthorized({
        isSignedIn: isSignedInRef.current,
        currentPathname: pathnameRef.current,
        clearSession: () => setSession({ kind: 'anonymous' }),
        clearToasts: toast.clearAll,
        setSessionNotice,
        navigate,
      });
    });
  }, [navigate, toast]);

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
          toast.clearAll();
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
          <span>Connecting to Third Eyecare &amp; Vision Centre…</span>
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
    const handleSignedOut = () => {
      handleSignOutCleanup({
        clearSession: () => setSession({ kind: 'anonymous' }),
        clearToasts: toast.clearAll,
        setSessionNotice,
        navigate,
      });
    };

    return renderAuthenticatedSession({
      me: session.me,
      health,
      pathname: route.pathname,
      sessionNotice,
      onDismissSessionNotice: () => setSessionNotice(null),
      onNavigate: navigate,
      onRefreshSession: async () => {
        await refreshSession();
      },
      onVerifiedOrEnrolled: async () => {
        setSessionNotice(null);
        await refreshSession();
        navigate('/');
      },
      onSignedOut: handleSignedOut,
    });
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
