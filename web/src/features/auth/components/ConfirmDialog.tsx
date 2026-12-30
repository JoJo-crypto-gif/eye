import { useEffect, useId, useRef } from 'react';
import { Spinner } from '../../../components/Spinner.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../../styles/motion-utils.js';

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Native modal `<dialog>` for confirming destructive security actions.
 * Sets `autoFocus` on the safe Cancel button and syncs close cleanup with `--modal-close-dur`.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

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

  return (
    <dialog ref={dialogRef} className="app-dialog t-modal" aria-labelledby={titleId}>
      <div className="app-dialog-body">
        <div className="app-dialog-header">
          <span
            className={`app-dialog-icon${danger ? ' app-dialog-icon--danger' : ''}`}
            aria-hidden="true"
          >
            {danger ? (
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
            ) : (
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
                <path d="M10 9v4.5M10 6.25h.01" />
              </svg>
            )}
          </span>
          <div>
            <h2 id={titleId}>{title}</h2>
            <p className="app-dialog-desc">{description}</p>
          </div>
        </div>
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
            type="button"
            className={`btn ${danger ? 'btn--danger' : 'btn--primary'} btn--sm t-press t-focus-ring`}
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? (
              <>
                <Spinner size={15} decorative />
                <span>Working…</span>
              </>
            ) : (
              confirmLabel
            )}
          </button>
        </div>
      </div>
    </dialog>
  );
}
