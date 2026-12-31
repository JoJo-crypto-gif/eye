import type { AuditLogEntry } from '@eye-clinic/shared';
import { useEffect, useId, useRef } from 'react';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';

export type AuditDetailDialogProps = {
  entry: AuditLogEntry | null;
  onClose: () => void;
};

export function formatAuditBranchScope(entry: AuditLogEntry): string {
  if (entry.transferFromBranch && entry.transferToBranch) {
    return `${entry.transferFromBranch.name} → ${entry.transferToBranch.name}`;
  }
  if (entry.branchName) {
    return entry.branchCode ? `${entry.branchName} (${entry.branchCode})` : entry.branchName;
  }
  if (entry.branchId === null) {
    return 'Global (all branches)';
  }
  return 'Branch event';
}

export function formatAuditOutcomeBadge(outcome: AuditLogEntry['outcome']): {
  label: string;
  badgeState: 'ok' | 'error' | 'warn';
} {
  switch (outcome) {
    case 'failure':
      return { label: 'Failure', badgeState: 'error' };
    case 'denied':
      return { label: 'Denied', badgeState: 'warn' };
    default:
      return { label: 'Success', badgeState: 'ok' };
  }
}

const CLINIC_TIME_ZONE = 'Africa/Accra';

const AUDIT_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: CLINIC_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function formatAuditTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const parts = AUDIT_TIMESTAMP_FORMATTER.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${read('year')}-${read('month')}-${read('day')} ${read('hour')}:${read('minute')}:${read('second')} GMT`;
}

/**
 * Native modal `<dialog>` displaying read-only details and JSON metadata for a single
 * audit log entry. Supports Esc dismissal and outside-click light dismiss without
 * breaking text selection inside the metadata block.
 */
export function AuditDetailDialog({ entry, onClose }: AuditDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const open = entry !== null;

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
      onClose();
    };

    const isOutsideDialog = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = isOutsideDialog(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutsideDialog(event)) {
        onClose();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [onClose]);

  const outcomeBadge = entry ? formatAuditOutcomeBadge(entry.outcome) : null;

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog audit-detail-dialog t-modal"
      aria-labelledby={titleId}
    >
      {entry ? (
        <div className="app-dialog-body audit-dialog-body">
          <div className="app-dialog-header audit-dialog-header">
            <div>
              <h2 id={titleId}>Audit entry details</h2>
              <p className="app-dialog-desc">
                Read-only record captured when this action was processed by the server.
              </p>
            </div>
          </div>

          <div className="audit-dialog-scroll">
            <dl className="detail-dl">
              <div className="detail-dl-row">
                <dt>Timestamp</dt>
                <dd className="tabular-nums">{formatAuditTimestamp(entry.createdAt)}</dd>
              </div>
              <div className="detail-dl-row">
                <dt>Action</dt>
                <dd>
                  <span className="code-pill">{entry.action}</span>
                </dd>
              </div>
              <div className="detail-dl-row">
                <dt>Outcome</dt>
                <dd>
                  {outcomeBadge ? (
                    <span className="status-badge" data-state={outcomeBadge.badgeState}>
                      {outcomeBadge.label}
                    </span>
                  ) : null}
                </dd>
              </div>
              <div className="detail-dl-row">
                <dt>Actor</dt>
                <dd>{entry.actorEmail ?? 'System / unauthenticated'}</dd>
              </div>
              <div className="detail-dl-row">
                <dt>Branch scope</dt>
                <dd>{formatAuditBranchScope(entry)}</dd>
              </div>
              {entry.targetType ? (
                <div className="detail-dl-row">
                  <dt>Target</dt>
                  <dd>
                    <span>{entry.targetType}</span>
                    {entry.targetId ? (
                      <>
                        {' '}
                        <span className="code-pill tabular-nums">{entry.targetId}</span>
                      </>
                    ) : null}
                  </dd>
                </div>
              ) : null}
              {entry.requestId ? (
                <div className="detail-dl-row">
                  <dt>Request ID</dt>
                  <dd className="tabular-nums">{entry.requestId}</dd>
                </div>
              ) : null}
              {entry.ipAddress !== null ? (
                <div className="detail-dl-row">
                  <dt>IP address</dt>
                  <dd className="tabular-nums">{entry.ipAddress}</dd>
                </div>
              ) : null}
              {entry.userAgent !== null ? (
                <div className="detail-dl-row">
                  <dt>User-Agent</dt>
                  <dd>{entry.userAgent}</dd>
                </div>
              ) : null}
            </dl>

            <div className="audit-metadata-section">
              <h3 className="audit-metadata-heading">Recorded metadata</h3>
              <pre className="audit-metadata-pre">{JSON.stringify(entry.metadata, null, 2)}</pre>
            </div>
          </div>

          <div className="app-dialog-actions audit-dialog-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={onClose}
              autoFocus
            >
              Close
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
