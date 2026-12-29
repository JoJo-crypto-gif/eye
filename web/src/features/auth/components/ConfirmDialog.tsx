import { useEffect, useId, useRef } from 'react';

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
 * Sets `autoFocus` on the safe Cancel button per Modern Web Guidance.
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
      dialog.classList.add('is-closing');
      const closeMs =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--modal-close-dur'),
        ) || 150;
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
        <h1 id={titleId}>{title}</h1>
        <p className="auth-subtitle" style={{ marginBlockEnd: '1rem' }}>
          {description}
        </p>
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
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
