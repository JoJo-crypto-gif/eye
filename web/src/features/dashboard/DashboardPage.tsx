import { PLATFORM_PERMISSIONS, type AuthMeResponse } from '@eye-clinic/shared';
import type { ShellHealthState } from '../../components/AppShell.js';
import { PageHeader } from '../../components/PageHeader.js';
import { formatAssignmentBranch, hasAnyPermission } from '../auth/access.js';

export type DashboardPageProps = {
  me: AuthMeResponse;
  health: ShellHealthState;
  onNavigate: (path: string) => void;
};

const ROLLOUT_STEPS = [
  {
    name: 'Foundation & Authentication',
    detail: 'Argon2id sessions, TOTP, passkeys, recovery codes, CSRF protection',
    progress: 100,
    status: 'Available',
    state: 'ok' as const,
  },
  {
    name: 'Branches',
    detail: 'Clinic branch directory, address & phone details, active status guards',
    progress: 100,
    status: 'Available',
    state: 'ok' as const,
  },
  {
    name: 'Staff Directory & Invites',
    detail: 'Steps 3–4 & 6 · Branch-scoped records, optional emailed logins, deactivation',
    progress: 25,
    status: 'Next',
    state: 'info' as const,
  },
  {
    name: 'Roles & Access',
    detail: 'Step 5 · Role definitions, per-role MFA requirements & branch assignments',
    progress: 10,
    status: 'Planned',
    state: 'neutral' as const,
  },
  {
    name: 'Audit Log',
    detail: 'Step 7 · Read-only, branch-filtered security & HR trail',
    progress: 10,
    status: 'Planned',
    state: 'neutral' as const,
  },
] as const;

