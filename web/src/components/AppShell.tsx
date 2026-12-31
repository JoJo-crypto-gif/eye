import {
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type HealthResponse,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hasAnyPermission } from '../features/auth/access.js';
import { performSignOut } from '../features/auth/sign-out.js';
import { useUiPreferences } from '../features/settings/preferences.js';
import { isReducedMotionActive, readMotionTokenMs } from '../styles/motion-utils.js';
import { AlertBanner } from './AlertBanner.js';
import { BrandMark } from './BrandMark.js';
import { Spinner } from './Spinner.js';

export type ShellHealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'error'; message: string };

export type AppNavItem = {
  path: string;
  label: string;
  icon: 'dashboard' | 'branches' | 'staff' | 'roles' | 'audit' | 'account' | 'settings';
  group: 'top' | 'hr' | 'footer';
};

export const APP_NAV_ITEMS: readonly AppNavItem[] = [
  { path: '/', label: 'Dashboard', icon: 'dashboard', group: 'top' },
  { path: '/branches', label: 'Branches', icon: 'branches', group: 'hr' },
  { path: '/staff', label: 'Staff', icon: 'staff', group: 'hr' },
  { path: '/roles', label: 'Roles', icon: 'roles', group: 'hr' },
  { path: '/audit-logs', label: 'Audit Log', icon: 'audit', group: 'hr' },
  { path: '/account', label: 'Account', icon: 'account', group: 'footer' },
  { path: '/settings', label: 'Settings', icon: 'settings', group: 'footer' },
];

export function getVisibleNavItems(me: AuthMeResponse): AppNavItem[] {
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);
  const canReadStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);
  const canReadRoles = hasAnyPermission(me, PLATFORM_PERMISSIONS.AUTH_ROLES_READ);
  const canReadAudit = hasAnyPermission(me, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ);
  return APP_NAV_ITEMS.filter((item) => {
    if (item.path === '/branches') return canReadBranches;
    if (item.path === '/staff') return canReadStaff;
    if (item.path === '/roles') return canReadRoles;
    if (item.path === '/audit-logs') return canReadAudit;
    return true;
  });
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
  /** Session-change notice (e.g. after CSRF mismatch in another tab). */
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
  children: React.ReactNode;
};

function getInitials(email: string): string {
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  }
  return local.slice(0, 2).toUpperCase() || 'EC';
}

export function getPrimaryRoleLabel(me: AuthMeResponse): string {
  const first = me.assignments[0];
  if (!first) return 'Staff user';
  if (first.roleSlug === 'admin' && first.branchId === null) return 'Global Admin';
  return first.roleSlug
    .split('_')
    .map((part) =>
      part.toLowerCase() === 'hr' ? 'HR' : part.replace(/^\w/, (ch) => ch.toUpperCase()),
    )
    .join(' ');
}

function NavIcon({ kind }: { kind: AppNavItem['icon'] }) {
  if (kind === 'dashboard') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2.5" y="2.5" width="6" height="6" rx="1" />
        <rect x="11.5" y="2.5" width="6" height="6" rx="1" />
        <rect x="2.5" y="11.5" width="6" height="6" rx="1" />
        <rect x="11.5" y="11.5" width="6" height="6" rx="1" />
      </svg>
    );
  }
  if (kind === 'branches') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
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
  if (kind === 'staff') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="6.75" r="3" />
        <path d="M2.5 16.5a5.5 5.5 0 0 1 11 0" />
        <path d="M13.5 6.25a2.5 2.5 0 0 1 0 4.5M15.5 16.5a4.5 4.5 0 0 0-2-3.75" />
      </svg>
    );
  }
  if (kind === 'roles') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
        <path d="m7.5 10 1.75 1.75L12.75 8" />
      </svg>
    );
  }
  if (kind === 'audit') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 3.5h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z" />
        <path d="M7 7.5h6M7 10.5h6M7 13.5h4" />
      </svg>
    );
  }
  if (kind === 'settings') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="2.75" />
        <path d="M16.2 12.1a1.3 1.3 0 0 0 .26 1.43l.05.05a1.55 1.55 0 1 1-2.2 2.2l-.05-.05a1.3 1.3 0 0 0-1.43-.26 1.3 1.3 0 0 0-.78 1.18v.13a1.55 1.55 0 1 1-3.1 0v-.07a1.3 1.3 0 0 0-.84-1.18 1.3 1.3 0 0 0-1.43.26l-.05.05a1.55 1.55 0 1 1-2.2-2.2l.05-.05a1.3 1.3 0 0 0 .26-1.43 1.3 1.3 0 0 0-1.18-.78h-.13a1.55 1.55 0 1 1 0-3.1h.07a1.3 1.3 0 0 0 1.18-.84 1.3 1.3 0 0 0-.26-1.43l-.05-.05a1.55 1.55 0 1 1 2.2-2.2l.05.05a1.3 1.3 0 0 0 1.43.26h.06a1.3 1.3 0 0 0 .78-1.18v-.13a1.55 1.55 0 1 1 3.1 0v.07a1.3 1.3 0 0 0 .78 1.18 1.3 1.3 0 0 0 1.43-.26l.05-.05a1.55 1.55 0 1 1 2.2 2.2l-.05.05a1.3 1.3 0 0 0-.26 1.43v.06a1.3 1.3 0 0 0 1.18.78h.13a1.55 1.55 0 1 1 0 3.1h-.07a1.3 1.3 0 0 0-1.18.78Z" />
      </svg>
    );
  }
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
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
 * Executive authenticated ERP layout:
 * - Desktop (>= 64rem): collapsible left sidebar with page filter + sticky utility topbar
 *   (quick-jump command dialog, API status, theme toggle, user dropdown) + fluid main canvas.
 * - Mobile (< 64rem): native `<dialog>` swipe navigation drawer with IntersectionObserver
 *   lifecycle, scroll-driven backdrop opacity + fallback, and focus return.
 */
