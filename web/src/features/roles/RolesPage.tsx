import {
  ADMIN_ROLE_SLUG,
  PERMISSION_CATALOG,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type PermissionCatalogItem,
  type RoleListResponse,
  type RoleSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useState } from 'react';
import { deleteRole, fetchPermissionCatalog, fetchRoles } from '../../api/roles.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { PageHeader } from '../../components/PageHeader.js';
import { RowActionsMenu, type RowActionItem } from '../../components/RowActionsMenu.js';
import { useToast } from '../../components/ToastProvider.js';
import { hasAnyPermission, isGlobalAdminUser } from '../auth/access.js';
import { ConfirmDialog } from '../auth/components/ConfirmDialog.js';
import { formatAuthError } from '../auth/errors.js';
import { RoleFormDialog } from './RoleFormDialog.js';

export type RolesPageProps = {
  me: AuthMeResponse;
  onNavigate: (path: string) => void;
  /** Optional initial role list (used by render tests). */
  initialData?: RoleListResponse;
  /** Optional initial permission catalogue (used by render tests). */
  initialCatalog?: readonly PermissionCatalogItem[];
  /** Optional initial load error (used by render tests). */
  initialError?: string | null;
};

const PAGE_SIZE = 20;

export function RolesPage({
  me,
  onNavigate,
  initialData,
  initialCatalog,
  initialError = null,
}: RolesPageProps) {
  const canReadRoles = hasAnyPermission(me, PLATFORM_PERMISSIONS.AUTH_ROLES_READ);
  const canManageRoles = isGlobalAdminUser(me);

  const toast = useToast();
  const [data, setData] = useState<RoleListResponse | null>(initialData ?? null);
  const [catalog, setCatalog] = useState<readonly PermissionCatalogItem[]>(
    () => initialCatalog ?? PERMISSION_CATALOG,
  );
  const [loading, setLoading] = useState(
    initialData === undefined && initialError === null && canReadRoles,
  );
  const [error, setError] = useState<string | null>(initialError);

  const [page, setPage] = useState(initialData?.pagination.page ?? 1);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleSummary | null>(null);

  const [deletingRole, setDeletingRole] = useState<RoleSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const loadRoles = useCallback(
    async (signal?: AbortSignal) => {
      if (!canReadRoles) return;
      setLoading(true);
      setError(null);
      try {
        const response = await fetchRoles(
          {
            page,
            pageSize: PAGE_SIZE,
            search: appliedSearch || undefined,
          },
          { signal },
        );
        if (signal?.aborted) return;
        setData(response);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(formatAuthError(err, 'Could not load roles.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [canReadRoles, page, appliedSearch],
  );

  useEffect(() => {
    if (!canReadRoles) return;
    const controller = new AbortController();
    void loadRoles(controller.signal);
    return () => controller.abort();
  }, [canReadRoles, loadRoles]);

  useEffect(() => {
    if (!canReadRoles || initialCatalog !== undefined) return;
    const controller = new AbortController();
    fetchPermissionCatalog({ signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setCatalog(res.permissions);
        }
      })
      .catch(() => {
        // Fallback to compiled code-defined catalogue when offline/transient error.
      });
    return () => controller.abort();
  }, [canReadRoles, initialCatalog]);

  function handleSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setPage(1);
  }

  function openCreateDialog() {
    setEditingRole(null);
    setDialogOpen(true);
  }

  function openEditDialog(role: RoleSummary) {
    setEditingRole(role);
    setDialogOpen(true);
  }

  async function handleSaved(saved: RoleSummary, terminatedSessions: number) {
    const wasEdit = editingRole !== null;
    setDialogOpen(false);
    setEditingRole(null);
    const sessionNotice =
      terminatedSessions > 0
        ? ` Ended ${terminatedSessions} active session${terminatedSessions === 1 ? '' : 's'} that had not verified MFA.`
        : '';
    toast.success(
      wasEdit
        ? `Updated role "${saved.name}".${sessionNotice}`
        : `Created role "${saved.name}" (${saved.slug}).`,
      terminatedSessions > 0 ? 6500 : undefined,
    );
    await loadRoles();
  }

  async function handleConfirmDelete() {
    if (!deletingRole) return;
    setDeleteBusy(true);
    setError(null);
    try {
      await deleteRole(deletingRole.id);
      const removedName = deletingRole.name;
      setDeletingRole(null);
      toast.success(`Deleted role "${removedName}".`);
      await loadRoles();
    } catch (err: unknown) {
      setDeletingRole(null);
      setError(formatAuthError(err, 'Could not delete role.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  if (!canReadRoles) {
    return (
      <div className="dashboard-stack">
        <PageHeader
          title="Roles & Permissions"
          description="Role definitions, code-defined permissions, and MFA requirements."
        />
        <section className="security-card" aria-labelledby="roles-denied-heading">
          <h2 id="roles-denied-heading">Role read access required</h2>
          <p style={{ marginBlockStart: '0.5rem' }}>
            Your current roles do not include permission to view clinic role definitions.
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
  const hasFilters = appliedSearch.length > 0;

  return (
    <div className="dashboard-stack">
      <PageHeader
        title="Roles & Permissions"
        description={
          canManageRoles
            ? 'Define clinic roles from the code-defined permission catalogue and manage per-role MFA requirements.'
            : 'Read-only directory of clinic roles and their permissions. Creating or editing roles is restricted to global Administrators.'
        }
        actions={
          canManageRoles ? (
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
              <span>Add role</span>
            </button>
          ) : null
        }
      />

      {error ? (
        <AlertBanner kind="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      ) : null}

      <section className="directory-panel" aria-labelledby="roles-table-caption">
        <form
          className="directory-search-bar directory-search-bar--full"
          onSubmit={handleSearchSubmit}
          role="search"
          aria-label="Filter roles"
        >
          <div className="directory-search-field">
            <label htmlFor="role-search" className="visually-hidden">
              Search roles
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
              id="role-search"
              name="search"
              type="search"
              className="input-control input-control--sm input-control--with-icon t-focus-ring"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search role name or slug…"
              maxLength={120}
            />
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
          <div className="skel-list" role="status" aria-live="polite" aria-label="Loading roles">
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '32%' }} />
              <span className="t-skel-bar" style={{ width: '62%', height: '0.75rem' }} />
            </div>
            <div className="t-skel-skeleton is-pulsing skel-card-row">
              <span className="t-skel-bar" style={{ width: '26%' }} />
              <span className="t-skel-bar" style={{ width: '50%', height: '0.75rem' }} />
            </div>
          </div>
        ) : error && items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">Could not load roles.</p>
            <p className="empty-state-desc">
              Review the error above and try loading the roles list again.
            </p>
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={() => void loadRoles()}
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
                <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
              </svg>
            </span>
            <p className="empty-state-title">
              {hasFilters ? 'No roles match your search.' : 'No roles found.'}
            </p>
            <p className="empty-state-desc">
              {hasFilters
                ? 'Try clearing your search term.'
                : 'Add a role to group permissions for clinic staff.'}
            </p>
            {hasFilters ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={handleResetFilters}
              >
                Clear search
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="roles-table-caption"
              className="table-wrapper t-focus-ring"
            >
              <table className="data-table roles-table">
                <caption id="roles-table-caption" className="visually-hidden">
                  Clinic roles and permissions directory
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Role</th>
                    <th scope="col">Permissions</th>
                    <th scope="col">MFA</th>
                    <th scope="col">Assigned</th>
                    {canManageRoles ? (
                      <th scope="col" className="col-actions">
                        Actions
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {items.map((role) => {
                    const isAdmin = role.slug === ADMIN_ROLE_SLUG || role.isSystem;
                    const canDelete = !isAdmin && role.assignedUserCount === 0;
                    return (
                      <tr key={role.id}>
                        <th scope="row">
                          <div className="role-name-cell">
                            <div className="role-name-head">
                              <span>{role.name}</span>
                              <span className="code-pill">{role.slug}</span>
                              {role.isSystem ? (
                                <span className="role-chip role-chip--brand">System</span>
                              ) : null}
                            </div>
                            {role.description ? (
                              <span className="role-desc-sub">{role.description}</span>
                            ) : null}
                          </div>
                        </th>
                        <td className="tabular-nums">
                          {role.permissions.length === 0
                            ? 'None'
                            : `${role.permissions.length} permission${role.permissions.length === 1 ? '' : 's'}`}
                        </td>
                        <td>
                          <span
                            className="status-badge"
                            data-state={role.requireMfa ? 'info' : 'neutral'}
                          >
                            {role.requireMfa ? 'Required' : 'Optional'}
                          </span>
                        </td>
                        <td className="tabular-nums">
                          {role.assignedUserCount === 0
                            ? 'Unassigned'
                            : `${role.assignedUserCount} user${role.assignedUserCount === 1 ? '' : 's'}`}
                        </td>
                        {canManageRoles ? (
                          <td className="col-actions">
                            <RowActionsMenu
                              ariaLabel={`Actions for ${role.name}`}
                              items={
                                [
                                  {
                                    id: 'edit',
                                    label: isAdmin ? 'MFA policy' : 'Edit',
                                    icon: isAdmin ? 'shield' : 'edit',
                                    onSelect: () => openEditDialog(role),
                                  },
                                  ...(!isAdmin
                                    ? [
                                        {
                                          id: 'delete',
                                          label: 'Delete',
                                          icon: 'trash',
                                          danger: true,
                                          disabled: !canDelete,
                                          disabledReason:
                                            'Remove all user assignments before deleting this role',
                                          separatorBefore: true,
                                          onSelect: () => setDeletingRole(role),
                                        } satisfies RowActionItem,
                                      ]
                                    : []),
                                ] satisfies RowActionItem[]
                              }
                            />
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pagination ? (
              <div className="directory-footer" aria-label="Roles pagination">
                <span className="field-hint tabular-nums">
                  {`Page ${pagination.page} of ${Math.max(pagination.totalPages, 1)} · ${pagination.total} ${pagination.total === 1 ? 'role' : 'roles'}`}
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

      {canManageRoles ? (
        <>
          <RoleFormDialog
            open={dialogOpen}
            me={me}
            role={editingRole}
            permissionCatalog={catalog}
            onSaved={(saved, terminated) => void handleSaved(saved, terminated)}
            onCancel={() => {
              setDialogOpen(false);
              setEditingRole(null);
            }}
          />

          <ConfirmDialog
            open={deletingRole !== null}
            title={deletingRole ? `Delete role "${deletingRole.name}"?` : 'Delete role?'}
            description="This permanently removes the role definition. Only unassigned custom roles can be deleted, and this change is audited."
            confirmLabel="Delete role"
            danger
            busy={deleteBusy}
            onConfirm={() => void handleConfirmDelete()}
            onCancel={() => setDeletingRole(null)}
          />
        </>
      ) : null}
    </div>
  );
}