export function DashboardPage({ me, health, onNavigate }: DashboardPageProps) {
  const hasAnyMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);
  const factorCount = (me.mfa.totpEnabled ? 1 : 0) + me.mfa.passkeyCount;

  const uniquePermissions = new Set<string>();
  for (const assignment of me.assignments) {
    for (const perm of assignment.permissions) {
      uniquePermissions.add(perm);
    }
  }

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Welcome back"
        description={`Signed in as ${me.user.email} — daily snapshot of access scope, MFA security, and system health.`}
        actions={
          <>
            {canReadBranches ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={() => onNavigate('/branches')}
              >
                <svg
                  width="14"
                  height="14"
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
                </svg>
                <span>Branches</span>
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => onNavigate('/settings')}
            >
              <span>Display settings</span>
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              onClick={() => onNavigate('/account')}
            >
              <span>Manage account &amp; security</span>
            </button>
          </>
        }
      />

      {/* 4-Column Executive KPI Strip */}
      <div className="kpi-grid" aria-label="Workspace overview metrics">
        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">MFA factors</span>
            <span className={`kpi-icon ${hasAnyMfa ? 'kpi-icon--ok' : 'kpi-icon--warn'}`} aria-hidden="true">
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
                <path d="m7.5 10 1.75 1.75L12.75 8" />
              </svg>
            </span>
          </div>
          <p className="kpi-value">{factorCount}</p>
          <p className="kpi-meta">
            {me.mfa.totpEnabled ? 'Authenticator active' : 'No authenticator'} · {me.mfa.passkeyCount}{' '}
            passkey{me.mfa.passkeyCount === 1 ? '' : 's'}
          </p>
        </article>

        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">Assigned roles</span>
            <span className="kpi-icon kpi-icon--brand" aria-hidden="true">
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="8" cy="7" r="2.75" />
                <path d="M2.75 16.5a5.25 5.25 0 0 1 10.5 0" />
                <circle cx="14.5" cy="8" r="2" />
                <path d="M14.5 12a3.75 3.75 0 0 1 3.25 3.75" />
              </svg>
            </span>
          </div>
          <p className="kpi-value">{me.assignments.length}</p>
          <p className="kpi-meta">
            {uniquePermissions.size} distinct permission{uniquePermissions.size === 1 ? '' : 's'}{' '}
            in scope
          </p>
        </article>

        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">System status</span>
            <span
              className={`kpi-icon ${health.kind === 'ok' ? 'kpi-icon--ok' : health.kind === 'error' ? 'kpi-icon--error' : ''}`}
              aria-hidden="true"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M2.5 10h3.25l2-5 3.5 10 2.25-5h4" />
              </svg>
            </span>
          </div>
          <p className="kpi-value">
            {health.kind === 'ok'
              ? 'Operational'
              : health.kind === 'error'
                ? 'Offline'
                : 'Checking'}
          </p>
          <p className="kpi-meta">
            {health.kind === 'ok'
              ? `Eye Clinic API · PostgreSQL ${health.data.database.toUpperCase()}`
              : health.kind === 'error'
                ? health.message
                : 'Verifying API connectivity…'}
          </p>
        </article>

        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">Session policy</span>
            <span className="kpi-icon" aria-hidden="true">
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="10" cy="10" r="7.25" />
                <path d="M10 6v4l2.75 1.75" />
              </svg>
            </span>
          </div>
          <p className="kpi-value">12h / 30m</p>
          <p className="kpi-meta">Max lifetime · idle timeout · 5m re-auth</p>
        </article>
      </div>

      {/* 2-Column Operational Panels */}
      <div className="panel-grid">
        <section className="security-card" aria-labelledby="dashboard-access-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="dashboard-access-heading">Your access &amp; branch scope</h2>
              <p className="security-card-sub">
                Roles and clinic branches enforced on every server request
              </p>
            </div>
            <button
              type="button"
              className="panel-link t-learn t-focus-ring"
              onClick={() => onNavigate('/account')}
            >
              <span>Open account</span>
              <span className="t-learn-chevron" aria-hidden="true">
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
                  <path d="M3 8h9" />
                  <path className="t-learn-arm t-learn-arm-top" d="M8.5 4.5 12 8" />
                  <path className="t-learn-arm t-learn-arm-bot" d="M12 8 8.5 11.5" />
                </svg>
              </span>
            </button>
          </div>

          {me.assignments.length > 0 ? (
            <ul className="check-list" aria-label="Assigned roles">
              {me.assignments.map((assignment) => (
                <li
                  key={`${assignment.roleId}-${assignment.branchId ?? 'all'}`}
                  className="check-list-row"
                >
                  <span style={{ fontWeight: 600, color: 'var(--ink)' }}>
                    {assignment.roleSlug} · {formatAssignmentBranch(assignment)}
                  </span>
                  <span
                    className={`role-chip${assignment.branchId === null ? ' role-chip--brand' : ''}`}
                  >
                    {assignment.branchId === null ? 'Global' : 'Branch'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="status-inset">
              No administrative roles are currently assigned to your account. You have access to
              your own Account &amp; Security settings.
            </div>
          )}
        </section>

        <section className="security-card" aria-labelledby="dashboard-security-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="dashboard-security-heading">Security &amp; MFA checks</h2>
              <p className="security-card-sub">
                Multi-factor readiness and step-up verification status
              </p>
            </div>
            <button
              type="button"
              className="panel-link t-learn t-focus-ring"
              onClick={() => onNavigate('/account')}
            >
              <span>Manage MFA</span>
              <span className="t-learn-chevron" aria-hidden="true">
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
                  <path d="M3 8h9" />
                  <path className="t-learn-arm t-learn-arm-top" d="M8.5 4.5 12 8" />
                  <path className="t-learn-arm t-learn-arm-bot" d="M12 8 8.5 11.5" />
                </svg>
              </span>
            </button>
          </div>

          <div className={`status-inset ${hasAnyMfa ? 'status-inset--ok' : 'status-inset--warn'}`}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flex: 'none' }}
            >
              {hasAnyMfa ? (
                <>
                  <circle cx="10" cy="10" r="7.5" />
                  <path d="m7 10.25 2 2 4.25-4.5" />
                </>
              ) : (
                <>
                  <path d="M10 3 2.5 16.5h15L10 3Z" />
                  <path d="M10 8v3.75M10 14.25h.01" />
                </>
              )}
            </svg>
            <span>
              {hasAnyMfa
                ? `MFA protected with ${factorCount} enrolled factor${factorCount === 1 ? '' : 's'}${me.mfa.mfaRequiredByRole ? ' (required by role)' : ''}.`
                : 'Multi-factor authentication is not yet enabled. Enrol an authenticator app or passkey in Account & Security.'}
            </span>
          </div>
        </section>

        {/* Bottom Rollout Progress Panel */}
        <section className="security-card panel-full" aria-labelledby="dashboard-roadmap-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="dashboard-roadmap-heading">HR &amp; Access module rollout</h2>
              <p className="security-card-sub">
                Navigation entries appear in the sidebar automatically as each Phase 3 step ships
              </p>
            </div>
            <span className="status-badge" data-state="info">
              Phase 3 in progress
            </span>
          </div>

          <ul className="progress-list">
            {ROLLOUT_STEPS.map((step) => (
              <li key={step.name} className="progress-row">
                <div className="progress-row-info">
                  <div className="progress-row-title">{step.name}</div>
                  <div className="progress-row-meta">{step.detail}</div>
                </div>
                <div className="progress-row-meter">
                  <span className="status-badge" data-state={step.state}>
                    {step.status}
                  </span>
                  <div className="progress-track" aria-hidden="true">
                    <div
                      className={`progress-fill${step.progress === 100 ? ' progress-fill--done' : ''}`}
                      style={{ width: `${step.progress}%` }}
                    />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
