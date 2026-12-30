import { HR_PERMISSIONS, PLATFORM_PERMISSIONS, type AuthMeResponse } from '@eye-clinic/shared';
import type { ShellHealthState } from '../../components/AppShell.js';
import { PageHeader } from '../../components/PageHeader.js';
import { formatAssignmentBranch, hasAnyPermission } from '../auth/access.js';

export type DashboardPageProps = {
  me: AuthMeResponse;
  health: ShellHealthState;
  onNavigate: (path: string) => void;
};

function summarizeBranchAccess(me: AuthMeResponse): string {
  if (me.assignments.length === 0) {
    return 'Personal account access only';
  }
  if (me.assignments.some((assignment) => assignment.branchId === null)) {
    return 'Includes all clinic branches';
  }
  const branchNames = new Set(
    me.assignments.map((assignment) => formatAssignmentBranch(assignment)),
  );
  if (branchNames.size === 1) {
    return [...branchNames][0] ?? 'Assigned clinic branch';
  }
  return `${branchNames.size} clinic branches`;
}

export function DashboardPage({ me, health, onNavigate }: DashboardPageProps) {
  const hasAnyMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);
  const canReadStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);
  const canReadRoles = hasAnyPermission(me, PLATFORM_PERMISSIONS.AUTH_ROLES_READ);
  const canReadAudit = hasAnyPermission(me, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ);
  const factorCount = (me.mfa.totpEnabled ? 1 : 0) + me.mfa.passkeyCount;

  const mfaDetail = [
    me.mfa.totpEnabled ? 'Authenticator app active' : 'No authenticator app',
    `${me.mfa.passkeyCount} passkey${me.mfa.passkeyCount === 1 ? '' : 's'}`,
  ].join(' · ');

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Welcome back"
        description={`Signed in as ${me.user.email}.`}
        actions={
          <>
            {canReadStaff ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={() => onNavigate('/staff')}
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
                  <circle cx="8" cy="6.75" r="3" />
                  <path d="M2.5 16.5a5.5 5.5 0 0 1 11 0" />
                  <path d="M13.5 6.25a2.5 2.5 0 0 1 0 4.5M15.5 16.5a4.5 4.5 0 0 0-2-3.75" />
                </svg>
                <span>Staff</span>
              </button>
            ) : null}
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
            {canReadRoles ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={() => onNavigate('/roles')}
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
                  <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
                  <path d="m7.5 10 1.75 1.75L12.75 8" />
                </svg>
                <span>Roles</span>
              </button>
            ) : null}
            {canReadAudit ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={() => onNavigate('/audit-logs')}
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
                  <path d="M5 3.5h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z" />
                  <path d="M7 7.5h6M7 10.5h6M7 13.5h4" />
                </svg>
                <span>Audit Log</span>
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
              <span>Account &amp; Security</span>
            </button>
          </>
        }
      />

      {/* Real-Data Staff Summary Strip */}
      <div className="kpi-grid kpi-grid--3" aria-label="Account and workspace summary">
        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">Two-step verification</span>
            <span
              className={`kpi-icon ${hasAnyMfa ? 'kpi-icon--ok' : 'kpi-icon--warn'}`}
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
                <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
                <path d="m7.5 10 1.75 1.75L12.75 8" />
              </svg>
            </span>
          </div>
          <p className="kpi-value">{hasAnyMfa ? 'Protected' : 'Not set up'}</p>
          <p className="kpi-meta">{mfaDetail}</p>
        </article>

        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">Your clinic access</span>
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
          <p className="kpi-value">
            {me.assignments.length === 0
              ? 'Personal'
              : `${me.assignments.length} role${me.assignments.length === 1 ? '' : 's'}`}
          </p>
          <p className="kpi-meta">{summarizeBranchAccess(me)}</p>
        </article>

        <article className="kpi-card">
          <div className="kpi-card-top">
            <span className="kpi-label">Clinic system</span>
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
              ? 'Online'
              : health.kind === 'error'
                ? 'Offline'
                : 'Checking'}
          </p>
          <p className="kpi-meta">
            {health.kind === 'ok'
              ? 'Connected and ready'
              : health.kind === 'error'
                ? health.message
                : 'Checking connection…'}
          </p>
        </article>
      </div>

      {/* 2-Column Staff Overview Panels */}
      <div className="panel-grid">
        <section className="security-card" aria-labelledby="dashboard-access-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="dashboard-access-heading">Your roles &amp; branches</h2>
              <p className="security-card-sub">
                Clinic locations and access assigned to your account
              </p>
            </div>
            {canReadBranches ? (
              <button
                type="button"
                className="panel-link t-learn t-focus-ring"
                onClick={() => onNavigate('/branches')}
              >
                <span>View branches</span>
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
            ) : null}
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
                    {assignment.branchId === null ? 'All branches' : 'Branch'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="status-inset">
              No administrative roles are assigned to your account. You can still manage your own
              Account &amp; Security settings.
            </div>
          )}
        </section>

        <section className="security-card" aria-labelledby="dashboard-security-heading">
          <div className="security-card-header">
            <div className="security-card-title-group">
              <h2 id="dashboard-security-heading">Account security</h2>
              <p className="security-card-sub">
                Password, authenticator app, passkeys, and recovery codes
              </p>
            </div>
            <button
              type="button"
              className="panel-link t-learn t-focus-ring"
              onClick={() => onNavigate('/account')}
            >
              <span>Manage security</span>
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
                ? `Two-step verification is active (${factorCount} enrolled factor${factorCount === 1 ? '' : 's'}${me.mfa.mfaRequiredByRole ? ', required by your role' : ''}).`
                : 'Two-step verification is not yet enabled. Add an authenticator app or passkey in Account & Security.'}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
