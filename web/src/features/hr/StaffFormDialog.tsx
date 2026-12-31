import {
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  STAFF_GENDER_LABELS,
  STAFF_GENDERS,
  type AuthMeResponse,
  type BranchSummary,
  type CreateStaffResponse,
  type EmploymentType,
  type StaffDetail,
  type StaffGender,
  type StaffManagerSummary,
  type StaffSummary,
} from '@eye-clinic/shared';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  createStaff,
  deleteStaffPhoto,
  fetchStaffList,
  updateStaff,
  uploadStaffPhoto,
} from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import {
  FloatingField,
  FloatingSelectField,
  FloatingTextareaField,
} from '../../components/FloatingField.js';
import { Spinner } from '../../components/Spinner.js';
import { ToggleSwitch } from '../../components/ToggleSwitch.js';
import { isReducedMotionActive, readMotionTokenMs } from '../../styles/motion-utils.js';
import { hasAnyPermission, hasPermissionForBranch } from '../auth/access.js';
import { formatAuthError } from '../auth/errors.js';
import { StaffPhotoPicker } from './StaffPhotoPicker.js';

export type StaffBranchOption = Pick<BranchSummary, 'id' | 'code' | 'name' | 'isActive'>;

export type StaffSaveMeta = {
  photoWarning?: string | null;
};

export type StaffFormDialogProps = {
  open: boolean;
  me: AuthMeResponse;
  staff: StaffDetail | null;
  writableBranches: readonly StaffBranchOption[];
  onSaved: (staff: CreateStaffResponse, meta?: StaffSaveMeta) => void;
  onCancel: () => void;
  /** Optional initial branch selection override (used by render tests). */
  initialBranchId?: string;
  /** Optional initial reporting manager options (used by render tests). */
  initialManagerOptions?: readonly StaffManagerSummary[];
};

export function isBranchTransferSelection(
  staff: Pick<StaffSummary, 'branchId'> | null,
  selectedBranchId: string,
): boolean {
  return staff !== null && selectedBranchId.length > 0 && selectedBranchId !== staff.branchId;
}

export const BRANCH_TRANSFER_ROLES_NOTICE =
  'Changing a staff member’s home branch does not move their existing role assignments. Review and update branch roles separately after saving.';

export function buildUpdateStaffManagerField(
  existingManagerStaffId: string | null,
  selectedManagerStaffId: string,
): { managerStaffId?: string | null } {
  const normalized = selectedManagerStaffId.length > 0 ? selectedManagerStaffId : null;
  if (normalized === existingManagerStaffId) {
    return {};
  }
  return { managerStaffId: normalized };
}

const EMPLOYMENT_TYPE_OPTIONS = [
  { value: '', label: 'Not specified' },
  ...EMPLOYMENT_TYPES.map((value) => ({
    value,
    label: EMPLOYMENT_TYPE_LABELS[value],
  })),
];

const GENDER_OPTIONS = [
  { value: '', label: 'Not specified' },
  ...STAFF_GENDERS.map((value) => ({
    value,
    label: STAFF_GENDER_LABELS[value],
  })),
];

/**
 * Native modal `<dialog>` for creating or editing a clinic staff record.
 * Uses Transitions.dev `.t-modal` open/close lifecycle and `showModal()`.
 */
