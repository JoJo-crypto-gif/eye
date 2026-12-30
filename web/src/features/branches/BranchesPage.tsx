import {
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type BranchListResponse,
  type BranchSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useState } from 'react';
import { fetchBranches } from '../../api/branches.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { hasAnyPermission, isGlobalAdminUser } from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import { BranchFormDialog } from './BranchFormDialog.js';

type StatusFilter = 'all' | 'active' | 'inactive';

export type BranchesPageProps = {
  me: AuthMeResponse;
  onNavigate: (path: string) => void;
  /** Optional initial branch list (used by render tests). */
  initialData?: BranchListResponse;
  /** Optional initial load error (used by render tests). */
  initialError?: string | null;
};

const PAGE_SIZE = 20;

export function BranchesPage({
  me,
  onNavigate,
  initialData,
  initialError = null,
}: BranchesPageProps) {
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);
  const canManageBranches =
    isGlobalAdminUser(me) && hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_MANAGE);

  const [data, setData] = useState<BranchListResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(
    initialData === undefined && initialError === null && canReadBranches,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [banner, setBanner] = useState<string | null>(null);

  const [page, setPage] = useState(initialData?.pagination.page ?? 1);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<BranchSummary | null>(null);

  const loadBranches = useCallback(
    async (signal?: AbortSignal) => {
      if (!canReadBranches) return;
      setLoading(true);
      setError(null);
      try {
        const response = await fetchBranches(
          {
            page,
            pageSize: PAGE_SIZE,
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
        setError(formatAuthError(err, 'Could not load clinic branches.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [canReadBranches, page, statusFilter, appliedSearch],
  );

  useEffect(() => {
    if (!canReadBranches) return;
    const controller = new AbortController();
    void loadBranches(controller.signal);
    return () => controller.abort();
  }, [canReadBranches, loadBranches]);

  function handleSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setStatusFilter('all');
    setPage(1);
  }

  function openCreateDialog() {
    setBanner(null);
    setEditingBranch(null);
    setDialogOpen(true);
  }

  function openEditDialog(branch: BranchSummary) {
    setBanner(null);
    setEditingBranch(branch);
    setDialogOpen(true);
  }

  async function handleSaved(saved: BranchSummary) {
    const wasEdit = editingBranch !== null;
    setDialogOpen(false);
    setEditingBranch(null);
    setBanner(
      wasEdit
        ? `Updated branch "${saved.name}" (${saved.code}).`
        : `Created branch "${saved.name}" (${saved.code}).`,
    );
    await loadBranches();
  }

  if (!canReadBranches) {
    return (
      <div className="dashboard-stack">
        <PageHeader title="Branches" description="Clinic branch directory and branch status." />
        <section className="security-card" aria-labelledby="branches-denied-heading">
          <h2 id="branches-denied-heading">Branches access required</h2>
          <p style={{ marginBlockStart: '0.5rem' }}>
            Your current roles do not include permission to view clinic branches. Contact a clinic
            Administrator if you need branch access.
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
  const hasFilters = appliedSearch.length > 0 || statusFilter !== 'all';

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Branches"
        description={
          canManageBranches
            ? 'Clinic-wide branch directory. Global Administrators can add branches or update status.'
            : 'Branches within your assigned access scope. Editing is restricted to global Administrators.'
        }
        actions={
          canManageBranches ? (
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
              <span>Add branch</span>
            </button>
          ) : null
        }
      />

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

      {/* Sharp Rectangular Status Filter Tabs (ROH Staff Directory pattern) */}
      <div className="status-tab-row" role="group" aria-label="Filter branches by status">
        {(
          [
            { id: 'all', label: 'All branches' },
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

      {/* Unified Crisp Table Panel */}
      <section className="directory-panel" aria-labelledby="branches-table-caption">
        <form
          className="directory-search-bar"
          onSubmit={handleSearchSubmit}
          role="search"
          aria-label="Filter branches"
        >
          <div className="directory-search-field">
            <label htmlFor="branch-search" className="visually-hidden">
              Search branches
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
              id="branch-search"
              name="search"
              type="search"
              className="input-control input-control--sm input-control--with-icon t-focus-ring"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search name, code, address, or phone…"
              maxLength={120}
            />
          </div>

          <div className="directory-search-select">
            <label htmlFor="branch-status-filter" className="visually-hidden">
              Status
            </label>
            <select
              id="branch-status-filter"
              name="status"
              className="input-control input-control--sm t-focus-ring"
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value as StatusFilter);
                setPage(1);
              }}
            >
              <option value="all">All statuses</option>
              <option value="active">Active only</option>
              <option value="inactive">Inactive only</option>
            </select>
          </div>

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

        {loading && !data ? (
          <div className="skel-list" role="status" aria-live="polite" aria-label="Loading branches">
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '34%' }} />
              <span className="t-skel-bar" style={{ width: '64%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '28%' }} />
              <span className="t-skel-bar" style={{ width: '52%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '40%' }} />
              <span className="t-skel-bar" style={{ width: '58%', height: '0.75rem' }} />
            </div>
          </div>
        ) : error && items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">Could not load clinic branches.</p>
            <p className="empty-state-desc">
              Review the error above and try loading the branches list again.
            </p>
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => void loadBranches()}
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
                <path d="M3.5 17.5V4.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v13" />
                <path d="M12.5 8.5h3a1 1 0 0 1 1 1v8" />
                <path d="M2 17.5h16" />
              </svg>
            </span>
            <p className="empty-state-title">
              {hasFilters ? 'No branches match your filters.' : 'No clinic branches found.'}
            </p>
            <p className="empty-state-desc">
              {hasFilters
                ? 'Try clearing your search term or switching the status filter.'
                : 'Add your first clinic branch to assign staff and roles.'}
            </p>
            {hasFilters ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={handleResetFilters}
              >
                Clear filters
              </button>
            ) : canManageBranches ? (
              <button
                type="button"
                className="btn btn--primary btn--sm t-press t-focus-ring"
                onClick={openCreateDialog}
              >
                Add first branch
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="branches-table-caption"
              className="table-wrapper t-focus-ring"
            >
              <table className="data-table branches-table">
                <caption id="branches-table-caption" className="visually-hidden">
                  Clinic branches directory
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Branch</th>
                    <th scope="col">Code</th>
                    <th scope="col">Address</th>
                    <th scope="col">Phone</th>
                    <th scope="col">Status</th>
                    {canManageBranches ? (
                      <th scope="col" className="col-actions">
                        Actions
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {items.map((branch) => (
                    <tr key={branch.id}>
                      <th scope="row">{branch.name}</th>
                      <td>
                        <span className="code-pill">{branch.code}</span>
                      </td>
                      <td>{branch.address ?? <span className="muted-dash">—</span>}</td>
                      <td className="tabular-nums">
                        {branch.phone ?? <span className="muted-dash">—</span>}
                      </td>
                      <td>
                        <span
                          className="status-badge"
                          data-state={branch.isActive ? 'ok' : 'neutral'}
                        >
                          {branch.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      {canManageBranches ? (
                        <td className="col-actions">
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm t-press t-focus-ring"
                            onClick={() => openEditDialog(branch)}
                          >
                            Edit
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {pagination ? (
              <div className="directory-footer" aria-label="Branches pagination">
                <span className="field-hint tabular-nums">
                  Page {pagination.page} of {Math.max(pagination.totalPages, 1)} ·{' '}
                  {pagination.total} branch{pagination.total === 1 ? '' : 'es'}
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

      {canManageBranches ? (
        <BranchFormDialog
          open={dialogOpen}
          branch={editingBranch}
          onSaved={(saved) => void handleSaved(saved)}
          onCancel={() => {
            setDialogOpen(false);
            setEditingBranch(null);
          }}
        />
      ) : null}
    </div>
  );
}
