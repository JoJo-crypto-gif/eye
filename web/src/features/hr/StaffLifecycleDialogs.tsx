import type {
  DeactivateStaffResponse,
  ReactivateStaffResponse,
  StaffSummary,
} from '@eye-clinic/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { deactivateStaff, reactivateStaff } from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { FloatingField } from '../../components/FloatingField.js';
import { Spinner } from '../../components/Spinner.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';
import { formatAuthError } from '../auth/errors.js';

function useModalLifecycle(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  open: boolean,
  busy: boolean,
  onCancel: () => void,
) {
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
  }, [dialogRef, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (!busy) onCancel();
    };
    dialog.addEventListener('cancel', handleCancel);
    return () => dialog.removeEventListener('cancel', handleCancel);
  }, [dialogRef, busy, onCancel]);
}

export type DeactivateStaffDialogProps = {
  open: boolean;
  staff: StaffSummary;
  onDeactivated: (response: DeactivateStaffResponse) => void;
  onCancel: () => void;
};

export function DeactivateStaffDialog({
  open,
  staff,
  onDeactivated,
  onCancel,
}: DeactivateStaffDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const reasonId = useId();

  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setBusy(false);
    setError(null);
  }, [open]);

  useModalLifecycle(dialogRef, open, busy, onCancel);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const trimmedReason = reason.trim();
      const res = await deactivateStaff(staff.id, {
        ...(trimmedReason.length > 0 ? { reason: trimmedReason } : {}),
      });
      onDeactivated(res);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not deactivate staff member.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="app-dialog t-modal" aria-labelledby={titleId}>
      <div className="app-dialog-body">
        <div className="app-dialog-header">
          <span className="app-dialog-icon app-dialog-icon--danger" aria-hidden="true">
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
              <path d="M10 3 2.5 16.5h15L10 3Z" />
              <path d="M10 8v3.75M10 14.25h.01" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>
              Deactivate {staff.firstName} {staff.lastName}?
            </h1>
            <p className="app-dialog-desc">
              {staff.userId
                ? 'This marks the staff record inactive, disables their login account, ends all active sessions, and voids any unused invite, reset, or email-change links.'
                : 'This marks the staff record inactive. Only a global Administrator can reactivate it later.'}
            </p>
          </div>
        </div>

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <FloatingField
            id={reasonId}
            name="reason"
            type="text"
            label="Reason (optional)"
            value={reason}
            onChange={setReason}
            maxLength={500}
            hint="Recorded in the append-only audit log."
          />

          <div className="app-dialog-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={onCancel}
              disabled={busy}
              autoFocus
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn--danger btn--sm t-press t-focus-ring"
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? (
                <>
                  <Spinner size={15} decorative />
                  <span>Deactivating…</span>
                </>
              ) : (
                'Deactivate staff'
              )}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}

export type ReactivateStaffDialogProps = {
  open: boolean;
  staff: StaffSummary;
  onReactivated: (response: ReactivateStaffResponse) => void;
  onCancel: () => void;
};

export function ReactivateStaffDialog({
  open,
  staff,
  onReactivated,
  onCancel,
}: ReactivateStaffDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const reasonId = useId();

  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setBusy(false);
    setError(null);
  }, [open]);

  useModalLifecycle(dialogRef, open, busy, onCancel);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const trimmedReason = reason.trim();
      const res = await reactivateStaff(staff.id, {
        ...(trimmedReason.length > 0 ? { reason: trimmedReason } : {}),
      });
      onReactivated(res);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not reactivate staff member.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="app-dialog t-modal" aria-labelledby={titleId}>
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
              <circle cx="10" cy="10" r="7.5" />
              <path d="M10 6.5v7M6.5 10h7" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>
              Reactivate {staff.firstName} {staff.lastName}?
            </h1>
            <p className="app-dialog-desc">
              Marks this staff record active at {staff.branchName} ({staff.branchCode}).
            </p>
          </div>
        </div>

        {staff.userId ? (
          <AlertBanner kind="warn">
            All previous role assignments for this login will be removed automatically. You must
            intentionally grant roles again after reactivation.
          </AlertBanner>
        ) : null}

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <FloatingField
            id={reasonId}
            name="reason"
            type="text"
            label="Reason (optional)"
            value={reason}
            onChange={setReason}
            maxLength={500}
            hint="Recorded in the append-only audit log."
          />

          <div className="app-dialog-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={onCancel}
              disabled={busy}
              autoFocus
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
                  <span>Reactivating…</span>
                </>
              ) : (
                'Reactivate staff'
              )}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}

export type ResetStaffLoginDialogProps = {
  open: boolean;
  staff: StaffSummary;
  busy?: boolean;
  error?: string | null;
  onSubmit: (payload: { email: string; reason?: string }) => void;
  onCancel: () => void;
};

export function ResetStaffLoginDialog({
  open,
  staff,
  busy = false,
  error = null,
  onSubmit,
  onCancel,
}: ResetStaffLoginDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const emailId = useId();
  const reasonId = useId();

  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmail('');
    setReason('');
    setLocalError(null);
  }, [open]);

  useModalLifecycle(dialogRef, open, busy, onCancel);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setLocalError('Enter the verified email address for the new invite.');
      return;
    }

    const trimmedReason = reason.trim();
    onSubmit({
      email: normalizedEmail,
      ...(trimmedReason.length > 0 ? { reason: trimmedReason } : {}),
    });
  }

  const currentLoginEmail = staff.loginStatus.loginEmail ?? staff.email ?? '—';
  const visibleError = localError ?? error;

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog app-dialog--wide t-modal"
      aria-labelledby={titleId}
    >
      <div className="app-dialog-body">
        <div className="app-dialog-header">
          <span className="app-dialog-icon app-dialog-icon--danger" aria-hidden="true">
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
              <path d="M10 3 2.5 16.5h15L10 3Z" />
              <path d="M10 8v3.75M10 14.25h.01" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>
              Reset login for {staff.firstName} {staff.lastName}
            </h1>
            <p className="app-dialog-desc">
              Use this when a staff invite or login reached the wrong person. Current login email:{' '}
              <strong>{currentLoginEmail}</strong>.
            </p>
          </div>
        </div>

        <AlertBanner kind="warn">
          This replaces the work and login email, removes any password, authenticator app, passkeys,
          and recovery codes, ends all active sessions, voids all pending links, and sends a fresh
          72-hour password setup invite to the new email address.
        </AlertBanner>

        {visibleError ? <AlertBanner kind="error">{visibleError}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <FloatingField
            id={emailId}
            name="email"
            type="email"
            label="New verified work email"
            value={email}
            onChange={setEmail}
            maxLength={254}
            autoComplete="email"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            autoFocus
            hint="Enter the verified email address for the right staff member."
          />

          <FloatingField
            id={reasonId}
            name="reason"
            type="text"
            label="Reason (optional)"
            value={reason}
            onChange={setReason}
            maxLength={500}
            hint="Recorded in the append-only audit log (e.g. invite sent to wrong email)."
          />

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
              className="btn btn--danger btn--sm t-press t-focus-ring"
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? (
                <>
                  <Spinner size={15} decorative />
                  <span>Resetting login…</span>
                </>
              ) : (
                'Reset login & send new invite'
              )}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
