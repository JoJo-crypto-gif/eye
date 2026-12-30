import {
  ADMIN_ROLE_SLUG,
  type AuthMeResponse,
  type KnownPermission,
  type PermissionCatalogItem,
  type RoleSummary,
} from '@eye-clinic/shared';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createRole, updateRole } from '../../api/roles.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { FloatingField } from '../../components/FloatingField.js';
import { Spinner } from '../../components/Spinner.js';
import { ToggleSwitch } from '../../components/ToggleSwitch.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';
import { formatAuthError } from '../auth/errors.js';

export type RoleFormDialogProps = {
  open: boolean;
  me: AuthMeResponse;
  role: RoleSummary | null;
  permissionCatalog: readonly PermissionCatalogItem[];
  onSaved: (saved: RoleSummary, terminatedSessions: number) => void;
  onCancel: () => void;
  /** Optional initial require_mfa override (used by render tests). */
  initialRequireMfa?: boolean;
  /** Optional initial self-sign-out confirmation step state (used by render tests). */
  initialConfirmSelfSignOut?: boolean;
};

/**
 * Determines whether turning on `require_mfa` on `role` will immediately terminate
 * the currently signed-in Admin's own session (`mfa_verified_at IS NULL`).
 */
export function willTurningOnRequireMfaSignOutCurrentUser(
  me: AuthMeResponse,
  role: RoleSummary | null,
  nextRequireMfa: boolean,
): boolean {
  if (!role || role.requireMfa || !nextRequireMfa) {
    return false;
  }
  const holdsRole = me.assignments.some((assignment) => assignment.roleId === role.id);
  if (!holdsRole) {
    return false;
  }
  return me.mfa.sessionMfaVerified !== true;
}

const MODULE_LABELS: Record<PermissionCatalogItem['module'], string> = {
  platform: 'Branches & platform',
  hr: 'Human resources',
  auth: 'Users & roles',
  audit: 'Audit log',
};

const MODULE_ORDER: readonly PermissionCatalogItem['module'][] = [
  'platform',
  'hr',
  'auth',
  'audit',
];

/**
 * Native modal `<dialog>` for global Admin role creation and editing.
 * - Permissions are picked strictly from the code-defined catalogue (`GET /api/v1/permissions`).
 * - On the `admin` role, only `require_mfa` can be edited; name, slug, description, and
 *   permissions stay locked and disabled.
 */
