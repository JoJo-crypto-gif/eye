import {
  PLATFORM_PERMISSIONS,
  type AuditLogEntry,
  type AuditLogListResponse,
  type AuditOutcome,
  type AuthMeResponse,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchAuditLogs } from '../../api/audit.js';
import { fetchBranches } from '../../api/branches.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { RowActionsMenu } from '../../components/RowActionsMenu.js';
import { SelectDropdown } from '../../components/SelectDropdown.js';
import {
  formatAssignmentBranch,
  hasAnyPermission,
  hasPermissionForBranch,
  isGlobalAdminUser,
} from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import {
  AuditDetailDialog,
  formatAuditBranchScope,
  formatAuditOutcomeBadge,
  formatAuditTimestamp,
} from './AuditDetailDialog.js';

const PAGE_SIZE = 25;
const GLOBAL_ONLY_OPTION = '__GLOBAL__';

type OutcomeFilter = 'all' | AuditOutcome;

export type AuditBranchOption = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
};

export type AuditLogPageProps = {
  me: AuthMeResponse;
  onNavigate: (path: string) => void;
  /** Optional initial audit log page (used by render tests). */
  initialData?: AuditLogListResponse;
  /** Optional initial branch options (used by render tests). */
  initialBranches?: readonly AuditBranchOption[];
  /** Optional initial load error (used by render tests). */
  initialError?: string | null;
  /** Optional initially selected detail entry (used by render tests). */
  initialSelectedEntry?: AuditLogEntry | null;
  /** Optional initial date inputs (used by render tests). */
  initialFromInput?: string;
  initialToInput?: string;
};

