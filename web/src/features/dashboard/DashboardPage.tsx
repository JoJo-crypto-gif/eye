import { PLATFORM_PERMISSIONS, type AuthMeResponse } from '@eye-clinic/shared';
import type { ShellHealthState } from '../../components/AppShell.js';
import { formatAssignmentBranch, hasAnyPermission } from '../auth/access.js';

export type DashboardPageProps = {
  me: AuthMeResponse;
  health: ShellHealthState;
  onNavigate: (path: string) => void;
};

export function DashboardPage({ me, health, onNavigate }: DashboardPageProps) {
  const hasAnyMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);

  return (
    <div className="dashboard-stack">
      <section className="security-card" aria-labelledby="dashboard-welcome-heading">
        <div className="security-card-header">
          <h2 id="dashboard-welcome-heading">Welcome back</h2>
          <span className="status-badge" data-state={hasAnyMfa ? 'ok' : 'warn'}>
            {hasAnyMfa ? 'MFA protected' : 'MFA not enabled'}
          </span>
        </div>
        <p>
          Signed in as <strong>{me.user.email}</strong>. This dashboard placeholder will grow with
          branch staffing, leave, and licence metrics as HR modules come online.
        </p>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn--primary btn--sm t-press t-focus-ring"
            onClick={() => onNavigate('/account')}
          >
            Manage account &amp; security
          </button>
          {canReadBranches ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => onNavigate('/branches')}
            >
              View clinic branches
            </button>
          ) : null}
        </div>
      </section>

      <div className="security-grid">
        <section className="security-card" aria-labelledby="dashboard-access-heading">
          <div className="security-card-header">
            <h2 id="dashboard-access-heading">Your access</h2>
            <span className="status-badge" data-state="neutral">
              {me.assignments.length} role{me.assignments.length === 1 ? '' : 's'}
            </span>
          </div>
          {me.assignments.length > 0 ? (
            <ul className="role-chip-list" aria-label="Assigned roles">
              {me.assignments.map((assignment) => (
                <li
                  key={`${assignment.roleId}-${assignment.branchId ?? 'all'}`}
                  className="role-chip"
                >
                  {assignment.roleSlug} · {formatAssignmentBranch(assignment)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="field-hint">
              No administrative roles are currently assigned to your account. You have access to
              your own Account &amp; Security settings.
            </p>
          )}
        </section>

        <section className="security-card" aria-labelledby="dashboard-system-heading">
          <div className="security-card-header">
            <h2 id="dashboard-system-heading">System status</h2>
            <span
              className="status-badge"
              data-state={
                health.kind === 'ok' ? 'ok' : health.kind === 'error' ? 'error' : 'loading'
              }
            >
              {health.kind === 'ok'
                ? 'Operational'
                : health.kind === 'error'
                  ? 'Unavailable'
                  : 'Checking…'}
            </span>
          </div>
          <p>
            {health.kind === 'ok'
              ? `Connected to Eye Clinic API and PostgreSQL (${health.data.database.toUpperCase()}).`
              : health.kind === 'error'
                ? `Health check failed: ${health.message}`
                : 'Verifying API and database connectivity…'}
          </p>
        </section>

        <section
          className="security-card security-card--full"
          aria-labelledby="dashboard-roadmap-heading"
        >
          <div className="security-card-header">
            <h2 id="dashboard-roadmap-heading">Phase 3 modules</h2>
            <span className="status-badge" data-state="neutral">
              In progress
            </span>
          </div>
          <p style={{ marginBlockEnd: '0.75rem' }}>
            Navigation entries for each HR &amp; Access module will appear in the sidebar as each
            step ships:
          </p>
          <ul className="item-list" style={{ marginBlockEnd: 0 }}>
            <li className="item-list-row">
              <strong>Branches</strong>
              <span className="item-list-meta">Available · Clinic branch directory &amp; management</span>
            </li>
            <li className="item-list-row">
              <strong>Staff Directory &amp; Invites</strong>
              <span className="item-list-meta">Steps 3–4 &amp; 6 · Branch-scoped records, optional logins, deactivation</span>
            </li>
            <li className="item-list-row">
              <strong>Roles &amp; Access</strong>
              <span className="item-list-meta">Step 5 · Role definitions, MFA requirements &amp; branch assignments</span>
            </li>
            <li className="item-list-row">
              <strong>Audit Log</strong>
              <span className="item-list-meta">Step 7 · Read-only, branch-filtered security &amp; HR trail</span>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
