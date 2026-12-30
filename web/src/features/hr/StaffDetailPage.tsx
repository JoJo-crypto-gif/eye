import {
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type StaffSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { fetchBranches } from '../../api/branches.js';
import { createStaffLogin, fetchStaffById, resendStaffInvite } from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { FloatingField } from '../../components/FloatingField.js';
import { PageHeader } from '../../components/PageHeader.js';
import { Spinner } from '../../components/Spinner.js';
import { useToast } from '../../components/ToastProvider.js';
import { hasAnyPermission, hasPermissionForBranch } from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import { StaffRolesCard } from '../roles/StaffRolesCard.js';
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
  /** Optional initial banner notice (used by render tests). */
  initialBanner?: { kind: 'success' | 'warn'; text: string } | null;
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
  initialBanner = null,
}: StaffDetailPageProps) {
  const canReadStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);

  const toast = useToast();
  const inviteEmailInputId = useId();
  const [record, setRecord] = useState<StaffSummary | null>(initialStaff ?? null);
  const [branches, setBranches] = useState<StaffBranchOption[]>(() =>
    initialBranches ? [...initialBranches] : [],
  );
  const [loading, setLoading] = useState(initialStaff === undefined && canReadStaff);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'warn'; text: string } | null>(
    initialBanner,
  );
  const [editOpen, setEditOpen] = useState(false);
  const [inviteEmailInput, setInviteEmailInput] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);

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

  const canManageLogin =
    canEditRecord &&
    record !== null &&
    hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, record.branchId);

  const loginBadge = record ? formatLoginStatusBadge(record.loginStatus.state) : null;

  async function handleCreateLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record) return;
    setError(null);
    setBanner(null);

    const emailToUse = record.email ?? inviteEmailInput.trim().toLowerCase();
    if (!emailToUse) {
      setError('Enter a work email address before creating a login.');
      return;
    }

    setInviteBusy(true);
    try {
      const res = await createStaffLogin(
        record.id,
        record.email ? {} : { email: emailToUse },
      );
      setRecord(res.staff);
      setInviteEmailInput('');
      if (res.inviteEmailSent) {
        toast.success(
          `${res.message} Setup link sent to ${res.staff.loginStatus.loginEmail ?? emailToUse} (valid until ${formatDateTime(res.inviteExpiresAt)}).`,
          6500,
        );
      } else {
        setBanner({
          kind: 'warn',
          text: res.warning ?? res.message,
        });
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not create login and send invite.'));
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleResendInvite() {
    if (!record) return;
    setError(null);
    setBanner(null);
    setInviteBusy(true);
    try {
      const res = await resendStaffInvite(record.id);
      setRecord(res.staff);
      if (res.inviteEmailSent) {
        toast.success(
          `${res.message} Sent to ${res.staff.loginStatus.loginEmail ?? 'staff email'} (valid until ${formatDateTime(res.inviteExpiresAt)}).`,
          6500,
        );
      } else {
        setBanner({
          kind: 'warn',
          text: res.warning ?? res.message,
        });
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not resend invite email.'));
    } finally {
      setInviteBusy(false);
    }
  }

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
        <AlertBanner kind={banner.kind} onDismiss={() => setBanner(null)}>
          {banner.text}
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

              {canManageLogin && record.loginStatus.state === 'none' ? (
                <form className="login-action-panel" onSubmit={handleCreateLogin}>
                  {!record.email ? (
                    <FloatingField
                      id={inviteEmailInputId}
                      name="email"
                      type="email"
                      label="Work email for invite"
                      value={inviteEmailInput}
                      onChange={setInviteEmailInput}
                      maxLength={254}
                      autoComplete="email"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                    />
                  ) : (
                    <p className="field-hint">
                      Creates a new login account for <strong>{record.email}</strong> and emails a
                      single-use 72-hour password setup link.
                    </p>
                  )}
                  <div className="btn-row">
                    <button
                      type="submit"
                      className="btn btn--primary btn--sm t-press t-focus-ring"
                      disabled={inviteBusy}
                      aria-busy={inviteBusy || undefined}
                    >
                      {inviteBusy ? (
                        <>
                          <Spinner size={14} decorative />
                          <span>Sending invite…</span>
                        </>
                      ) : (
                        'Create login & send invite'
                      )}
                    </button>
                  </div>
                </form>
              ) : canManageLogin && record.loginStatus.state === 'invited' ? (
                <div className="login-action-panel">
                  <p className="field-hint">
                    This staff member has not set a password yet. Resending sends a fresh 72-hour
                    link and immediately voids any previous unused invite link.
                  </p>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm t-press t-focus-ring"
                      onClick={() => void handleResendInvite()}
                      disabled={inviteBusy}
                      aria-busy={inviteBusy || undefined}
                    >
                      {inviteBusy ? (
                        <>
                          <Spinner size={14} decorative />
                          <span>Resending…</span>
                        </>
                      ) : (
                        'Resend invite'
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="field-hint" style={{ marginBlockStart: '1rem' }}>
                  {record.isActive
                    ? record.loginStatus.state === 'active'
                      ? 'Password is set. Manage role assignments below; staff deactivation will be enabled in the next step.'
                      : 'Staff records and logins are separate. Creating logins requires user-write permission at this branch.'
                    : 'This staff record is inactive and cannot be edited or invited.'}
                </p>
              )}
            </section>
          </div>

          {record.userId ? (
            <StaffRolesCard me={me} staff={record} branches={branches} />
          ) : null}

          {canEditRecord ? (
            <StaffFormDialog
              open={editOpen}
              me={me}
              staff={record}
              writableBranches={writableBranches}
              onSaved={(saved) => {
                const invitedEmailChanged =
                  record.loginStatus.state === 'invited' && saved.email !== record.email;
                setEditOpen(false);
                setRecord(saved);
                if (invitedEmailChanged) {
                  toast.success(
                    `Updated staff record and login email to ${saved.loginStatus.loginEmail ?? saved.email}. Any pending invite or reset links were voided — click Resend invite to email a fresh link.`,
                    7000,
                  );
                } else {
                  toast.success(`Updated staff record for ${saved.firstName} ${saved.lastName}.`);
                }
              }}
              onCancel={() => setEditOpen(false)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
