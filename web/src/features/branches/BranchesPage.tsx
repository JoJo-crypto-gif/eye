import {
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type BranchListResponse,
  type BranchSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useState } from 'react';
import { fetchBranches } from '../../api/branches.js';
import { hasAnyPermission, isGlobalAdminUser } from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import { BranchFormDialog } from './BranchFormDialog.js';

type StatusFilter = 'all' | 'active' | 'inactive';

export type BranchesPageProps = {
  me: AuthMeResponse;
  onNavigate: (path: string) => void;
  /** Optional initial branch list (used by render tests). */
  initialData?: BranchListResponse;
};

const PAGE_SIZE = 20;

export function BranchesPage({ me, onNavigate, initialData }: BranchesPageProps) {
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);
  const canManageBranches =
    isGlobalAdminUser(me) && hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_MANAGE);

  const [data, setData] = useState<BranchListResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(initialData === undefined && canReadBranches);
  const [error, setError] = useState<string | null>(null);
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
      <section className="security-card" aria-labelledby="branches-denied-heading">
        <h2 id="branches-denied-heading">Branches access required</h2>
        <p>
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
    );
  }

  const items = data?.items ?? [];
  const pagination = data?.pagination;
  const hasFilters = appliedSearch.length > 0 || statusFilter !== 'all';

  return (
    <div className="dashboard-stack">
      {banner ? (
        <div className="alert alert--success" role="status" aria-live="polite">
          {banner}
        </div>
      ) : null}

      {error ? (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      ) : null}

      <section className="security-card" aria-labelledby="branches-directory-heading">
        <div className="section-toolbar">
          <div>
            <h2 id="branches-directory-heading">Clinic branches</h2>
            <p className="field-hint" style={{ marginBlockStart: '0.25rem' }}>
              {canManageBranches
                ? 'Showing all clinic branches. Only global Administrators can create or edit branches.'
                : 'Showing branches within your assigned access scope. Branch editing is restricted to global Administrators.'}
            </p>
          </div>

          {canManageBranches ? (
            <button
              type="button"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              onClick={openCreateDialog}
            >
              Add branch
            </button>
          ) : null}
        </div>

        <form className="filter-bar" onSubmit={handleSearchSubmit} role="search" aria-label="Filter branches">
          <div className="filter-field filter-field--grow">
            <label htmlFor="branch-search">Search</label>
            <input
              id="branch-search"
              name="search"
              type="search"
              className="input-control input-control--sm t-focus-ring"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search code, name, address, or phone…"
              maxLength={120}
            />
          </div>

          <div className="filter-field">
            <label htmlFor="branch-status-filter">Status</label>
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

          <div className="filter-actions">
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
          <p className="field-hint" role="status" aria-live="polite">
            Loading branches…
          </p>
        ) : items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">
              {hasFilters ? 'No branches match your filters.' : 'No clinic branches found.'}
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
                    {canManageBranches ? <th scope="col">Actions</th> : null}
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
                      <td>{branch.phone ?? <span className="muted-dash">—</span>}</td>
                      <td>
                        <span
                          className="status-badge"
                          data-state={branch.isActive ? 'ok' : 'neutral'}
                        >
                          {branch.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      {canManageBranches ? (
                        <td>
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
              <div className="pagination-bar" aria-label="Branches pagination">
                <span className="field-hint">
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
