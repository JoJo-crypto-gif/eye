import {
  STAFF_PHOTO_ALLOWED_MIME_TYPES,
  STAFF_PHOTO_MAX_UPLOAD_BYTES,
} from '@eye-clinic/shared';
import { useId, useRef, useState } from 'react';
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
 * Accessible staff profile photo picker using Transitions.dev `51-file-dropzone` drag-over
 * feedback and a `.visually-hidden` native `<input type="file">`.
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
  const [dragOver, setDragOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const hasExistingPhoto = Boolean(staffId && currentPhotoVersion && !removedExisting);
  const hasAnyPhoto = Boolean(previewUrl || hasExistingPhoto);

  function handleCandidateFile(file: File | undefined) {
    if (!file || disabled) return;
    const validationError = validateStaffPhotoFile(file);
    if (validationError) {
      setFileError(validationError);
      return;
    }
    setFileError(null);
    onSelectFile(file);
  }

  return (
    <div className="staff-photo-picker">
      <div
        className="staff-photo-dropzone t-dropzone"
        data-drag-over={dragOver && !disabled ? '' : undefined}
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
              onClick={() => inputRef.current?.click()}
            >
              {hasAnyPhoto ? 'Change photo' : 'Upload photo'}
            </button>

            {hasAnyPhoto ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm t-press t-focus-ring"
                disabled={disabled}
                onClick={() => {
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
    </div>
  );
}