function buildFallbackBranchesFromMe(me: AuthMeResponse): AuditBranchOption[] {
  const byId = new Map<string, AuditBranchOption>();
  for (const assignment of me.assignments) {
    if (
      assignment.branchId &&
      assignment.permissions.includes(PLATFORM_PERMISSIONS.AUDIT_LOGS_READ) &&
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

function getTransferSummaryLine(entry: AuditLogEntry): string | null {
  const meta = entry.metadata;
  if (typeof meta.staffName === 'string' && meta.staffName.trim().length > 0) {
    return meta.staffName.trim();
  }
  const after = meta.after;
  if (typeof after === 'object' && after !== null && !Array.isArray(after)) {
    const rec = after as Record<string, unknown>;
    const first = typeof rec.firstName === 'string' ? rec.firstName.trim() : '';
    const last = typeof rec.lastName === 'string' ? rec.lastName.trim() : '';
    const combined = `${first} ${last}`.trim();
    if (combined.length > 0) return combined;
  }
  return null;
}

export const TARGET_TYPE_OPTIONS = [
  { value: '', label: 'All targets' },
  { value: 'staff', label: 'Staff' },
  { value: 'user', label: 'User' },
  { value: 'role', label: 'Role' },
  { value: 'branch', label: 'Branch' },
] as const;

export function AuditLogPage({
  me,
  onNavigate,
  initialData,
  initialBranches,
  initialError = null,
  initialSelectedEntry = null,
  initialFromInput = '',
  initialToInput = '',
}: AuditLogPageProps) {
  const callerIsAdmin = isGlobalAdminUser(me);
  const canReadAuditLogs =
    callerIsAdmin || hasAnyPermission(me, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ);
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);

  const [data, setData] = useState<AuditLogListResponse | null>(initialData ?? null);
  const [branches, setBranches] = useState<AuditBranchOption[]>(() =>
    initialBranches ? [...initialBranches] : buildFallbackBranchesFromMe(me),
  );
  const [loading, setLoading] = useState(
    initialData === undefined && initialError === null && canReadAuditLogs,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [validationError, setValidationError] = useState<string | null>(null);

  const [page, setPage] = useState(initialData?.pagination.page ?? 1);
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [scopeFilter, setScopeFilter] = useState('');
  const [targetTypeFilter, setTargetTypeFilter] = useState('');
  const [actionInput, setActionInput] = useState('');
  const [appliedAction, setAppliedAction] = useState('');
  const [fromInput, setFromInput] = useState(initialFromInput);
  const [toInput, setToInput] = useState(initialToInput);
  const [appliedFrom, setAppliedFrom] = useState('');
  const [appliedTo, setAppliedTo] = useState('');

  const [selectedEntry, setSelectedEntry] = useState<AuditLogEntry | null>(initialSelectedEntry);

  const readableBranches = useMemo(
    () =>
      branches.filter(
        (branch) =>
          callerIsAdmin ||
          hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUDIT_LOGS_READ, branch.id),
      ),
    [branches, callerIsAdmin, me],
  );

  useEffect(() => {
    if (!canReadAuditLogs || !canReadBranches || initialBranches !== undefined) return;
    const controller = new AbortController();
    fetchBranches({ page: 1, pageSize: 100 }, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setBranches(
          res.items.map((branch) => ({
            id: branch.id,
            code: branch.code,
            name: branch.name,
            isActive: branch.isActive,
          })),
        );
      })
      .catch(() => {
        // Fallback branch options from assignments remain available if branch directory fails.
      });
    return () => controller.abort();
  }, [canReadAuditLogs, canReadBranches, initialBranches]);

  const loadAuditLogs = useCallback(
    async (signal?: AbortSignal) => {
      if (!canReadAuditLogs) return;
      setLoading(true);
      setError(null);
      try {
        const isGlobalOnly = callerIsAdmin && scopeFilter === GLOBAL_ONLY_OPTION;
        const branchId =
          !isGlobalOnly && scopeFilter.length > 0 ? scopeFilter : undefined;

        const response = await fetchAuditLogs(
          {
            page,
            pageSize: PAGE_SIZE,
            branchId,
            globalOnly: isGlobalOnly ? true : undefined,
            action: appliedAction || undefined,
            outcome: outcomeFilter === 'all' ? undefined : outcomeFilter,
            targetType: targetTypeFilter || undefined,
            from: appliedFrom || undefined,
            to: appliedTo || undefined,
          },
          { signal },
        );
        if (signal?.aborted) return;
        setData(response);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(formatAuthError(err, 'Could not load audit log entries.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [
      canReadAuditLogs,
      callerIsAdmin,
      page,
      scopeFilter,
      appliedAction,
      outcomeFilter,
      targetTypeFilter,
      appliedFrom,
      appliedTo,
    ],
  );

  useEffect(() => {
    if (!canReadAuditLogs) return;
    const controller = new AbortController();
    void loadAuditLogs(controller.signal);
    return () => controller.abort();
  }, [canReadAuditLogs, loadAuditLogs]);

  function handleFilterSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (fromInput && toInput && fromInput > toInput) {
      setValidationError('End date must be on or after the start date.');
      return;
    }
    setValidationError(null);
    setPage(1);
    setAppliedAction(actionInput.trim());
    setAppliedFrom(fromInput);
    setAppliedTo(toInput);
  }

  function handleResetFilters() {
    setValidationError(null);
    setActionInput('');
    setAppliedAction('');
    setScopeFilter('');
    setTargetTypeFilter('');
    setOutcomeFilter('all');
    setFromInput('');
    setToInput('');
    setAppliedFrom('');
    setAppliedTo('');
    setPage(1);
  }

  if (!canReadAuditLogs) {
    return (
      <div className="dashboard-stack">
        <PageHeader
          title="Audit Log"
          description="Read-only security and HR activity trail."
        />
        <section className="security-card" aria-labelledby="audit-denied-heading">
          <h2 id="audit-denied-heading">Audit log access required</h2>
          <p style={{ marginBlockStart: '0.5rem' }}>
            Your current roles do not include permission to view audit logs. Contact an
            Administrator if you need audit access for your branch.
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
  const hasFilters =
    appliedAction.length > 0 ||
    outcomeFilter !== 'all' ||
    scopeFilter.length > 0 ||
    targetTypeFilter.length > 0 ||
    appliedFrom.length > 0 ||
    appliedTo.length > 0;
  const hasPendingInput =
    actionInput.trim().length > 0 || fromInput.length > 0 || toInput.length > 0;
  const showReset = hasFilters || hasPendingInput || validationError !== null;

  const scopeOptions = [
    {
      value: '',
      label: callerIsAdmin ? 'All branches & global' : 'All authorized branches',
    },
    ...(callerIsAdmin ? [{ value: GLOBAL_ONLY_OPTION, label: 'Global events only' }] : []),
    ...readableBranches.map((branch) => ({
      value: branch.id,
      label: `${branch.name}${branch.isActive ? '' : ' (Inactive)'}`,
    })),
  ];

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Audit Log"
        description={
          callerIsAdmin
            ? 'Append-only record of authentication, role, branch, and HR events across all branches and global actions.'
            : 'Append-only record of HR and branch access events scoped to your authorized branches.'
        }
      />

      {validationError ? (
        <AlertBanner kind="error" onDismiss={() => setValidationError(null)}>
          {validationError}
        </AlertBanner>
      ) : null}

      {error ? (
        <AlertBanner kind="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      ) : null}

      <div className="status-tab-row" role="group" aria-label="Filter audit log by outcome">
        {(
          [
            { id: 'all', label: 'All outcomes' },
            { id: 'success', label: 'Success' },
            { id: 'failure', label: 'Failure' },
            { id: 'denied', label: 'Denied' },
          ] as const
        ).map((tab) => {
          const active = outcomeFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className={`status-tab t-press t-focus-ring${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => {
                setOutcomeFilter(tab.id);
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

      <section className="directory-panel" aria-labelledby="audit-table-caption">
        <form
          className="directory-search-bar directory-search-bar--full audit-filter-bar"
          onSubmit={handleFilterSubmit}
          role="search"
          aria-label="Filter audit log"
        >
          <div className="directory-search-field">
            <label htmlFor="audit-action-search" className="visually-hidden">
              Search action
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
              id="audit-action-search"
              name="action"
              type="search"
              className="input-control input-control--sm input-control--with-icon t-focus-ring"
              value={actionInput}
              onChange={(event) => setActionInput(event.target.value)}
              placeholder="Search action (e.g. hr.staff)…"
              maxLength={100}
            />
          </div>

          {scopeOptions.length > 1 ? (
            <div className="directory-search-select audit-scope-select">
              <label
                id="audit-scope-filter-label"
                htmlFor="audit-scope-filter"
                className="visually-hidden"
              >
                Branch scope
              </label>
              <SelectDropdown
                id="audit-scope-filter"
                name="branchScope"
                size="sm"
                ariaLabelledBy="audit-scope-filter-label"
                value={scopeFilter}
                onChange={(next) => {
                  setScopeFilter(next);
                  setPage(1);
                }}
                options={scopeOptions}
              />
            </div>
          ) : null}

          <div className="directory-search-select">
            <label
              id="audit-target-filter-label"
              htmlFor="audit-target-filter"
              className="visually-hidden"
            >
              Target type
            </label>
            <SelectDropdown
              id="audit-target-filter"
              name="targetType"
              size="sm"
              ariaLabelledBy="audit-target-filter-label"
              value={targetTypeFilter}
              onChange={(next) => {
                setTargetTypeFilter(next);
                setPage(1);
              }}
              options={TARGET_TYPE_OPTIONS}
            />
          </div>

          <div className="audit-filter-dates">
            <label htmlFor="audit-from-date" className="audit-date-label">
              <span>From</span>
              <input
                id="audit-from-date"
                name="from"
                type="date"
                className="input-control input-control--sm t-focus-ring"
                value={fromInput}
                onChange={(event) => setFromInput(event.target.value)}
              />
            </label>
            <label htmlFor="audit-to-date" className="audit-date-label">
              <span>To</span>
              <input
                id="audit-to-date"
                name="to"
                type="date"
                className="input-control input-control--sm t-focus-ring"
                value={toInput}
                onChange={(event) => setToInput(event.target.value)}
              />
            </label>
          </div>

          <div className="directory-search-actions">
            <button type="submit" className="btn btn--secondary btn--sm t-press t-focus-ring">
              Apply
            </button>
            {showReset ? (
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

        {loading && !data ? (
          <div className="skel-list" role="status" aria-live="polite" aria-label="Loading audit log">
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '38%' }} />
              <span className="t-skel-bar" style={{ width: '64%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '32%' }} />
              <span className="t-skel-bar" style={{ width: '56%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '44%' }} />
              <span className="t-skel-bar" style={{ width: '60%', height: '0.75rem' }} />
            </div>
          </div>
        ) : error && items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">Could not load audit log entries.</p>
            <p className="empty-state-desc">
              Review the error above and try loading the audit log again.
            </p>
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => void loadAuditLogs()}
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
                <path d="M5 3.5h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z" />
                <path d="M7 7.5h6M7 10.5h6M7 13.5h4" />
              </svg>
            </span>
            <p className="empty-state-title">
              {hasFilters ? 'No audit entries match your filters.' : 'No audit entries recorded yet.'}
            </p>
            <p className="empty-state-desc">
              {hasFilters
                ? 'Try adjusting the date range, branch scope, outcome, or action filter.'
                : 'Security, staff, branch, and role changes will appear here automatically.'}
            </p>
            {hasFilters ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={handleResetFilters}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="audit-table-caption"
              className="table-wrapper t-focus-ring"
            >
              <table className="data-table audit-table">
                <caption id="audit-table-caption" className="visually-hidden">
                  Clinic audit log
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Action</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Branch</th>
                    <th scope="col">Outcome</th>
                    <th scope="col" className="col-actions">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((entry) => {
                    const badge = formatAuditOutcomeBadge(entry.outcome);
                    const isTransfer = Boolean(
                      entry.transferFromBranch && entry.transferToBranch,
                    );
                    const transferSubject = isTransfer ? getTransferSummaryLine(entry) : null;
                    return (
                      <tr key={entry.id}>
                        <th scope="row" className="tabular-nums">
                          {formatAuditTimestamp(entry.createdAt)}
                        </th>
                        <td>
                          <div className="audit-action-cell">
                            <span className="code-pill">{entry.action}</span>
                            {transferSubject ? (
                              <span className="field-hint">{transferSubject}</span>
                            ) : entry.targetType ? (
                              <span className="field-hint">{entry.targetType}</span>
                            ) : null}
                          </div>
                        </td>
                        <td>{entry.actorEmail ?? 'System'}</td>
                        <td>
                          <div className="audit-branch-cell">
                            <span>{formatAuditBranchScope(entry)}</span>
                            {isTransfer ? (
                              <span className="status-badge" data-state="info">
                                Transfer
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <span className="status-badge" data-state={badge.badgeState}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="col-actions">
                          <RowActionsMenu
                            ariaLabel={`Actions for ${entry.action} entry`}
                            items={[
                              {
                                id: 'details',
                                label: 'Details',
                                icon: 'file',
                                onSelect: () => setSelectedEntry(entry),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pagination ? (
              <div className="directory-footer" aria-label="Audit log pagination">
                <span className="field-hint tabular-nums">
                  {`Page ${pagination.page} of ${Math.max(pagination.totalPages, 1)} · ${pagination.total} ${pagination.total === 1 ? 'entry' : 'entries'}`}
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

      <AuditDetailDialog entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
    </div>
  );
}
