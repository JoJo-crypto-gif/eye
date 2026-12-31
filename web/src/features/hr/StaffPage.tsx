import {
  EMPLOYMENT_TYPE_LABELS,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type CreateStaffResponse,
  type StaffDetail,
  type StaffListResponse,
  type StaffLoginState,
  type StaffSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchBranches } from '../../api/branches.js';
import { fetchStaffById, fetchStaffList } from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { RowActionsMenu, type RowActionItem } from '../../components/RowActionsMenu.js';
import { SelectDropdown } from '../../components/SelectDropdown.js';
import { useToast } from '../../components/ToastProvider.js';
import {
  formatAssignmentBranch,
  hasAnyPermission,
  hasPermissionForBranch,
} from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import { getStaffInitials, StaffAvatar } from './StaffAvatar.js';
import {
  StaffFormDialog,
  type StaffBranchOption,
  type StaffSaveMeta,
} from './StaffFormDialog.js';

export { getStaffInitials };

type StatusFilter = 'all' | 'active' | 'inactive';

export type StaffPageProps = {
  me: AuthMeResponse;
  onNavigate: (path: string) => void;
  /** Optional initial staff list (used by render tests). */
  initialData?: StaffListResponse;
  /** Optional initial branch options (used by render tests). */
  initialBranches?: readonly StaffBranchOption[];
  /** Optional initial load error (used by render tests). */
  initialError?: string | null;
  /** Optional initial warning banner text (used by render tests). */
  initialWarnBanner?: string | null;
};

export function combineStaffWarnings(
  ...warnings: ReadonlyArray<string | null | undefined>
): string | null {
  const parts = warnings
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry.length > 0);
  return parts.length > 0 ? parts.join(' ') : null;
}

export function resolveStaffSaveFeedback(params: {
  previousStaff: Pick<StaffSummary, 'branchId' | 'email' | 'loginStatus'> | null;
  saved: Pick<
    CreateStaffResponse,
    | 'branchId'
    | 'branchName'
    | 'employeeCode'
    | 'firstName'
    | 'lastName'
    | 'email'
    | 'loginStatus'
    | 'inviteEmailSent'
    | 'warning'
  >;
  photoWarning?: string | null;
}): { warnBanner: string | null; toast: { text: string; durationMs?: number } | null } {
  const { previousStaff, saved, photoWarning } = params;

  if (previousStaff !== null) {
    const editFeedback = resolveStaffEditFeedback(previousStaff, saved);
    const combinedWarn = combineStaffWarnings(
      editFeedback.kind === 'warn' ? editFeedback.text : null,
      photoWarning,
    );
    if (combinedWarn) {
      return { warnBanner: combinedWarn, toast: null };
    }
    return { warnBanner: null, toast: { text: editFeedback.text } };
  }

  const inviteWarn =
    saved.inviteEmailSent === false
      ? `Created staff record for ${saved.firstName} ${saved.lastName} (${saved.employeeCode}), but ${saved.warning ?? 'the invite email was not sent — open their profile and use Resend invite.'}`
      : null;

  const combinedCreateWarn = combineStaffWarnings(inviteWarn, photoWarning);
  if (combinedCreateWarn) {
    const inviteSuccessToast =
      !inviteWarn && saved.loginStatus.state === 'invited' && saved.loginStatus.loginEmail
        ? {
            text: `Emailed a 72-hour invite to ${saved.loginStatus.loginEmail}.`,
            durationMs: 6500,
          }
        : null;
    return { warnBanner: combinedCreateWarn, toast: inviteSuccessToast };
  }

  if (saved.loginStatus.state === 'invited' && saved.loginStatus.loginEmail) {
    return {
      warnBanner: null,
      toast: {
        text: `Created staff record for ${saved.firstName} ${saved.lastName} (${saved.employeeCode}) and emailed a 72-hour invite to ${saved.loginStatus.loginEmail}.`,
        durationMs: 6500,
      },
    };
  }

  return {
    warnBanner: null,
    toast: {
      text: `Created staff record for ${saved.firstName} ${saved.lastName} (${saved.employeeCode}).`,
    },
  };
}

