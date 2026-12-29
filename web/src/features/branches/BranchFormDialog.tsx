import type { BranchSummary } from '@eye-clinic/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { createBranch, updateBranch } from '../../api/branches.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { Spinner } from '../../components/Spinner.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';
import { formatAuthError } from '../auth/errors.js';

export type BranchFormDialogProps = {
  open: boolean;
  branch: BranchSummary | null;
  onSaved: (branch: BranchSummary) => void;
  onCancel: () => void;
};

/**
 * Native modal `<dialog>` for global Admin branch creation and editing.
 * Uses Transitions.dev `.t-modal` open/close lifecycle and `showModal()`.
 */
export function BranchFormDialog({
  open,
  branch,
  onSaved,
  onCancel,
}: BranchFormDialogProps) {
  const isEdit = branch !== null;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const codeId = useId();
  const nameId = useId();
  const addressId = useId();
  const phoneId = useId();
  const activeId = useId();

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCode(branch?.code ?? '');
    setName(branch?.name ?? '');
    setAddress(branch?.address ?? '');
    setPhone(branch?.phone ?? '');
    setIsActive(branch?.isActive ?? true);
    setError(null);
    setBusy(false);
  }, [open, branch]);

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

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const normalizedCode = code.trim().toUpperCase();
    const normalizedName = name.trim();
    const normalizedAddress = address.trim();
    const normalizedPhone = phone.trim();

    if (normalizedCode.length < 2) {
      setError('Branch code must be at least 2 characters.');
      return;
    }
    if (normalizedName.length < 2) {
      setError('Branch name must be at least 2 characters.');
      return;
    }

    setBusy(true);
    try {
      const saved = isEdit
        ? await updateBranch(branch.id, {
            code: normalizedCode,
            name: normalizedName,
            address: normalizedAddress.length > 0 ? normalizedAddress : null,
            phone: normalizedPhone.length > 0 ? normalizedPhone : null,
            isActive,
          })
        : await createBranch({
            code: normalizedCode,
            name: normalizedName,
            address: normalizedAddress.length > 0 ? normalizedAddress : null,
            phone: normalizedPhone.length > 0 ? normalizedPhone : null,
          });
      onSaved(saved);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not save branch changes.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="app-dialog app-dialog--wide t-modal" aria-labelledby={titleId}>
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
              <path d="M3.5 17.5V4.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v13" />
              <path d="M12.5 8.5h3a1 1 0 0 1 1 1v8" />
              <path d="M2 17.5h16" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>{isEdit ? `Edit branch: ${branch.name}` : 'Add clinic branch'}</h1>
            <p className="app-dialog-desc">
              {isEdit
                ? 'Update branch details or active status. All changes are audited.'
                : 'Create a clinic branch location. Branch codes are stored in uppercase.'}
            </p>
          </div>
        </div>

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <div className="field">
            <label htmlFor={codeId}>
              Branch code <span aria-hidden="true">*</span>
            </label>
            <input
              id={codeId}
              name="code"
              type="text"
              className="input-control input-control--code t-focus-ring"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="MAIN"
              minLength={2}
              maxLength={24}
              pattern="[A-Za-z0-9_-]+"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              required
              autoFocus
            />
            <p className="field-hint">
              2–24 characters using letters, numbers, hyphens, or underscores (saved in uppercase).
            </p>
          </div>

          <div className="field">
            <label htmlFor={nameId}>
              Branch name <span aria-hidden="true">*</span>
            </label>
            <input
              id={nameId}
              name="name"
              type="text"
              className="input-control t-focus-ring"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Main Eye Clinic"
              minLength={2}
              maxLength={120}
              required
            />
          </div>

          <div className="field">
            <label htmlFor={addressId}>Address (optional)</label>
            <input
              id={addressId}
              name="address"
              type="text"
              className="input-control t-focus-ring"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="120 Vision Way, Suite 200"
              maxLength={300}
              autoComplete="street-address"
            />
          </div>

          <div className="field">
            <label htmlFor={phoneId}>Phone (optional)</label>
            <input
              id={phoneId}
              name="phone"
              type="tel"
              className="input-control t-focus-ring"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="+1 (555) 010-2000"
              maxLength={40}
              autoComplete="tel"
            />
          </div>

          {isEdit ? (
            <div className="field">
              <label className="checkbox-row" htmlFor={activeId}>
                <input
                  id={activeId}
                  name="isActive"
                  type="checkbox"
                  checked={isActive}
                  onChange={(event) => setIsActive(event.target.checked)}
                />
                <span>Branch is active</span>
              </label>
              <p className="field-hint">
                Branches with active staff cannot be deactivated. Inactive branches cannot accept
                new staff or role assignments.
              </p>
            </div>
          ) : null}

          <div className="app-dialog-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn--primary btn--sm t-press t-focus-ring"
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? (
                <>
                  <Spinner size={15} decorative />
                  <span>Saving…</span>
                </>
              ) : isEdit ? (
                'Save changes'
              ) : (
                'Create branch'
              )}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
