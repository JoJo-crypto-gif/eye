import type { BranchSummary, StaffSummary } from '@eye-clinic/shared';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createStaff, updateStaff } from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { Spinner } from '../../components/Spinner.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';
import { formatAuthError } from '../auth/errors.js';

export type StaffBranchOption = Pick<BranchSummary, 'id' | 'code' | 'name' | 'isActive'>;

export type StaffFormDialogProps = {
  open: boolean;
  staff: StaffSummary | null;
  writableBranches: readonly StaffBranchOption[];
  onSaved: (staff: StaffSummary) => void;
  onCancel: () => void;
};

/**
 * Native modal `<dialog>` for creating or editing a clinic staff record.
 * Uses Transitions.dev `.t-modal` open/close lifecycle and `showModal()`.
 */
export function StaffFormDialog({
  open,
  staff,
  writableBranches,
  onSaved,
  onCancel,
}: StaffFormDialogProps) {
  const isEdit = staff !== null;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const branchIdField = useId();
  const codeId = useId();
  const firstNameId = useId();
  const lastNameId = useId();
  const jobTitleId = useId();
  const departmentId = useId();
  const emailId = useId();
  const phoneId = useId();
  const hireDateId = useId();

  const selectableBranches = useMemo(() => {
    const activeWritable = writableBranches.filter((branch) => branch.isActive);
    if (!staff) {
      return activeWritable;
    }
    if (activeWritable.some((branch) => branch.id === staff.branchId)) {
      return activeWritable;
    }
    return [
      {
        id: staff.branchId,
        code: staff.branchCode,
        name: staff.branchName,
        isActive: true,
      },
      ...activeWritable,
    ];
  }, [staff, writableBranches]);

  const [branchId, setBranchId] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [hireDate, setHireDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBranchId(staff?.branchId ?? selectableBranches[0]?.id ?? '');
    setEmployeeCode(staff?.employeeCode ?? '');
    setFirstName(staff?.firstName ?? '');
    setLastName(staff?.lastName ?? '');
    setJobTitle(staff?.jobTitle ?? '');
    setDepartment(staff?.department ?? '');
    setEmail(staff?.email ?? '');
    setPhone(staff?.phone ?? '');
    setHireDate(staff?.hireDate ?? '');
    setError(null);
    setBusy(false);
  }, [open, staff, selectableBranches]);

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

    const normalizedCode = employeeCode.trim().toUpperCase();
    const normalizedFirstName = firstName.trim();
    const normalizedLastName = lastName.trim();
    const normalizedJobTitle = jobTitle.trim();
    const normalizedDepartment = department.trim();
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedPhone = phone.trim();
    const normalizedHireDate = hireDate.trim();

    if (!branchId) {
      setError('Select an active home branch.');
      return;
    }
    if (normalizedCode.length < 2) {
      setError('Employee code must be at least 2 characters.');
      return;
    }
    if (!normalizedFirstName || !normalizedLastName) {
      setError('First name and last name are required.');
      return;
    }
    if (!normalizedJobTitle) {
      setError('Job title is required.');
      return;
    }

    setBusy(true);
    try {
      const payload = {
        branchId,
        employeeCode: normalizedCode,
        firstName: normalizedFirstName,
        lastName: normalizedLastName,
        jobTitle: normalizedJobTitle,
        department: normalizedDepartment.length > 0 ? normalizedDepartment : null,
        email: normalizedEmail.length > 0 ? normalizedEmail : null,
        phone: normalizedPhone.length > 0 ? normalizedPhone : null,
        hireDate: normalizedHireDate.length > 0 ? normalizedHireDate : null,
      };
      const saved = isEdit ? await updateStaff(staff.id, payload) : await createStaff(payload);
      onSaved(saved);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not save staff record.'));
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
              <circle cx="8" cy="6.75" r="3" />
              <path d="M2.5 16.5a5.5 5.5 0 0 1 11 0" />
              <path d="M13.5 6.25a2.5 2.5 0 0 1 0 4.5M15.5 16.5a4.5 4.5 0 0 0-2-3.75" />
            </svg>
          </span>
          <div>
            <h1 id={titleId}>
              {isEdit ? `Edit staff: ${staff.firstName} ${staff.lastName}` : 'Add staff member'}
            </h1>
            <p className="app-dialog-desc">
              {isEdit
                ? 'Update staff profile or transfer to another active branch where you hold write access.'
                : 'Create a staff record without a login. Optional login invites will be added in the next step.'}
            </p>
          </div>
        </div>

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <div className="form-row-2">
            <div className="field">
              <label htmlFor={branchIdField}>
                Home branch <span aria-hidden="true">*</span>
              </label>
              <select
                id={branchIdField}
                name="branchId"
                className="input-control t-focus-ring"
                value={branchId}
                onChange={(event) => setBranchId(event.target.value)}
                required
                autoFocus
              >
                {selectableBranches.length === 0 ? (
                  <option value="">No active branches available</option>
                ) : null}
                {selectableBranches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name} ({branch.code})
                  </option>
                ))}
              </select>
              {isEdit ? (
                <p className="field-hint">
                  Moving a staff member requires staff write access at both branches.
                </p>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor={codeId}>
                Employee code <span aria-hidden="true">*</span>
              </label>
              <input
                id={codeId}
                name="employeeCode"
                type="text"
                className="input-control input-control--code t-focus-ring"
                value={employeeCode}
                onChange={(event) => setEmployeeCode(event.target.value)}
                placeholder="EMP-001"
                minLength={2}
                maxLength={32}
                pattern="[A-Za-z0-9_-]+"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                required
              />
            </div>
          </div>

          <div className="form-row-2">
            <div className="field">
              <label htmlFor={firstNameId}>
                First name <span aria-hidden="true">*</span>
              </label>
              <input
                id={firstNameId}
                name="firstName"
                type="text"
                className="input-control t-focus-ring"
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
                placeholder="Ada"
                maxLength={100}
                autoComplete="given-name"
                required
              />
            </div>

            <div className="field">
              <label htmlFor={lastNameId}>
                Last name <span aria-hidden="true">*</span>
              </label>
              <input
                id={lastNameId}
                name="lastName"
                type="text"
                className="input-control t-focus-ring"
                value={lastName}
                onChange={(event) => setLastName(event.target.value)}
                placeholder="Lovelace"
                maxLength={100}
                autoComplete="family-name"
                required
              />
            </div>
          </div>

          <div className="form-row-2">
            <div className="field">
              <label htmlFor={jobTitleId}>
                Job title <span aria-hidden="true">*</span>
              </label>
              <input
                id={jobTitleId}
                name="jobTitle"
                type="text"
                className="input-control t-focus-ring"
                value={jobTitle}
                onChange={(event) => setJobTitle(event.target.value)}
                placeholder="Optometrist"
                maxLength={120}
                autoComplete="organization-title"
                required
              />
            </div>

            <div className="field">
              <label htmlFor={departmentId}>Department (optional)</label>
              <input
                id={departmentId}
                name="department"
                type="text"
                className="input-control t-focus-ring"
                value={department}
                onChange={(event) => setDepartment(event.target.value)}
                placeholder="Clinical Optometry"
                maxLength={120}
              />
            </div>
          </div>

          <div className="form-row-2">
            <div className="field">
              <label htmlFor={emailId}>Work email (optional)</label>
              <input
                id={emailId}
                name="email"
                type="email"
                className="input-control t-focus-ring"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="ada@clinic.example"
                maxLength={254}
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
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
          </div>

          <div className="field">
            <label htmlFor={hireDateId}>Hire date (optional)</label>
            <input
              id={hireDateId}
              name="hireDate"
              type="date"
              className="input-control t-focus-ring"
              value={hireDate}
              onChange={(event) => setHireDate(event.target.value)}
            />
          </div>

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
              disabled={busy || selectableBranches.length === 0}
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
                'Create staff'
              )}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
