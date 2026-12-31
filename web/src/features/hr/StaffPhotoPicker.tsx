import {
  STAFF_PHOTO_ALLOWED_MIME_TYPES,
  STAFF_PHOTO_MAX_UPLOAD_BYTES,
} from '@eye-clinic/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';
import { StaffAvatar } from './StaffAvatar.js';

const ALLOWED_TYPES_SET = new Set<string>(STAFF_PHOTO_ALLOWED_MIME_TYPES);
const ACCEPT_ATTR = STAFF_PHOTO_ALLOWED_MIME_TYPES.join(',');

export function validateStaffPhotoFile(file: Pick<File, 'type' | 'size'>): string | null {
  if (!ALLOWED_TYPES_SET.has(file.type)) {
    return 'Choose a JPEG, PNG, or WebP image file.';
  }
  if (file.size <= 0) {
    return 'Selected image file is empty.';
  }
  if (file.size > STAFF_PHOTO_MAX_UPLOAD_BYTES) {
    return 'Profile photo must be 2 MB or smaller.';
  }
  return null;
}

type DropzoneRowEntry = {
  id: number;
  name: string;
  state: 'closed' | 'open';
  progress: number;
  done: boolean;
};

export type StaffPhotoPickerProps = {
  staffId?: string;
  currentPhotoVersion?: string | null;
  previewUrl: string | null;
  selectedFileName: string | null;
  removedExisting: boolean;
  firstName: string;
  lastName: string;
  disabled?: boolean;
  onSelectFile: (file: File) => void;
  onClearOrRemove: () => void;
};

/**
 * Accessible staff profile photo picker using Transitions.dev `51-file-dropzone`
 * (drag-over zone/icon lift, fixed stacked file row slot, eased preparation bar,
 * and cross-blur percentage-to-check completion) with a hidden `<input type="file">`.
 */