export function AppShell({
  me,
  health,
  currentPath,
  pageTitle,
  onNavigate,
  onSignedOut,
  logoutFn,
  initialSignOutError = null,
  sessionNotice = null,
  onDismissSessionNotice,
  children,
}: AppShellProps) {
  const { preferences, updatePreferences } = useUiPreferences();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [hrGroupOpen, setHrGroupOpen] = useState(true);
  const [navFilter, setNavFilter] = useState('');
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(initialSignOutError);

  // User dropdown (Transitions.dev `.t-dropdown`)
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuClosing, setMenuClosing] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const menuCloseTimerRef = useRef<number | null>(null);

  // Quick-jump command palette (`<dialog>`)
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const cmdDialogRef = useRef<HTMLDialogElement | null>(null);

  // Mobile swipe drawer refs
  const drawerRef = useRef<HTMLDialogElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);

  const visibleNavItems = useMemo(() => getVisibleNavItems(me), [me]);
  const normalizedCurrent =
    currentPath === '/account'
      ? '/account'
      : currentPath === '/branches'
        ? '/branches'
        : currentPath === '/staff' || currentPath.startsWith('/staff/')
          ? '/staff'
          : currentPath === '/roles'
            ? '/roles'
            : currentPath === '/audit-logs'
              ? '/audit-logs'
              : currentPath === '/settings'
                ? '/settings'
                : '/';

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

  // Mobile drawer scroll-snap & backdrop lifecycle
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

    const handleClose = () => setDrawerExpanded(false);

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

  // User dropdown close on outside click or Escape + Transitions.dev `.is-closing` cleanup
  const closeMenu = useCallback(() => {
    setMenuOpen((wasOpen) => {
      if (!wasOpen) return false;
      if (menuCloseTimerRef.current !== null) {
        window.clearTimeout(menuCloseTimerRef.current);
        menuCloseTimerRef.current = null;
      }
      if (!isReducedMotionActive()) {
        setMenuClosing(true);
        const closeMs = readMotionTokenMs('--dropdown-close-dur', 120);
        menuCloseTimerRef.current = window.setTimeout(() => {
          setMenuClosing(false);
          menuCloseTimerRef.current = null;
        }, closeMs);
      } else {
        setMenuClosing(false);
      }
      return false;
    });
  }, []);

  const toggleMenu = useCallback(() => {
    if (menuOpen) {
      closeMenu();
    } else {
      if (menuCloseTimerRef.current !== null) {
        window.clearTimeout(menuCloseTimerRef.current);
        menuCloseTimerRef.current = null;
      }
      setMenuClosing(false);
      setMenuOpen(true);
    }
  }, [menuOpen, closeMenu]);

  useEffect(() => {
    return () => {
      if (menuCloseTimerRef.current !== null) {
        window.clearTimeout(menuCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!menuWrapRef.current?.contains(event.target as Node)) {
        closeMenu();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, closeMenu]);

  // Ctrl+K / Cmd+K Quick Jump shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCmdQuery('');
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Quick-jump `<dialog>` open/close lifecycle
  useEffect(() => {
    const dialog = cmdDialogRef.current;
    if (!dialog) return;

    if (cmdOpen) {
      if (!dialog.open) {
        dialog.classList.remove('is-closing');
        dialog.showModal();
        window.requestAnimationFrame(() => dialog.classList.add('is-open'));
      }
      return;
    }

    if (dialog.open) {
      dialog.classList.remove('is-open');
      if (isReducedMotionActive()) {
        dialog.classList.remove('is-closing');
        dialog.close();
        return;
      }
      dialog.classList.add('is-closing');
      const closeMs = readMotionTokenMs('--modal-close-dur', 150);
      const timer = window.setTimeout(() => {
        dialog.classList.remove('is-closing');
        if (dialog.open) dialog.close();
      }, closeMs);
      return () => window.clearTimeout(timer);
    }
  }, [cmdOpen]);

  useEffect(() => {
    const dialog = cmdDialogRef.current;
    if (!dialog) return;
    const onCancel = (event: Event) => {
      event.preventDefault();
      setCmdOpen(false);
    };
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target === dialog) {
        setCmdOpen(false);
      }
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onBackdropClick);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('click', onBackdropClick);
    };
  }, []);

  async function handleSignOut() {
    closeMenu();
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
    closeMenu();
    onNavigate(path);
  }

  function cycleTheme() {
    const next =
      preferences.appearance === 'light'
        ? 'dark'
        : preferences.appearance === 'dark'
          ? 'system'
          : 'light';
    updatePreferences({ appearance: next });
  }

  const hasAnyMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;
  const query = navFilter.trim().toLowerCase();
  const matchesFilter = (item: AppNavItem) =>
    query.length === 0 || item.label.toLowerCase().includes(query);

  const topItems = visibleNavItems.filter((item) => item.group === 'top' && matchesFilter(item));
  const hrItems = visibleNavItems.filter((item) => item.group === 'hr' && matchesFilter(item));
  const footerItems = visibleNavItems.filter(
    (item) => item.group === 'footer' && matchesFilter(item),
  );

  const cmdMatches = visibleNavItems.filter(
    (item) => cmdQuery.trim().length === 0 || item.label.toLowerCase().includes(cmdQuery.trim().toLowerCase()),
  );

  const renderLink = (item: AppNavItem, isMobileDrawer: boolean, collapsed: boolean) => {
    const isCurrent = normalizedCurrent === item.path;
    return (
      <li key={item.path}>
        <a
          href={item.path}
          className={`sidebar-nav-link t-press t-focus-ring${isCurrent ? ' is-active' : ''}`}
          aria-current={isCurrent ? 'page' : undefined}
          title={collapsed ? item.label : undefined}
          onClick={(event) => {
            event.preventDefault();
            handleNavClick(item.path, isMobileDrawer);
          }}
        >
          <NavIcon kind={item.icon} />
          {!collapsed ? <span>{item.label}</span> : null}
          {!collapsed && isCurrent ? (
            <svg
              className="sidebar-nav-chevron"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6 4l4 4-4 4" />
            </svg>
          ) : null}
        </a>
      </li>
    );
  };

  const renderNavContent = (isMobileDrawer: boolean) => {
    const collapsed = !isMobileDrawer && sidebarCollapsed;
    const isHrExpanded = query.length > 0 || hrGroupOpen;

    return (
      <div className="sidebar-inner">
        <div className="sidebar-header">
          {!collapsed ? (
            <div className="sidebar-brand">
              <BrandMark />
              <div>
                <div className="sidebar-brand-title">THIRD EYECARE</div>
                <div className="sidebar-brand-sub">Vision Centre</div>
              </div>
            </div>
          ) : null}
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
          ) : (
            <button
              type="button"
              className="icon-btn t-press t-press--icon t-focus-ring"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={() => setSidebarCollapsed((prev) => !prev)}
            >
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
                <rect x="2.5" y="3.5" width="15" height="13" rx="1.5" />
                <path d="M7.5 3.5v13" />
                {collapsed ? <path d="M10.5 8l2 2-2 2" /> : <path d="M12.5 8l-2 2 2 2" />}
              </svg>
            </button>
          )}
        </div>

        {!collapsed ? (
          <div className="sidebar-filter">
            <div className="sidebar-filter-wrap">
              <svg
                className="sidebar-filter-icon"
                width="14"
                height="14"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="9" cy="9" r="5.75" />
                <path d="M13.5 13.5 17 17" />
              </svg>
              <input
                type="text"
                className="sidebar-filter-input t-focus-ring"
                aria-label="Filter pages"
                placeholder="Filter pages…"
                value={navFilter}
                onChange={(event) => setNavFilter(event.target.value)}
              />
              {navFilter ? (
                <button
                  type="button"
                  className="sidebar-filter-clear t-focus-ring"
                  aria-label="Clear page filter"
                  onClick={() => setNavFilter('')}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <nav
          className="sidebar-nav"
          aria-label={isMobileDrawer ? 'Mobile navigation' : 'Main navigation'}
        >
          {topItems.length > 0 ? (
            <ul className="sidebar-nav-list">
              {topItems.map((item) => renderLink(item, isMobileDrawer, collapsed))}
            </ul>
          ) : null}

          {hrItems.length > 0 ? (
            <>
              <div className="sidebar-divider" aria-hidden="true" />
              {collapsed ? (
                <ul className="sidebar-nav-list">
                  {hrItems.map((item) => renderLink(item, isMobileDrawer, true))}
                </ul>
              ) : (
                <div className="t-acc" data-open={isHrExpanded ? 'true' : 'false'}>
                  <button
                    type="button"
                    className="sidebar-group-trigger t-focus-ring"
                    aria-expanded={isHrExpanded}
                    onClick={() => setHrGroupOpen((prev) => !prev)}
                  >
                    <span className="sidebar-group-label">
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 20 20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.65"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="8" cy="7" r="2.75" />
                        <path d="M2.75 16.5a5.25 5.25 0 0 1 10.5 0" />
                        <circle cx="14.5" cy="8" r="2" />
                        <path d="M14.5 12a3.75 3.75 0 0 1 3.25 3.75" />
                      </svg>
                      <span>HR &amp; Access</span>
                    </span>
                    <span className="t-acc-chevron" aria-hidden="true">
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M4 6.5L8 10.5L12 6.5" />
                      </svg>
                    </span>
                  </button>
                  <div className="t-acc-panel">
                    <div className="t-acc-panel-inner">
                      <ul className="sidebar-nav-list sidebar-nav-list--nested">
                        {hrItems.map((item) => renderLink(item, isMobileDrawer, false))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : null}

          {query.length > 0 && topItems.length === 0 && hrItems.length === 0 && footerItems.length === 0 ? (
            <div className="sidebar-empty">
              <div>No matching pages.</div>
              <button
                type="button"
                className="btn btn--link t-focus-ring"
                onClick={() => setNavFilter('')}
              >
                Clear filter
              </button>
            </div>
          ) : null}
        </nav>

        <div className="sidebar-footer">
          <ul className="sidebar-nav-list">
            {footerItems.map((item) => renderLink(item, isMobileDrawer, collapsed))}
          </ul>
          {isMobileDrawer ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm btn--full t-press t-focus-ring"
              onClick={handleSignOut}
              disabled={signingOut}
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="app-layout">
      <aside
        className={`app-sidebar${sidebarCollapsed ? ' is-collapsed' : ''}`}
        aria-label="Workspace sidebar"
      >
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
              className="icon-btn icon-btn--bordered app-mobile-menu-btn t-press t-press--icon t-focus-ring"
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
            </button>

            <span className="topbar-mobile-title">{pageTitle}</span>

            <button
              type="button"
              className="topbar-search-btn t-press t-focus-ring"
              aria-label="Quick jump to pages"
              onClick={() => {
                setCmdQuery('');
                setCmdOpen(true);
              }}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="9" cy="9" r="5.75" />
                <path d="M13.5 13.5 17 17" />
              </svg>
              <span>Jump to a page…</span>
              <kbd className="topbar-search-kbd">⌘K</kbd>
            </button>
          </div>

          <div className="app-topbar-right">
            <span
              className="topbar-health-chip"
              data-health={health.kind}
              title={
                health.kind === 'ok'
                  ? `API OK · Database ${health.data.database.toUpperCase()}`
                  : health.kind === 'error'
                    ? health.message
                    : 'Checking server connectivity'
              }
            >
              <span
                className={`health-dot health-dot--${health.kind === 'ok' ? 'ok' : health.kind === 'error' ? 'error' : 'loading'}`}
                aria-hidden="true"
              />
              <span>
                {health.kind === 'ok'
                  ? `API OK · DB ${health.data.database.toUpperCase()}`
                  : health.kind === 'error'
                    ? 'API offline'
                    : 'Checking…'}
              </span>
            </span>

            <button
              type="button"
              className="icon-btn t-press t-press--icon t-focus-ring"
              aria-label={`Switch theme (current: ${preferences.appearance})`}
              title={`Theme: ${preferences.appearance} (click to switch)`}
              onClick={cycleTheme}
            >
              {preferences.appearance === 'dark' ? (
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M16.5 12.2A6.5 6.5 0 0 1 7.8 3.5a6.5 6.5 0 1 0 8.7 8.7Z" />
                </svg>
              ) : preferences.appearance === 'system' ? (
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.25" />
                  <path d="M7 17h6M10 14v3" />
                </svg>
              ) : (
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="10" cy="10" r="3.25" />
                  <path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M15.3 4.7l-1.25 1.25M5.95 14.05 4.7 15.3" />
                </svg>
              )}
            </button>

            <button
              type="button"
              className="icon-btn t-press t-press--icon t-focus-ring"
              aria-label="Display settings"
              title="Settings"
              onClick={() => handleNavClick('/settings', false)}
            >
              <NavIcon kind="settings" />
            </button>

            <div ref={menuWrapRef} className="user-menu-wrap">
              <button
                type="button"
                className="user-menu-trigger t-press t-focus-ring"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={`Account menu for ${me.user.email}`}
                onClick={toggleMenu}
              >
                <span className="user-avatar" aria-hidden="true">
                  {getInitials(me.user.email)}
                </span>
                <span className="user-menu-meta">
                  <span className="user-menu-name">{me.user.email}</span>
                  <span className="user-menu-role">{getPrimaryRoleLabel(me)}</span>
                </span>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4.5 6.5 8 10l3.5-3.5" />
                </svg>
              </button>

              <div
                role="menu"
                className={`user-dropdown t-dropdown${menuOpen ? ' is-open' : ''}${menuClosing ? ' is-closing' : ''}`}
                data-origin="top-right"
                aria-hidden={!menuOpen}
              >
                <div className="user-dropdown-head">
                  <div className="user-dropdown-email">{me.user.email}</div>
                  <div className="user-dropdown-sub">
                    <span className="status-badge" data-state={hasAnyMfa ? 'ok' : 'warn'}>
                      {hasAnyMfa ? 'MFA active' : 'MFA off'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="user-dropdown-item t-focus-ring"
                  tabIndex={menuOpen ? 0 : -1}
                  onClick={() => handleNavClick('/account', false)}
                >
                  <NavIcon kind="account" />
                  <span>Account &amp; Security</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="user-dropdown-item t-focus-ring"
                  tabIndex={menuOpen ? 0 : -1}
                  onClick={() => handleNavClick('/settings', false)}
                >
                  <NavIcon kind="settings" />
                  <span>Display settings</span>
                </button>
                <div className="user-dropdown-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="user-dropdown-item user-dropdown-item--danger t-focus-ring"
                  tabIndex={menuOpen ? 0 : -1}
                  onClick={handleSignOut}
                  disabled={signingOut}
                >
                  {signingOut ? (
                    <>
                      <Spinner size={14} decorative />
                      <span>Signing out…</span>
                    </>
                  ) : (
                    <>
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 20 20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M8 17H4.5a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 4.5 3H8" />
                        <path d="M13 14l4-4-4-4M17 10H8" />
                      </svg>
                      <span>Sign out</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </header>

        <main className="app-main">
          {sessionNotice ? (
            <AlertBanner kind="warn" onDismiss={onDismissSessionNotice}>
              {sessionNotice}
            </AlertBanner>
          ) : null}
          {signOutError ? (
            <AlertBanner kind="error" onDismiss={() => setSignOutError(null)}>
              Sign-out failed: {signOutError}
            </AlertBanner>
          ) : null}
          {children}
        </main>
      </div>

      <dialog
        ref={cmdDialogRef}
        className="app-dialog t-modal"
        aria-label="Quick navigation"
      >
        <div className="cmd-search-bar">
          <svg
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.75" />
            <path d="M13.5 13.5 17 17" />
          </svg>
          <input
            type="text"
            className="cmd-search-input"
            placeholder="Jump to a page…"
            aria-label="Jump to a page"
            value={cmdQuery}
            onChange={(event) => setCmdQuery(event.target.value)}
            autoFocus
          />
          <button
            type="button"
            className="btn btn--secondary btn--sm t-focus-ring"
            onClick={() => setCmdOpen(false)}
          >
            Esc
          </button>
        </div>
        <ul className="cmd-list">
          {cmdMatches.map((item) => (
            <li key={item.path}>
              <button
                type="button"
                className="cmd-item-btn t-focus-ring"
                onClick={() => {
                  setCmdOpen(false);
                  onNavigate(item.path);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                  <NavIcon kind={item.icon} />
                  <span>{item.label}</span>
                </span>
                <span className="cmd-item-hint">{item.path}</span>
              </button>
            </li>
          ))}
          {cmdMatches.length === 0 ? (
            <li className="sidebar-empty">No matching pages found.</li>
          ) : null}
        </ul>
      </dialog>
    </div>
  );
}
