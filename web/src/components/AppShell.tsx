import {
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type HealthResponse,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { hasAnyPermission } from '../features/auth/access.js';
import { performSignOut } from '../features/auth/sign-out.js';

export type ShellHealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'error'; message: string };

export type AppNavItem = {
  path: string;
  label: string;
  icon: 'dashboard' | 'branches' | 'account';
};

export const APP_NAV_ITEMS: readonly AppNavItem[] = [
  { path: '/', label: 'Dashboard', icon: 'dashboard' },
  { path: '/branches', label: 'Branches', icon: 'branches' },
  { path: '/account', label: 'Account', icon: 'account' },
];

export function getVisibleNavItems(me: AuthMeResponse): AppNavItem[] {
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);
  return APP_NAV_ITEMS.filter((item) => item.path !== '/branches' || canReadBranches);
}

export type AppShellProps = {
  me: AuthMeResponse;
  health: ShellHealthState;
  currentPath: string;
  pageTitle: string;
  pageSubtitle?: string;
  onNavigate: (path: string) => void;
  onSignedOut: () => void;
  /** Optional sign-out handler override (used by tests). */
  logoutFn?: () => Promise<unknown>;
  /** Initial sign-out error message (used by render tests). */
  initialSignOutError?: string | null;
  children: React.ReactNode;
};

function NavIcon({ kind }: { kind: AppNavItem['icon'] }) {
  if (kind === 'dashboard') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2.5" y="2.5" width="6" height="6" rx="1.25" />
        <rect x="11.5" y="2.5" width="6" height="6" rx="1.25" />
        <rect x="2.5" y="11.5" width="6" height="6" rx="1.25" />
        <rect x="11.5" y="11.5" width="6" height="6" rx="1.25" />
      </svg>
    );
  }
  if (kind === 'branches') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3.5 17.5V4.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v13" />
        <path d="M12.5 8.5h3a1 1 0 0 1 1 1v8" />
        <path d="M2 17.5h16" />
        <path d="M6.5 7h2M6.5 10h2M6.5 13h2" />
      </svg>
    );
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="6.75" r="3.25" />
      <path d="M3.75 17a6.25 6.25 0 0 1 12.5 0" />
    </svg>
  );
}

/**
 * Authenticated ERP layout:
 * - Desktop (>= 64rem): persistent left sidebar + main workspace.
 * - Mobile (< 64rem): modal `<dialog>` navigation drawer with native scroll-snap swipe,
 *   scroll-driven backdrop opacity (with scroll-listener fallback), IntersectionObserver
 *   lifecycle, Escape interception, and focus return per Modern Web Guidance.
 */