export function resolveStaffEditFeedback(
  previousStaff: Pick<StaffSummary, 'branchId' | 'email' | 'loginStatus'>,
  saved: Pick<
    StaffSummary,
    'branchId' | 'branchName' | 'employeeCode' | 'firstName' | 'lastName' | 'email' | 'loginStatus'
  >,
): { kind: 'warn' | 'toast'; text: string } {
  const invitedEmailChanged =
    previousStaff.loginStatus.state === 'invited' && saved.email !== previousStaff.email;
  const transferred = saved.branchId !== previousStaff.branchId;
  const transferNote = transferred
    ? ` Moved home branch to ${saved.branchName} — role assignments do not move automatically, so review their branch roles if needed.`
    : '';

  if (invitedEmailChanged) {
    return {
      kind: 'warn',
      text: `Updated staff record and login email to ${saved.loginStatus.loginEmail ?? saved.email}. Any pending invite or reset links were voided — open their profile and click Resend invite to email a fresh link.${transferNote}`,
    };
  }

  if (transferred) {
    return {
      kind: 'warn',
      text: `Updated staff record for ${saved.firstName} ${saved.lastName} (${saved.employeeCode}) and moved home branch to ${saved.branchName}. Role assignments do not move automatically — review their branch roles if needed.`,
    };
  }

  return {
    kind: 'toast',
    text: `Updated staff record for ${saved.firstName} ${saved.lastName} (${saved.employeeCode}).`,
  };
}

const PAGE_SIZE = 20;

export function formatLoginStatusBadge(state: StaffLoginState): {
  label: string;
  badgeState: 'ok' | 'warn' | 'error' | 'neutral';
} {
  switch (state) {
    case 'active':
      return { label: 'Active login', badgeState: 'ok' };
    case 'invited':
      return { label: 'Invite sent', badgeState: 'warn' };
    case 'disabled':
      return { label: 'Login disabled', badgeState: 'error' };
    default:
      return { label: 'No login', badgeState: 'neutral' };
  }
}

function buildFallbackBranchesFromMe(me: AuthMeResponse): StaffBranchOption[] {
  const byId = new Map<string, StaffBranchOption>();
  for (const assignment of me.assignments) {
    if (
      assignment.branchId &&
      assignment.permissions.includes(HR_PERMISSIONS.STAFF_READ) &&
      !byId.has(assignment.branchId)
    ) {
      byId.set(assignment.branchId, {
        id: assignment.branchId,
        code: 'BRANCH',
        name: formatAssignmentBranch(assignment),
        isActive: true,
      });
    }
  }
  return [...byId.values()];
}