export function StaffFormDialog({
  open,
  me,
  staff,
  writableBranches,
  onSaved,
  onCancel,
  initialBranchId,
  initialManagerOptions,
}: StaffFormDialogProps) {
  const isEdit = staff !== null;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const branchIdField = useId();
  const codeId = useId();
  const firstNameId = useId();
  const middleNameId = useId();
  const lastNameId = useId();
  const jobTitleId = useId();
  const departmentId = useId();
  const employmentTypeId = useId();
  const managerStaffIdField = useId();
  const hireDateId = useId();
  const probationEndDateId = useId();
  const emailId = useId();
  const phoneId = useId();
  const emergencyNameId = useId();
  const emergencyRelationshipId = useId();
  const emergencyPhoneId = useId();
  const dobId = useId();
  const genderId = useId();
  const personalEmailId = useId();
  const nationalIdField = useId();
  const addressId = useId();
  const createLoginLabelId = useId();
  const createLoginDescId = useId();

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

  const [branchId, setBranchId] = useState(
    () => initialBranchId ?? staff?.branchId ?? selectableBranches[0]?.id ?? '',
  );
  const [employeeCode, setEmployeeCode] = useState(staff?.employeeCode ?? '');
  const [firstName, setFirstName] = useState(staff?.firstName ?? '');
  const [middleName, setMiddleName] = useState(staff?.middleName ?? '');
  const [lastName, setLastName] = useState(staff?.lastName ?? '');
  const [jobTitle, setJobTitle] = useState(staff?.jobTitle ?? '');
  const [department, setDepartment] = useState(staff?.department ?? '');
  const [employmentType, setEmploymentType] = useState<string>(staff?.employmentType ?? '');
  const [managerStaffId, setManagerStaffId] = useState<string>(staff?.managerStaffId ?? '');
  const [hireDate, setHireDate] = useState(staff?.hireDate ?? '');
  const [probationEndDate, setProbationEndDate] = useState(staff?.probationEndDate ?? '');
  const [email, setEmail] = useState(staff?.email ?? '');
  const [phone, setPhone] = useState(staff?.phone ?? '');
  const [emergencyContactName, setEmergencyContactName] = useState(
    staff?.emergencyContactName ?? '',
  );
  const [emergencyContactRelationship, setEmergencyContactRelationship] = useState(
    staff?.emergencyContactRelationship ?? '',
  );
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(
    staff?.emergencyContactPhone ?? '',
  );
  const [dateOfBirth, setDateOfBirth] = useState(staff?.dateOfBirth ?? '');
  const [gender, setGender] = useState<string>(staff?.gender ?? '');
  const [personalEmail, setPersonalEmail] = useState(staff?.personalEmail ?? '');
  const [nationalIdNumber, setNationalIdNumber] = useState(staff?.nationalIdNumber ?? '');
  const [residentialAddress, setResidentialAddress] = useState(staff?.residentialAddress ?? '');
  const [createLogin, setCreateLogin] = useState(false);
  const [pendingPhotoFile, setPendingPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [removeExistingPhoto, setRemoveExistingPhoto] = useState(false);

  const [managerOptions, setManagerOptions] = useState<StaffManagerSummary[]>(() =>
    initialManagerOptions ? [...initialManagerOptions] : [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveBranchId = branchId || staff?.branchId || selectableBranches[0]?.id || '';
  const isTransferringBranch = isBranchTransferSelection(staff, branchId);
  const canCreateLoginForBranch = Boolean(
    !isEdit &&
      effectiveBranchId &&
      hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, effectiveBranchId),
  );
  const canWriteUsersForEditedStaff = Boolean(
    isEdit &&
      staff &&
      hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, staff.branchId),
  );
  const canManageSensitive = Boolean(
    effectiveBranchId &&
      hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_SENSITIVE_READ, effectiveBranchId) &&
      (!isEdit ||
        !staff ||
        (staff.canReadSensitive &&
          hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_SENSITIVE_READ, staff.branchId))),
  );
  const canReadStaffList = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);

  useEffect(() => {
    if (!open) return;
    setBranchId(initialBranchId ?? staff?.branchId ?? selectableBranches[0]?.id ?? '');
    setEmployeeCode(staff?.employeeCode ?? '');
    setFirstName(staff?.firstName ?? '');
    setMiddleName(staff?.middleName ?? '');
    setLastName(staff?.lastName ?? '');
    setJobTitle(staff?.jobTitle ?? '');
    setDepartment(staff?.department ?? '');
    setEmploymentType(staff?.employmentType ?? '');
    setManagerStaffId(staff?.managerStaffId ?? '');
    setHireDate(staff?.hireDate ?? '');
    setProbationEndDate(staff?.probationEndDate ?? '');
    setEmail(staff?.email ?? '');
    setPhone(staff?.phone ?? '');
    setEmergencyContactName(staff?.emergencyContactName ?? '');
    setEmergencyContactRelationship(staff?.emergencyContactRelationship ?? '');
    setEmergencyContactPhone(staff?.emergencyContactPhone ?? '');
    setDateOfBirth(staff?.dateOfBirth ?? '');
    setGender(staff?.gender ?? '');
    setPersonalEmail(staff?.personalEmail ?? '');
    setNationalIdNumber(staff?.nationalIdNumber ?? '');
    setResidentialAddress(staff?.residentialAddress ?? '');
    setCreateLogin(false);
    setPendingPhotoFile(null);
    setRemoveExistingPhoto(false);
    setError(null);
    setBusy(false);
  }, [open, staff, selectableBranches, initialBranchId]);

  useEffect(() => {
    if (!pendingPhotoFile) {
      setPhotoPreviewUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(pendingPhotoFile);
    setPhotoPreviewUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [pendingPhotoFile]);

  useEffect(() => {
    if (!open || !canReadStaffList || initialManagerOptions !== undefined) return;
    const controller = new AbortController();
    fetchStaffList({ isActive: true, page: 1, pageSize: 100 }, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setManagerOptions(
          res.items.map((item) => ({
            id: item.id,
            employeeCode: item.employeeCode,
            firstName: item.firstName,
            lastName: item.lastName,
            jobTitle: item.jobTitle,
            isActive: item.isActive,
            canView: true,
          })),
        );
      })
      .catch(() => {
        // Keep current manager option available if directory load fails.
      });
    return () => controller.abort();
  }, [open, canReadStaffList, initialManagerOptions]);

  const managerSelectOptions = useMemo(() => {
    const filtered = managerOptions.filter((candidate) => candidate.id !== staff?.id);
    const list: StaffManagerSummary[] = [...filtered];
    if (staff?.manager && !list.some((item) => item.id === staff.manager!.id)) {
      list.unshift(staff.manager);
    }
    return [
      { value: '', label: 'None' },
      ...list.map((candidate) => ({
        value: candidate.id,
        label: `${candidate.firstName} ${candidate.lastName} (${candidate.employeeCode}) — ${candidate.jobTitle}${candidate.isActive ? '' : ' [Inactive]'}`,
      })),
    ];
  }, [managerOptions, staff]);

  useEffect(() => {
    if (!canCreateLoginForBranch && createLogin) {
      setCreateLogin(false);
    }
  }, [canCreateLoginForBranch, createLogin]);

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
    const normalizedMiddleName = middleName.trim();
    const normalizedLastName = lastName.trim();
    const normalizedJobTitle = jobTitle.trim();
    const normalizedDepartment = department.trim();
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedPhone = phone.trim();
    const normalizedHireDate = hireDate.trim();
    const normalizedProbationEndDate = probationEndDate.trim();
    const normalizedEmergencyName = emergencyContactName.trim();
    const normalizedEmergencyRelationship = emergencyContactRelationship.trim();
    const normalizedEmergencyPhone = emergencyContactPhone.trim();
    const normalizedDob = dateOfBirth.trim();
    const normalizedPersonalEmail = personalEmail.trim().toLowerCase();
    const normalizedNationalId = nationalIdNumber.trim();
    const normalizedAddress = residentialAddress.trim();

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
    if (
      normalizedHireDate.length > 0 &&
      normalizedProbationEndDate.length > 0 &&
      normalizedProbationEndDate < normalizedHireDate
    ) {
      setError('Probation end date cannot be earlier than hire date.');
      return;
    }
    const hasAnyEmergency =
      normalizedEmergencyName.length > 0 ||
      normalizedEmergencyRelationship.length > 0 ||
      normalizedEmergencyPhone.length > 0;
    if (hasAnyEmergency && (!normalizedEmergencyName || !normalizedEmergencyPhone)) {
      setError(
        'Enter both emergency contact name and phone number, or leave all emergency contact fields blank.',
      );
      return;
    }
    if (canManageSensitive && normalizedDob.length > 0) {
      const todayUtc = new Date().toISOString().slice(0, 10);
      if (normalizedDob > todayUtc) {
        setError('Date of birth cannot be in the future.');
        return;
      }
    }
    const shouldCreateLogin = !isEdit && canCreateLoginForBranch && createLogin;
    if (shouldCreateLogin && normalizedEmail.length === 0) {
      setError('Work email is required when creating a login.');
      return;
    }

    setBusy(true);
    try {
      const basePayload = {
        branchId,
        employeeCode: normalizedCode,
        firstName: normalizedFirstName,
        middleName: normalizedMiddleName.length > 0 ? normalizedMiddleName : null,
        lastName: normalizedLastName,
        jobTitle: normalizedJobTitle,
        department: normalizedDepartment.length > 0 ? normalizedDepartment : null,
        employmentType:
          employmentType.length > 0 ? (employmentType as EmploymentType) : null,
        email: normalizedEmail.length > 0 ? normalizedEmail : null,
        phone: normalizedPhone.length > 0 ? normalizedPhone : null,
        hireDate: normalizedHireDate.length > 0 ? normalizedHireDate : null,
        probationEndDate:
          normalizedProbationEndDate.length > 0 ? normalizedProbationEndDate : null,
        emergencyContactName:
          normalizedEmergencyName.length > 0 ? normalizedEmergencyName : null,
        emergencyContactRelationship:
          normalizedEmergencyRelationship.length > 0 ? normalizedEmergencyRelationship : null,
        emergencyContactPhone:
          normalizedEmergencyPhone.length > 0 ? normalizedEmergencyPhone : null,
      };

      // Only include sensitive personal fields when caller holds `hr.staff.sensitive.read`
      // so operational HR writers never accidentally overwrite or trigger 403 on sensitive fields.
      const sensitivePayload = canManageSensitive
        ? {
            dateOfBirth: normalizedDob.length > 0 ? normalizedDob : null,
            gender: gender.length > 0 ? (gender as StaffGender) : null,
            personalEmail: normalizedPersonalEmail.length > 0 ? normalizedPersonalEmail : null,
            nationalIdNumber: normalizedNationalId.length > 0 ? normalizedNationalId : null,
            residentialAddress: normalizedAddress.length > 0 ? normalizedAddress : null,
          }
        : {};

      let saved: CreateStaffResponse = isEdit
        ? await updateStaff(staff.id, {
            ...basePayload,
            // Omit `managerStaffId` when unchanged so edits to unrelated fields succeed
            // even when an existing manager is inactive or in another branch.
            ...buildUpdateStaffManagerField(staff.managerStaffId, managerStaffId),
            ...sensitivePayload,
          })
        : await createStaff({
            ...basePayload,
            managerStaffId: managerStaffId.length > 0 ? managerStaffId : null,
            ...sensitivePayload,
            createLogin: shouldCreateLogin,
          });

      let photoWarning: string | null = null;
      if (pendingPhotoFile) {
        try {
          const uploaded = await uploadStaffPhoto(saved.id, pendingPhotoFile);
          saved = {
            ...saved,
            photoVersion: uploaded.photoVersion,
            updatedAt: uploaded.updatedAt,
          };
        } catch (photoErr: unknown) {
          photoWarning = `Staff record was saved, but the profile photo could not be uploaded (${formatAuthError(photoErr, 'upload failed')}). You can retry on their profile.`;
        }
      } else if (isEdit && removeExistingPhoto && staff.photoVersion) {
        try {
          await deleteStaffPhoto(saved.id);
          saved = {
            ...saved,
            photoVersion: null,
          };
        } catch (photoErr: unknown) {
          photoWarning = `Staff details were saved, but the existing profile photo could not be removed (${formatAuthError(photoErr, 'removal failed')}).`;
        }
      }

      onSaved(saved, photoWarning ? { photoWarning } : undefined);
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not save staff record.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="app-dialog app-dialog--xl t-modal" aria-labelledby={titleId}>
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
            <h2 id={titleId}>
              {isEdit ? `Edit staff: ${staff.firstName} ${staff.lastName}` : 'Add staff member'}
            </h2>
            <p className="app-dialog-desc">
              {isEdit
                ? 'Update staff profile or transfer to another active branch where you hold write access.'
                : 'Create a clinic staff profile. Optional personal details can be filled now or added later.'}
            </p>
          </div>
        </div>

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form onSubmit={handleSubmit} aria-labelledby={titleId}>
          <fieldset className="form-section">
            <legend className="form-section-legend">Profile photo (optional)</legend>
            <StaffPhotoPicker
              staffId={staff?.id}
              currentPhotoVersion={staff?.photoVersion ?? null}
              previewUrl={photoPreviewUrl}
              selectedFileName={pendingPhotoFile?.name ?? null}
              removedExisting={removeExistingPhoto}
              firstName={firstName || staff?.firstName || ''}
              lastName={lastName || staff?.lastName || ''}
              disabled={busy}
              onSelectFile={(file) => {
                setPendingPhotoFile(file);
                setRemoveExistingPhoto(false);
              }}
              onClearOrRemove={() => {
                if (pendingPhotoFile) {
                  setPendingPhotoFile(null);
                } else if (staff?.photoVersion) {
                  setRemoveExistingPhoto(true);
                }
              }}
            />
          </fieldset>

          <fieldset className="form-section">
            <legend className="form-section-legend">Identity &amp; branch</legend>

            <div className="form-row-2">
              <FloatingSelectField
                id={branchIdField}
                name="branchId"
                label="Home branch"
                value={branchId}
                onChange={(val) => setBranchId(val)}
                required
                autoFocus
                hint={
                  isEdit
                    ? 'Moving a staff member requires staff write access at both branches. Role assignments do not move automatically.'
                    : undefined
                }
                options={
                  selectableBranches.length === 0
                    ? [{ value: '', label: 'No active branches available', disabled: true }]
                    : selectableBranches.map((branch) => ({
                        value: branch.id,
                        label: `${branch.name} (${branch.code})`,
                      }))
                }
              />

              <FloatingField
                id={codeId}
                name="employeeCode"
                type="text"
                label="Employee code"
                code
                value={employeeCode}
                onChange={(val) => setEmployeeCode(val)}
                minLength={2}
                maxLength={32}
                pattern={'[A-Za-z0-9_\\-]+'}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                required
              />
            </div>

            {isTransferringBranch ? (
              <AlertBanner kind="info">{BRANCH_TRANSFER_ROLES_NOTICE}</AlertBanner>
            ) : null}

            <div className="form-row-2">
              <FloatingField
                id={firstNameId}
                name="firstName"
                type="text"
                label="First name"
                value={firstName}
                onChange={(val) => setFirstName(val)}
                maxLength={100}
                autoComplete="given-name"
                required
              />

              <FloatingField
                id={middleNameId}
                name="middleName"
                type="text"
                label="Middle name (optional)"
                value={middleName}
                onChange={(val) => setMiddleName(val)}
                maxLength={100}
                autoComplete="additional-name"
              />
            </div>

            <FloatingField
              id={lastNameId}
              name="lastName"
              type="text"
              label="Last name"
              value={lastName}
              onChange={(val) => setLastName(val)}
              maxLength={100}
              autoComplete="family-name"
              required
            />
          </fieldset>

          <fieldset className="form-section">
            <legend className="form-section-legend">Employment</legend>

            <div className="form-row-2">
              <FloatingField
                id={jobTitleId}
                name="jobTitle"
                type="text"
                label="Job title"
                value={jobTitle}
                onChange={(val) => setJobTitle(val)}
                maxLength={120}
                autoComplete="organization-title"
                required
              />

              <FloatingField
                id={departmentId}
                name="department"
                type="text"
                label="Department (optional)"
                value={department}
                onChange={(val) => setDepartment(val)}
                maxLength={120}
              />
            </div>

            <div className="form-row-2">
              <FloatingSelectField
                id={employmentTypeId}
                name="employmentType"
                label="Employment type (optional)"
                value={employmentType}
                onChange={setEmploymentType}
                options={EMPLOYMENT_TYPE_OPTIONS}
              />

              <FloatingSelectField
                id={managerStaffIdField}
                name="managerStaffId"
                label="Reporting manager (optional)"
                value={managerStaffId}
                onChange={setManagerStaffId}
                options={managerSelectOptions}
              />
            </div>

            <div className="form-row-2">
              <FloatingField
                id={hireDateId}
                name="hireDate"
                type="date"
                label="Hire date (optional)"
                value={hireDate}
                onChange={(val) => setHireDate(val)}
              />

              <FloatingField
                id={probationEndDateId}
                name="probationEndDate"
                type="date"
                label="Probation end date (optional)"
                value={probationEndDate}
                onChange={(val) => setProbationEndDate(val)}
              />
            </div>
          </fieldset>

          <fieldset className="form-section">
            <legend className="form-section-legend">Work contact</legend>

            <div className="form-row-2">
              <FloatingField
                id={emailId}
                name="email"
                type="email"
                label={!isEdit && createLogin ? 'Work email' : 'Work email (optional)'}
                value={email}
                onChange={(val) => setEmail(val)}
                maxLength={254}
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required={!isEdit && createLogin}
                hint={
                  isEdit && staff?.loginStatus.state === 'invited'
                    ? canWriteUsersForEditedStaff
                      ? 'Pending invite: changing this email also updates their login email and voids the old invite link.'
                      : 'Changing this email requires auth.users.write because a login invite is pending.'
                    : isEdit && staff?.loginStatus.state === 'active'
                      ? 'Password already set: editing staff email will never change their login email.'
                      : undefined
                }
              />

              <FloatingField
                id={phoneId}
                name="phone"
                type="tel"
                label="Phone (optional)"
                value={phone}
                onChange={(val) => setPhone(val)}
                maxLength={40}
                autoComplete="tel"
              />
            </div>
          </fieldset>

          <fieldset className="form-section">
            <legend className="form-section-legend">Emergency contact / next of kin (optional)</legend>

            <div className="form-row-2">
              <FloatingField
                id={emergencyNameId}
                name="emergencyContactName"
                type="text"
                label="Contact name"
                value={emergencyContactName}
                onChange={(val) => setEmergencyContactName(val)}
                maxLength={120}
              />

              <FloatingField
                id={emergencyRelationshipId}
                name="emergencyContactRelationship"
                type="text"
                label="Relationship (optional)"
                value={emergencyContactRelationship}
                onChange={(val) => setEmergencyContactRelationship(val)}
                maxLength={80}
              />
            </div>

            <FloatingField
              id={emergencyPhoneId}
              name="emergencyContactPhone"
              type="tel"
              label="Contact phone"
              value={emergencyContactPhone}
              onChange={(val) => setEmergencyContactPhone(val)}
              maxLength={40}
              hint="If setting an emergency contact, provide both contact name and phone number."
            />
          </fieldset>

          {canManageSensitive ? (
            <fieldset className="form-section">
              <legend className="form-section-legend">
                Sensitive personal details (restricted)
              </legend>

              <div className="form-row-2">
                <FloatingField
                  id={dobId}
                  name="dateOfBirth"
                  type="date"
                  label="Date of birth (optional)"
                  value={dateOfBirth}
                  onChange={(val) => setDateOfBirth(val)}
                  autoComplete="bday"
                />

                <FloatingSelectField
                  id={genderId}
                  name="gender"
                  label="Gender (optional)"
                  value={gender}
                  onChange={setGender}
                  options={GENDER_OPTIONS}
                />
              </div>

              <div className="form-row-2">
                <FloatingField
                  id={personalEmailId}
                  name="personalEmail"
                  type="email"
                  label="Personal email (optional)"
                  value={personalEmail}
                  onChange={(val) => setPersonalEmail(val)}
                  maxLength={254}
                  autoComplete="email"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  hint="Never used for system login."
                />

                <FloatingField
                  id={nationalIdField}
                  name="nationalIdNumber"
                  type="text"
                  label="National ID number (optional)"
                  code
                  value={nationalIdNumber}
                  onChange={(val) => setNationalIdNumber(val)}
                  maxLength={64}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>

              <FloatingTextareaField
                id={addressId}
                name="residentialAddress"
                label="Residential address (optional)"
                value={residentialAddress}
                onChange={(val) => setResidentialAddress(val)}
                rows={2}
                maxLength={500}
                autoComplete="street-address"
              />
            </fieldset>
          ) : null}

          {!isEdit && canCreateLoginForBranch ? (
            <div className="toggle-field-card">
              <div className="toggle-field-text">
                <span id={createLoginLabelId} className="toggle-field-label">
                  Create login and send invite email
                </span>
                <p id={createLoginDescId} className="field-hint">
                  Off by default. Sends a single-use 72-hour password setup link to the work email
                  above. Never attaches to an existing user account.
                </p>
              </div>
              <ToggleSwitch
                checked={createLogin}
                onChange={setCreateLogin}
                ariaLabelledBy={createLoginLabelId}
                ariaDescribedBy={createLoginDescId}
                disabled={busy}
              />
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