export function AppShell({
  me,
  health,
  currentPath,
  pageTitle,
  pageSubtitle,
  onNavigate,
  onSignedOut,
  logoutFn,
  initialSignOutError = null,
  children,
}: AppShellProps) {
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(initialSignOutError);

  const drawerRef = useRef<HTMLDialogElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);

  const closeDrawer = useCallback(() => {
    const scroller = scrollerRef.current;
    const drawer = drawerRef.current;
    if (!drawer?.open) return;

    if (scroller && scroller.offsetWidth > 0) {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'auto' });
    } else {
      drawer.close();
      setDrawerExpanded(false);
    }
  }, []);

  const openDrawer = useCallback(async () => {
    const drawer = drawerRef.current;
    const scroller = scrollerRef.current;
    if (!drawer || !scroller || drawer.open) return;

    drawer.showModal();

    const supportsInitialTarget =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('scroll-initial-target', 'nearest');

    if (!supportsInitialTarget) {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'instant' as ScrollBehavior });
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
      });
    }

    scroller.scrollTo({ left: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const drawer = drawerRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (!drawer || !scroller || !sheet) return;

    const visibleThreshold = 1 / Math.max(window.innerWidth, 320);

    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          if (entry.intersectionRatio < visibleThreshold) {
            if (drawer.open) drawer.close();
            setDrawerExpanded(false);
          } else if (entry.intersectionRatio >= 0.99) {
            setDrawerExpanded(true);
          }
        },
        { root: drawer, threshold: [visibleThreshold, 0.99] },
      );
      observer.observe(sheet);
    }

    const supportsScrollTimeline =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('animation-timeline: scroll()');

    const handleScroll = () => {
      if (sheet.offsetWidth <= 0) return;
      const ratio = Math.max(0, Math.min(1, 1 - scroller.scrollLeft / sheet.offsetWidth));
      drawer.style.setProperty('--drawer-backdrop', String(ratio));
    };

    if (!supportsScrollTimeline) {
      scroller.addEventListener('scroll', handleScroll, { passive: true });
    }

    const handleBackdropClick = (event: MouseEvent) => {
      if (!sheet.contains(event.target as Node)) {
        closeDrawer();
      }
    };

    const handleCancel = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
        closeDrawer();
      } else {
        setDrawerExpanded(false);
      }
    };

    const handleClose = () => {
      setDrawerExpanded(false);
    };

    drawer.addEventListener('click', handleBackdropClick);
    drawer.addEventListener('cancel', handleCancel);
    drawer.addEventListener('close', handleClose);

    return () => {
      observer?.disconnect();
      if (!supportsScrollTimeline) {
        scroller.removeEventListener('scroll', handleScroll);
      }
      drawer.removeEventListener('click', handleBackdropClick);
      drawer.removeEventListener('cancel', handleCancel);
      drawer.removeEventListener('close', handleClose);
    };
  }, [closeDrawer]);

  async function handleSignOut() {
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

  function handleNavClick(path: string, closeMobile: boolean) {
    if (closeMobile) {
      closeDrawer();
    }
    onNavigate(path);
  }

  const hasAnyMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;
  const visibleNavItems = getVisibleNavItems(me);
  const normalizedCurrent =
    currentPath === '/account'
      ? '/account'
      : currentPath === '/branches'
        ? '/branches'
        : '/';

  const renderNavContent = (isMobileDrawer: boolean) => (
    <div className="sidebar-inner">
      <div className="sidebar-brand-row">
        <div className="sidebar-brand">
          <span className="auth-brand-mark" aria-hidden="true">
            EC
          </span>
          <div>
            <div className="sidebar-brand-title">Eye Clinic ERP</div>
            <div className="sidebar-brand-sub">HR &amp; Access</div>
          </div>
        </div>
        {isMobileDrawer ? (
          <button
            type="button"
            className="btn btn--secondary btn--sm t-press t-focus-ring"
            aria-label="Close navigation menu"
            onClick={closeDrawer}
            autoFocus
          >
            Close
          </button>
        ) : null}
      </div>

      <nav className="sidebar-nav" aria-label={isMobileDrawer ? 'Mobile navigation' : 'Main navigation'}>
        <ul className="sidebar-nav-list">
          {visibleNavItems.map((item) => {
            const isCurrent = normalizedCurrent === item.path;
            return (
              <li key={item.path}>
                <a
                  href={item.path}
                  className={`sidebar-nav-link t-press t-focus-ring${isCurrent ? ' is-active' : ''}`}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    handleNavClick(item.path, isMobileDrawer);
                  }}
                >
                  <NavIcon kind={item.icon} />
                  <span>{item.label}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-user">
          <div className="sidebar-user-email" title={me.user.email}>
            {me.user.email}
          </div>
          <div className="sidebar-user-badges">
            <span className="status-badge" data-state={hasAnyMfa ? 'ok' : 'warn'}>
              {hasAnyMfa ? 'MFA active' : 'MFA off'}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn--secondary btn--sm btn--full t-press t-focus-ring"
          onClick={handleSignOut}
          disabled={signingOut}
        >
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
        {signOutError ? (
          <p className="field-error" role="alert">
            {signOutError}
          </p>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="app-layout">
      <aside className="app-sidebar" aria-label="Workspace sidebar">
        {renderNavContent(false)}
      </aside>

      <dialog
        ref={drawerRef}
        id="mobile-nav-drawer"
        className="nav-drawer"
        aria-label="Navigation menu"
      >
        <div ref={scrollerRef} className="nav-drawer-scroller">
          <div ref={sheetRef as React.RefObject<HTMLDivElement>} className="nav-drawer-sheet">
            {renderNavContent(true)}
          </div>
        </div>
      </dialog>

      <div className="app-content-column">
        <header className="app-topbar">
          <div className="app-topbar-left">
            <button
              type="button"
              className="btn btn--secondary btn--sm app-mobile-menu-btn t-press t-focus-ring"
              aria-label="Open navigation menu"
              aria-expanded={drawerExpanded}
              aria-controls="mobile-nav-drawer"
              onClick={() => void openDrawer()}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M3 5.5h14M3 10h14M3 14.5h14" />
              </svg>
              <span>Menu</span>
            </button>
            <div>
              <h1 className="app-topbar-title">{pageTitle}</h1>
              {pageSubtitle ? <p className="app-topbar-subtitle">{pageSubtitle}</p> : null}
            </div>
          </div>

          <div className="app-topbar-right">
            {health.kind === 'ok' ? (
              <span className="status-badge" data-state="ok">
                API OK · DB {health.data.database.toUpperCase()}
              </span>
            ) : health.kind === 'error' ? (
              <span className="status-badge" data-state="error">
                API offline
              </span>
            ) : (
              <span className="status-badge" data-state="loading">
                Checking API…
              </span>
            )}
          </div>
        </header>

        <main className="app-main">
          {signOutError ? (
            <div className="alert alert--error" role="alert">
              Sign-out failed: {signOutError}
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}
