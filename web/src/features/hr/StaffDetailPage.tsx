import {
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type StaffSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchBranches } from '../../api/branches.js';
import { fetchStaffById } from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { hasAnyPermission, hasPermissionForBranch } from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import { StaffFormDialog, type StaffBranchOption } from './StaffFormDialog.js';
import { formatLoginStatusBadge } from './StaffPage.js';

export type StaffDetailPageProps = {
  me: AuthMeResponse;
  staffId: string;
  onNavigate: (path: string) => void;
  /** Optional initial staff record (used by render tests). */
  initialStaff?: StaffSummary;
  /** Optional initial writable branches (used by render tests). */
  initialBranches?: readonly StaffBranchOption[];
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function StaffDetailPage({
  me,
  staffId,
  onNavigate,
  initialStaff,
  initialBranches,
}: StaffDetailPageProps) {
  const canReadStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);

  const [record, setRecord] = useState<StaffSummary | null>(initialStaff ?? null);
  const [branches, setBranches] = useState<StaffBranchOption[]>(() =>
    initialBranches ? [...initialBranches] : [],
  );
  const [loading, setLoading] = useState(initialStaff === undefined && canReadStaff);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  const loadRecord = useCallback(
    async (signal?: AbortSignal) => {
      if (!canReadStaff) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStaffById(staffId, { signal });
        if (signal?.aborted) return;
        setRecord(res);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(formatAuthError(err, 'Could not load staff details.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [canReadStaff, staffId],
  );

  useEffect(() => {
    if (!canReadStaff) return;
    const controller = new AbortController();
    void loadRecord(controller.signal);
    return () => controller.abort();
  }, [canReadStaff, loadRecord]);

  useEffect(() => {
    if (!canReadStaff || !canReadBranches || initialBranches !== undefined) return;
    const controller = new AbortController();
    fetchBranches({ page: 1, pageSize: 100 }, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setBranches(
          res.items.map((b) => ({
            id: b.id,
            code: b.code,
            name: b.name,
            isActive: b.isActive,
          })),
        );
      })
      .catch(() => {
        // Current staff branch remains selectable in edit dialog.
      });
    return () => controller.abort();
  }, [canReadStaff, canReadBranches, initialBranches]);

  const writableBranches = useMemo(
    () =>
      branches.filter(
        (branch) =>
          branch.isActive && hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_WRITE, branch.id),
      ),
    [branches, me],
  );

  if (!canReadStaff) {
    return (
      <div className="dashboard-stack">
        <PageHeader title="Staff details" description="Branch-scoped HR staff record." />
        <section className="security-card" aria-labelledby="staff-detail-denied-heading">
          <h2 id="staff-detail-denied-heading">Staff access required</h2>
          <p style={{ marginBlockStart: '0.5rem' }}>
            Your current roles do not include permission to view staff records.
          </p>
          <button
            type="button"
            className="btn btn--secondary btn--sm t-press t-focus-ring"
            onClick={() => onNavigate('/')}
          >
            Back to Dashboard
          </button>
        </section>
      </div>
    );
  }

  const canEditRecord =
    record !== null &&
    record.isActive &&
    hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_WRITE, record.branchId);

  const loginBadge = record ? formatLoginStatusBadge(record.loginStatus.state) : null;

  return (
    <div className="dashboard-stack">
      <div className="detail-breadcrumb">
        <button
          type="button"
          className="btn btn--secondary btn--sm t-press t-focus-ring"
          onClick={() => onNavigate('/staff')}
        >
          ← Back to Staff
        </button>
      </div>

      {banner ? (
        <AlertBanner kind="success" onDismiss={() => setBanner(null)}>
          {banner}
        </AlertBanner>
      ) : null}

      {error ? (
        <AlertBanner kind="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      ) : null}

      {loading && !record ? (
        <section className="security-card" role="status" aria-live="polite" aria-label="Loading staff details">
          <div className="t-skel-skeleton is-pulsing skel-card-row">
            <span className="t-skel-bar" style={{ width: '40%' }} />
            <span className="t-skel-bar" style={{ width: '68%', height: '0.75rem' }} />
          </div>
        </section>
      ) : record ? (
        <>
          <PageHeader
            title={`${record.firstName} ${record.lastName}`}
            description={`${record.jobTitle} · ${record.branchName} (${record.employeeCode})`}
            actions={
              canEditRecord ? (
                <button
                  type="button"
                  className="btn btn--primary btn--sm t-press t-focus-ring"
                  onClick={() => {
                    setBanner(null);
                    setEditOpen(true);
                  }}
                >
                  Edit details
                </button>
              ) : null
            }
          />

          <div className="security-grid">
            <section className="security-card" aria-labelledby="staff-profile-heading">
              <div className="security-card-header">
                <h2 id="staff-profile-heading">Employment &amp; contact</h2>
                <span className="status-badge" data-state={record.isActive ? 'ok' : 'neutral'}>
                  {record.isActive ? 'Active' : 'Inactive'}
                </span>
              </div>

              <dl className="detail-dl">
                <div className="detail-dl-row">
                  <dt>Employee code</dt>
                  <dd>
                    <span className="code-pill tabular-nums">{record.employeeCode}</span>
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Home branch</dt>
                  <dd>
                    {record.branchName} <span className="field-hint">({record.branchCode})</span>
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Job title</dt>
                  <dd>{record.jobTitle}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Department</dt>
                  <dd>{record.department ?? <span className="muted-dash">—</span>}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Work email</dt>
                  <dd>{record.email ?? <span className="muted-dash">—</span>}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Phone</dt>
                  <dd className="tabular-nums">
                    {record.phone ?? <span className="muted-dash">—</span>}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Hire date</dt>
                  <dd className="tabular-nums">
                    {record.hireDate ?? <span className="muted-dash">—</span>}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Created</dt>
                  <dd className="tabular-nums">{formatDateTime(record.createdAt)}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Last updated</dt>
                  <dd className="tabular-nums">{formatDateTime(record.updatedAt)}</dd>
                </div>
              </dl>
            </section>

            <section className="security-card" aria-labelledby="staff-login-heading">
              <div className="security-card-header">
                <h2 id="staff-login-heading">Login &amp; access status</h2>
                {loginBadge ? (
                  <span className="status-badge" data-state={loginBadge.badgeState}>
                    {loginBadge.label}
                  </span>
                ) : null}
              </div>

              <dl className="detail-dl">
                <div className="detail-dl-row">
                  <dt>Account status</dt>
                  <dd>{loginBadge?.label ?? 'No login'}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Login email</dt>
                  <dd>{record.loginStatus.loginEmail ?? <span className="muted-dash">—</span>}</dd>
                </div>
              </dl>

              <p className="field-hint" style={{ marginBlockStart: '1rem' }}>
                {record.isActive
                  ? 'Staff records and logins are separate. Optional invite emails, role assignments, and staff deactivation will be enabled in the next steps.'
                  : 'This staff record is inactive and cannot be edited.'}
              </p>
            </section>
          </div>

          {canEditRecord ? (
            <StaffFormDialog
              open={editOpen}
              staff={record}
              writableBranches={writableBranches}
              onSaved={(saved) => {
                setEditOpen(false);
                setRecord(saved);
                setBanner(`Updated staff record for ${saved.firstName} ${saved.lastName}.`);
              }}
              onCancel={() => setEditOpen(false)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