export function StaffPhotoPicker({
  staffId,
  currentPhotoVersion,
  previewUrl,
  selectedFileName,
  removedExisting,
  firstName,
  lastName,
  disabled = false,
  onSelectFile,
  onClearOrRemove,
}: StaffPhotoPickerProps) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const nextRowIdRef = useRef(1);
  const activeRafRef = useRef<number | null>(null);
  const openRaf1Ref = useRef<number | null>(null);
  const openRaf2Ref = useRef<number | null>(null);
  const retireTimersRef = useRef<Map<number, number>>(new Map());
  const prevSelectedNameRef = useRef<string | null>(selectedFileName);

  const [dragOver, setDragOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [rows, setRows] = useState<DropzoneRowEntry[]>(() =>
    selectedFileName
      ? [
          {
            id: 0,
            name: selectedFileName,
            state: 'open',
            progress: 1,
            done: true,
          },
        ]
      : [],
  );

  const hasExistingPhoto = Boolean(staffId && currentPhotoVersion && !removedExisting);
  const hasAnyPhoto = Boolean(previewUrl || hasExistingPhoto);

  function cancelActiveAnimations() {
    if (activeRafRef.current !== null) {
      window.cancelAnimationFrame(activeRafRef.current);
      activeRafRef.current = null;
    }
    if (openRaf1Ref.current !== null) {
      window.cancelAnimationFrame(openRaf1Ref.current);
      openRaf1Ref.current = null;
    }
    if (openRaf2Ref.current !== null) {
      window.cancelAnimationFrame(openRaf2Ref.current);
      openRaf2Ref.current = null;
    }
  }

  function scheduleRowRemoval(rowId: number) {
    if (retireTimersRef.current.has(rowId)) return;
    if (isReducedMotionActive()) {
      setRows((prev) => prev.filter((item) => item.id !== rowId));
      return;
    }
    const outMs = readMotionTokenMs('--dropzone-row-out', 150) + 40;
    const timer = window.setTimeout(() => {
      retireTimersRef.current.delete(rowId);
      setRows((prev) => prev.filter((item) => item.id !== rowId));
    }, outMs);
    retireTimersRef.current.set(rowId, timer);
  }

  useEffect(() => {
    const timers = retireTimersRef.current;
    return () => {
      cancelActiveAnimations();
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  // Sync external clears (e.g. dialog reset) cleanly
  useEffect(() => {
    const previous = prevSelectedNameRef.current;
    prevSelectedNameRef.current = selectedFileName;
    if (previous && !selectedFileName) {
      cancelActiveAnimations();
      if (isReducedMotionActive()) {
        setRows([]);
        return;
      }
      setRows((prev) => {
        for (const item of prev) {
          scheduleRowRemoval(item.id);
        }
        return prev.map((item) => ({ ...item, state: 'closed' }));
      });
    }
  }, [selectedFileName]);

  function startDropzoneRow(fileName: string) {
    cancelActiveAnimations();
    const rowId = nextRowIdRef.current++;

    if (typeof window === 'undefined' || isReducedMotionActive()) {
      setRows([
        {
          id: rowId,
          name: fileName,
          state: 'open',
          progress: 1,
          done: true,
        },
      ]);
      return;
    }

    setRows((prev) => {
      const retired = prev.map((item) => {
        scheduleRowRemoval(item.id);
        return { ...item, state: 'closed' as const };
      });
      return [
        ...retired,
        {
          id: rowId,
          name: fileName,
          state: 'closed',
          progress: 0,
          done: false,
        },
      ];
    });

    // Two animation frames so the closed state paints before entering (51-file-dropzone)
    openRaf1Ref.current = window.requestAnimationFrame(() => {
      openRaf1Ref.current = null;
      openRaf2Ref.current = window.requestAnimationFrame(() => {
        openRaf2Ref.current = null;
        setRows((prev) =>
          prev.map((item) => (item.id === rowId ? { ...item, state: 'open' } : item)),
        );

        const total = readMotionTokenMs('--dropzone-upload', 650);
        const startTime = performance.now();

        const tick = (now: number) => {
          const linear = total > 0 ? Math.max(0, Math.min(1, (now - startTime) / total)) : 1;
          const eased = 1 - Math.pow(1 - linear, 2);
          const finished = linear >= 1;
          setRows((prev) =>
            prev.map((item) =>
              item.id === rowId
                ? { ...item, progress: eased, done: finished }
                : item,
            ),
          );
          if (!finished) {
            activeRafRef.current = window.requestAnimationFrame(tick);
          } else {
            activeRafRef.current = null;
          }
        };

        activeRafRef.current = window.requestAnimationFrame(tick);
      });
    });
  }

  function handleCandidateFile(file: File | undefined) {
    if (!file || disabled) return;
    const validationError = validateStaffPhotoFile(file);
    if (validationError) {
      setFileError(validationError);
      return;
    }
    setFileError(null);
    startDropzoneRow(file.name);
    onSelectFile(file);
  }

  return (
    <div className="staff-photo-picker">
      <div
        className={`staff-photo-dropzone t-dropzone${disabled ? ' staff-photo-dropzone--disabled' : ''}`}
        data-drag-over={dragOver && !disabled ? '' : undefined}
        onClick={() => {
          if (!disabled) inputRef.current?.click();
        }}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragOver(false);
          }
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          handleCandidateFile(event.dataTransfer.files?.[0]);
        }}
      >
        <div className="staff-photo-preview-wrap t-dropzone-icon">
          <StaffAvatar
            staffId={removedExisting ? undefined : staffId}
            photoVersion={removedExisting ? null : currentPhotoVersion}
            previewUrl={previewUrl}
            firstName={firstName}
            lastName={lastName}
            size="md"
            decorative
          />
        </div>

        <div className="staff-photo-picker-body">
          <div className="staff-photo-picker-actions">
            <input
              ref={inputRef}
              id={inputId}
              type="file"
              accept={ACCEPT_ATTR}
              className="visually-hidden"
              tabIndex={-1}
              aria-hidden="true"
              disabled={disabled}
              onChange={(event) => {
                handleCandidateFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              disabled={disabled}
              aria-describedby={fileError ? `${hintId} ${errorId}` : hintId}
              onClick={(event) => {
                event.stopPropagation();
                inputRef.current?.click();
              }}
            >
              {hasAnyPhoto ? 'Change photo' : 'Upload photo'}
            </button>

            {hasAnyPhoto ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm t-press t-focus-ring"
                disabled={disabled}
                onClick={(event) => {
                  event.stopPropagation();
                  setFileError(null);
                  onClearOrRemove();
                }}
              >
                {previewUrl ? 'Clear selection' : 'Remove photo'}
              </button>
            ) : null}
          </div>

          <p id={hintId} className="field-hint">
            {selectedFileName
              ? `Ready to upload: ${selectedFileName} (auto-cropped to 512×512 WebP, metadata stripped).`
              : removedExisting
                ? 'Current photo will be removed when you save changes.'
                : 'Drag and drop or choose a JPEG, PNG, or WebP image (max 2 MB). Metadata is stripped on upload.'}
          </p>

          {fileError ? (
            <p id={errorId} className="field-error" role="alert">
              {fileError}
            </p>
          ) : null}
        </div>
      </div>

      {rows.length > 0 ? (
        <div className="t-dropzone-files" aria-live="polite">
          {rows.map((row) => (
            <div
              key={row.id}
              className="t-dropzone-file"
              data-state={row.state}
              data-done={row.done ? '' : undefined}
            >
              <div className="t-dropzone-row">
                <span className="t-dropzone-file-icon" aria-hidden="true">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <path d="M14 2v6h6" />
                  </svg>
                </span>
                <div className="t-dropzone-meta">
                  <div className="t-dropzone-name">{row.name}</div>
                  <div className="t-dropzone-bar">
                    <i style={{ scale: `${row.progress} 1` }} />
                  </div>
                </div>
                <div className="t-dropzone-status">
                  <span className="t-dropzone-pct">{Math.round(row.progress * 100)}%</span>
                  <span className="t-dropzone-check" aria-hidden="true">
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