export function StaffPage({
  me,
  onNavigate,
  initialData,
  initialBranches,
  initialError = null,
  initialWarnBanner = null,
}: StaffPageProps) {
  const canReadStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);
  const canWriteAnyStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_WRITE);
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);

  const toast = useToast();
  const [data, setData] = useState<StaffListResponse | null>(initialData ?? null);
  const [branches, setBranches] = useState<StaffBranchOption[]>(() =>
    initialBranches ? [...initialBranches] : buildFallbackBranchesFromMe(me),
  );
  const [loading, setLoading] = useState(
    initialData === undefined && initialError === null && canReadStaff,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [warnBanner, setWarnBanner] = useState<string | null>(initialWarnBanner);

  const [page, setPage] = useState(initialData?.pagination.page ?? 1);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [branchFilter, setBranchFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffDetail | null>(null);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);

  const readableBranches = useMemo(
    () =>
      branches.filter((branch) =>
        hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_READ, branch.id),
      ),
    [branches, me],
  );

  const writableBranches = useMemo(
    () =>
      branches.filter(
        (branch) =>
          branch.isActive && hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_WRITE, branch.id),
      ),
    [branches, me],
  );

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
        // Fallback branch options from assignments remain available if branch directory fails.
      });
    return () => controller.abort();
  }, [canReadStaff, canReadBranches, initialBranches]);

  const loadStaff = useCallback(
    async (signal?: AbortSignal) => {
      if (!canReadStaff) return;
      setLoading(true);
      setError(null);
      try {
        const response = await fetchStaffList(
          {
            page,
            pageSize: PAGE_SIZE,
            branchId: branchFilter || undefined,
            isActive:
              statusFilter === 'active'
                ? true
                : statusFilter === 'inactive'
                  ? false
                  : undefined,
            search: appliedSearch || undefined,
          },
          { signal },
        );
        if (signal?.aborted) return;
        setData(response);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(formatAuthError(err, 'Could not load staff records.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [canReadStaff, page, branchFilter, statusFilter, appliedSearch],
  );

  useEffect(() => {
    if (!canReadStaff) return;
    const controller = new AbortController();
    void loadStaff(controller.signal);
    return () => controller.abort();
  }, [canReadStaff, loadStaff]);

  function handleSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setBranchFilter('');
    setStatusFilter('all');
    setPage(1);
  }

  function openCreateDialog() {
    setWarnBanner(null);
    setEditingStaff(null);
    setDialogOpen(true);
  }

  async function openEditDialog(record: StaffSummary) {
    if (loadingEditId !== null) return;
    setWarnBanner(null);
    setError(null);
    setLoadingEditId(record.id);
    try {
      const detail = await fetchStaffById(record.id);
      setEditingStaff(detail);
      setDialogOpen(true);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not load staff details for editing.'));
    } finally {
      setLoadingEditId(null);
    }
  }

  async function handleSaved(saved: CreateStaffResponse, saveMeta?: StaffSaveMeta) {
    const previousStaff = editingStaff;
    setDialogOpen(false);
    setEditingStaff(null);
    const outcome = resolveStaffSaveFeedback({
      previousStaff,
      saved,
      photoWarning: saveMeta?.photoWarning,
    });
    setWarnBanner(outcome.warnBanner);
    if (outcome.toast) {
      toast.success(outcome.toast.text, outcome.toast.durationMs);
    }
    await loadStaff();
  }

  if (!canReadStaff) {
    return (
      <div className="dashboard-stack">
        <PageHeader title="Staff" description="Clinic staff directory and branch rosters." />
        <section className="security-card" aria-labelledby="staff-denied-heading">
          <h2 id="staff-denied-heading">Staff access required</h2>
          <p style={{ marginBlockStart: '0.5rem' }}>
            Your current roles do not include permission to view staff records. Contact an
            Administrator if you need HR directory access.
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

  const items = data?.items ?? [];
  const pagination = data?.pagination;
  const hasFilters = appliedSearch.length > 0 || statusFilter !== 'all' || branchFilter.length > 0;

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Staff"
        description={
          canWriteAnyStaff
            ? 'Branch-scoped clinic staff directory. Create profiles or update details for branches you manage.'
            : 'Read-only clinic staff directory scoped to your assigned branches.'
        }
        actions={
          canWriteAnyStaff ? (
            <button
              type="button"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              onClick={openCreateDialog}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M8 3.25v9.5M3.25 8h9.5" />
              </svg>
              <span>Add staff</span>
            </button>
          ) : null
        }
      />

      {warnBanner ? (
        <AlertBanner kind="warn" onDismiss={() => setWarnBanner(null)}>
          {warnBanner}
        </AlertBanner>
      ) : null}

      {error ? (
        <AlertBanner kind="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      ) : null}

      <section className="directory-panel" aria-labelledby="staff-table-caption">
        <div className="directory-toolbar">
          <div className="status-tab-row" role="group" aria-label="Filter staff by status">
            {(
              [
                { id: 'all', label: 'All staff' },
                { id: 'active', label: 'Active' },
                { id: 'inactive', label: 'Inactive' },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`status-tab t-press t-focus-ring${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                >
                  <span>{tab.label}</span>
                  {active && pagination ? (
                    <span className="status-tab-count">{pagination.total}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <form
            className="directory-search-bar"
            onSubmit={handleSearchSubmit}
            role="search"
            aria-label="Filter staff"
          >
            <div className="directory-search-field">
              <label htmlFor="staff-search" className="visually-hidden">
                Search staff
              </label>
              <span className="input-leading-icon" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                >
                  <circle cx="9" cy="9" r="5.75" />
                  <path d="M13.5 13.5 17 17" />
                </svg>
              </span>
              <input
                id="staff-search"
                name="search"
                type="search"
                className="input-control input-control--sm input-control--with-icon t-focus-ring"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search name, code, title, email…"
                maxLength={120}
              />
            </div>

            {readableBranches.length > 0 ? (
              <div className="directory-search-select">
                <label id="staff-branch-filter-label" htmlFor="staff-branch-filter" className="visually-hidden">
                  Home branch
                </label>
                <SelectDropdown
                  id="staff-branch-filter"
                  name="branchId"
                  size="sm"
                  ariaLabelledBy="staff-branch-filter-label"
                  value={branchFilter}
                  onChange={(next) => {
                    setBranchFilter(next);
                    setPage(1);
                  }}
                  options={[
                    { value: '', label: 'All accessible branches' },
                    ...readableBranches.map((branch) => ({
                      value: branch.id,
                      label: `${branch.name}${branch.isActive ? '' : ' (Inactive)'}`,
                    })),
                  ]}
                />
              </div>
            ) : null}

            <div className="directory-search-actions">
              <button type="submit" className="btn btn--secondary btn--sm t-press t-focus-ring">
                Apply
              </button>
              {hasFilters ? (
                <button
                  type="button"
                  className="btn btn--link btn--sm t-focus-ring"
                  onClick={handleResetFilters}
                >
                  Reset
                </button>
              ) : null}
            </div>
          </form>
        </div>

        {loading && !data ? (
          <div className="skel-list" role="status" aria-live="polite" aria-label="Loading staff">
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '36%' }} />
              <span className="t-skel-bar" style={{ width: '62%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '30%' }} />
              <span className="t-skel-bar" style={{ width: '54%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '42%' }} />
              <span className="t-skel-bar" style={{ width: '58%', height: '0.75rem' }} />
            </div>
          </div>
        ) : error && items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">Could not load staff records.</p>
            <p className="empty-state-desc">
              Review the error above and try loading the staff directory again.
            </p>
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => void loadStaff()}
              disabled={loading}
            >
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state-icon" aria-hidden="true">
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="8" cy="6.75" r="3" />
                <path d="M2.5 16.5a5.5 5.5 0 0 1 11 0" />
                <path d="M13.5 6.25a2.5 2.5 0 0 1 0 4.5M15.5 16.5a4.5 4.5 0 0 0-2-3.75" />
              </svg>
            </span>
            <p className="empty-state-title">
              {hasFilters ? 'No staff records match your filters.' : 'No staff records yet.'}
            </p>
            <p className="empty-state-desc">
              {hasFilters
                ? 'Try clearing your search term, branch filter, or status filter.'
                : canWriteAnyStaff
                  ? 'Add your first clinic staff member to start building your roster.'
                  : 'Staff records assigned to your branches will appear here.'}
            </p>
            {hasFilters ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={handleResetFilters}
              >
                Clear filters
              </button>
            ) : canWriteAnyStaff ? (
              <button
                type="button"
                className="btn btn--primary btn--sm t-press t-focus-ring"
                onClick={openCreateDialog}
              >
                Add first staff member
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="staff-table-caption"
              className="table-wrapper t-focus-ring"
            >
              <table className="data-table staff-table">
                <caption id="staff-table-caption" className="visually-hidden">
                  Clinic staff directory
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Staff member</th>
                    <th scope="col">Job title</th>
                    <th scope="col">Home branch</th>
                    <th scope="col">Status</th>
                    <th scope="col">Login</th>
                    <th scope="col" className="col-actions">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((record) => {
                    const loginBadge = formatLoginStatusBadge(record.loginStatus.state);
                    const canEditRow =
                      record.isActive &&
                      hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_WRITE, record.branchId);
                    return (
                      <tr key={record.id}>
                        <th scope="row">
                          <div className="staff-identity">
                            <StaffAvatar
                              staffId={record.id}
                              photoVersion={record.photoVersion}
                              firstName={record.firstName}
                              lastName={record.lastName}
                              size="sm"
                              tone={
                                !record.isActive
                                  ? 'inactive'
                                  : record.loginStatus.state === 'active'
                                    ? 'brand'
                                    : 'default'
                              }
                              decorative
                            />
                            <div className="staff-name-cell">
                              <a
                                href={`/staff/${record.id}`}
                                className="staff-name-link t-focus-ring"
                                onClick={(event) => {
                                  event.preventDefault();
                                  onNavigate(`/staff/${record.id}`);
                                }}
                              >
                                {record.firstName} {record.lastName}
                              </a>
                              <span className="staff-meta-line">
                                <span className="code-pill tabular-nums">{record.employeeCode}</span>
                                {record.email ? <span>{record.email}</span> : null}
                              </span>
                            </div>
                          </div>
                        </th>
                        <td>
                          <div className="staff-job-cell">
                            <div>{record.jobTitle}</div>
                            {record.department || record.employmentType ? (
                              <div className="field-hint">
                                {[
                                  record.department,
                                  record.employmentType
                                    ? EMPLOYMENT_TYPE_LABELS[record.employmentType]
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            ) : null}
                          </div>
                        </td>
                        <td>{record.branchName}</td>
                        <td>
                          <span
                            className="status-badge"
                            data-state={record.isActive ? 'ok' : 'neutral'}
                          >
                            {record.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td>
                          <span className="status-badge" data-state={loginBadge.badgeState}>
                            {loginBadge.label}
                          </span>
                        </td>
                        <td className="col-actions">
                          <RowActionsMenu
                            ariaLabel={`Actions for ${record.firstName} ${record.lastName}`}
                            items={
                              [
                                {
                                  id: 'view',
                                  label: 'View',
                                  icon: 'eye',
                                  onSelect: () => onNavigate(`/staff/${record.id}`),
                                },
                                ...(canEditRow
                                  ? [
                                      {
                                        id: 'edit',
                                        label: loadingEditId === record.id ? 'Loading…' : 'Edit',
                                        icon: 'edit',
                                        disabled: loadingEditId !== null,
                                        onSelect: () => void openEditDialog(record),
                                      } satisfies RowActionItem,
                                    ]
                                  : []),
                              ] satisfies RowActionItem[]
                            }
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pagination ? (
              <div className="directory-footer" aria-label="Staff pagination">
                <span className="field-hint tabular-nums">
                  {`Page ${pagination.page} of ${Math.max(pagination.totalPages, 1)} · ${pagination.total} ${pagination.total === 1 ? 'staff member' : 'staff members'}`}
                </span>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm t-press t-focus-ring"
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                    disabled={loading || pagination.page <= 1}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm t-press t-focus-ring"
                    onClick={() => setPage((current) => current + 1)}
                    disabled={loading || pagination.page >= pagination.totalPages}
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </section>

      {canWriteAnyStaff ? (
        <StaffFormDialog
          open={dialogOpen}
          me={me}
          staff={editingStaff}
          writableBranches={writableBranches}
          onSaved={(saved, saveMeta) => void handleSaved(saved, saveMeta)}
          onCancel={() => {
            setDialogOpen(false);
            setEditingStaff(null);
          }}
        />
      ) : null}
    </div>
  );
}