export function RoleFormDialog({
  open,
  me,
  role,
  permissionCatalog,
  onSaved,
  onCancel,
  initialRequireMfa,
  initialConfirmSelfSignOut = false,
}: RoleFormDialogProps) {
  const isEdit = role !== null;
  const isAdminRole = role?.slug === ADMIN_ROLE_SLUG;

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const slugId = useId();
  const nameId = useId();
  const descriptionId = useId();
  const mfaLabelId = useId();
  const mfaHintId = useId();

  const [slug, setSlug] = useState(role?.slug ?? '');
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [requireMfa, setRequireMfa] = useState(initialRequireMfa ?? role?.requireMfa ?? false);
  const [confirmSelfSignOut, setConfirmSelfSignOut] = useState(initialConfirmSelfSignOut);
  const [selectedPermissions, setSelectedPermissions] = useState<Set<KnownPermission>>(
    () => new Set(role?.permissions ?? []),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const willSignOutSelf = willTurningOnRequireMfaSignOutCurrentUser(me, role, requireMfa);
  const hasEnrolledMfa = me.mfa.totpEnabled || me.mfa.passkeyCount > 0;

  useEffect(() => {
    if (!open) return;
    setSlug(role?.slug ?? '');
    setName(role?.name ?? '');
    setDescription(role?.description ?? '');
    setRequireMfa(initialRequireMfa ?? role?.requireMfa ?? false);
    setConfirmSelfSignOut(initialConfirmSelfSignOut);
    setSelectedPermissions(new Set(role?.permissions ?? []));
    setError(null);
    setBusy(false);
  }, [open, role, initialRequireMfa, initialConfirmSelfSignOut]);

  useEffect(() => {
    if (!willSignOutSelf && confirmSelfSignOut) {
      setConfirmSelfSignOut(false);
    }
  }, [willSignOutSelf, confirmSelfSignOut]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.classList.remove('is-closing');
        dialog.showModal();
        window.requestAnimationFrame(() => dialog.classList.add('is-open'));
      }
      return;
    }

    if (dialog.open) {
      dialog.classList.remove('is-open');
      if (isReducedMotionActive()) {
        dialog.classList.remove('is-closing');
        dialog.close();
        return;
      }
      dialog.classList.add('is-closing');
      const closeMs = readMotionTokenMs('--modal-close-dur', 150);
      const timer = window.setTimeout(() => {
        dialog.classList.remove('is-closing');
        if (dialog.open) dialog.close();
      }, closeMs);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (!busy) onCancel();
    };
    dialog.addEventListener('cancel', handleCancel);
    return () => dialog.removeEventListener('cancel', handleCancel);
  }, [busy, onCancel]);

  const groupedCatalog = useMemo(() => {
    const groups = new Map<PermissionCatalogItem['module'], PermissionCatalogItem[]>();
    for (const mod of MODULE_ORDER) {
      groups.set(mod, []);
    }
    for (const item of permissionCatalog) {
      groups.get(item.module)?.push(item);
    }
    return MODULE_ORDER.map((mod) => ({
      module: mod,
      label: MODULE_LABELS[mod],
      items: groups.get(mod) ?? [],
    })).filter((group) => group.items.length > 0);
  }, [permissionCatalog]);

  function togglePermission(key: KnownPermission) {
    if (isAdminRole) return;
    setSelectedPermissions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (willSignOutSelf && !confirmSelfSignOut) {
      setConfirmSelfSignOut(true);
      return;
    }

    if (isAdminRole && role) {
      setBusy(true);
      try {
        const updated = await updateRole(role.id, { requireMfa });
        const { terminatedSessions, ...summary } = updated;
        onSaved(summary, terminatedSessions);
      } catch (err: unknown) {
        setError(formatAuthError(err, 'Could not update Administrator MFA requirement.'));
      } finally {
        setBusy(false);
      }
      return;
    }

    const normalizedSlug = slug.trim().toLowerCase();
    const normalizedName = name.trim();
    const normalizedDescription = description.trim();
    const permissions = [...selectedPermissions].sort();

    if (normalizedSlug.length < 2) {
      setError('Role slug must be at least 2 characters.');
      return;
    }
    if (normalizedName.length < 2) {
      setError('Role name must be at least 2 characters.');
      return;
    }

    setBusy(true);
    try {
      if (isEdit && role) {
        const updated = await updateRole(role.id, {
          slug: normalizedSlug,
          name: normalizedName,
          description: normalizedDescription.length > 0 ? normalizedDescription : null,
          requireMfa,
          permissions,
        });
        const { terminatedSessions, ...summary } = updated;
        onSaved(summary, terminatedSessions);
      } else {
        const created = await createRole({
          slug: normalizedSlug,
          name: normalizedName,
          description: normalizedDescription.length > 0 ? normalizedDescription : null,
          requireMfa,
          permissions,
        });
        onSaved(created, 0);
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not save role changes.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog app-dialog--wide t-modal"
      aria-labelledby={titleId}
    >
      <div className="app-dialog-body">
        <div className="app-dialog-header">
          <span className="app-dialog-icon" aria-hidden="true">
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
              <path d="m7.5 10 1.75 1.75L12.75 8" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>{isEdit ? `Edit role: ${role.name}` : 'Create role'}</h1>
            <p className="app-dialog-desc">
              {isAdminRole
                ? 'The Administrator system role only allows changing the Require MFA setting.'
                : 'Define a role using permissions from the clinic permission catalogue. Every change is audited.'}
            </p>
          </div>
        </div>

        {isAdminRole ? (
          <AlertBanner kind="info">
            Administrator name, slug, description, and permissions are locked by system policy. Only
            Require MFA can be toggled.
          </AlertBanner>
        ) : null}

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <div className="form-row-2">
            <FloatingField
              id={nameId}
              name="name"
              type="text"
              label="Role name"
              value={name}
              onChange={setName}
              minLength={2}
              maxLength={80}
              required
              disabled={isAdminRole}
              autoFocus={!isAdminRole}
            />

            <FloatingField
              id={slugId}
              name="slug"
              type="text"
              label="Role slug"
              code
              value={slug}
              onChange={(val) => setSlug(val.toLowerCase())}
              hint="Lowercase identifier (e.g. clinic_lead)."
              minLength={2}
              maxLength={48}
              pattern="[a-z][a-z0-9_-]*"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              required
              disabled={isAdminRole}
            />
          </div>

          <FloatingField
            id={descriptionId}
            name="description"
            type="text"
            label="Description (optional)"
            value={description}
            onChange={setDescription}
            maxLength={300}
            disabled={isAdminRole}
          />

          <div className="toggle-field-card">
            <div className="toggle-field-text">
              <span id={mfaLabelId} className="toggle-field-label">
                Require two-step verification (MFA)
              </span>
              <span id={mfaHintId} className="field-hint">
                Users holding this role must verify a second factor (authenticator app or passkey).
                Turning this on ends any active session that has not yet passed MFA.
              </span>
            </div>
            <ToggleSwitch
              checked={requireMfa}
              onChange={(next) => {
                setRequireMfa(next);
                setConfirmSelfSignOut(false);
              }}
              ariaLabelledBy={mfaLabelId}
              ariaDescribedBy={mfaHintId}
              disabled={busy}
            />
          </div>

          {willSignOutSelf ? (
            <AlertBanner kind="warn">
              {hasEnrolledMfa
                ? 'Warning: Saving this change will sign you out immediately because you hold this role and this session has not verified MFA. You will need to sign in again with your second factor.'
                : 'Warning: Saving this change will sign you out immediately because you hold this role and have not set up MFA yet. You will be prompted to enrol an authenticator app or passkey on your next sign-in.'}
            </AlertBanner>
          ) : null}

          <div className="perm-picker-section">
            <div className="perm-picker-header">
              <span className="toggle-field-label">Permissions</span>
              <span className="field-hint tabular-nums">
                {selectedPermissions.size} of {permissionCatalog.length} selected
              </span>
            </div>

            {groupedCatalog.map((group) => (
              <fieldset key={group.module} className="perm-fieldset" disabled={isAdminRole}>
                <legend className="perm-legend">{group.label}</legend>
                <div className="perm-list">
                  {group.items.map((item) => {
                    const checked = selectedPermissions.has(item.key);
                    return (
                      <label key={item.key} className="perm-checkbox-row">
                        <input
                          type="checkbox"
                          className="perm-checkbox t-focus-ring"
                          checked={checked}
                          disabled={isAdminRole || busy}
                          onChange={() => togglePermission(item.key)}
                        />
                        <span className="perm-checkbox-body">
                          <span className="perm-checkbox-head">
                            <span className="perm-checkbox-label">{item.label}</span>
                            <span className="code-pill">{item.key}</span>
                          </span>
                          <span className="field-hint">{item.description}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>

          <div className="app-dialog-actions">
            {confirmSelfSignOut ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={() => setConfirmSelfSignOut(false)}
                disabled={busy}
              >
                Go back
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={onCancel}
                disabled={busy}
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              className={`btn ${confirmSelfSignOut ? 'btn--danger' : 'btn--primary'} btn--sm t-press t-focus-ring`}
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? (
                <>
                  <Spinner size={15} decorative />
                  <span>Saving…</span>
                </>
              ) : confirmSelfSignOut ? (
                'Save and sign me out'
              ) : isEdit ? (
                'Save changes'
              ) : (
                'Create role'
              )}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
