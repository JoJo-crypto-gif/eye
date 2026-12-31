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
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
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

export type StaffFormStepId = 'identity' | 'employment' | 'contact' | 'personal';

export type StaffFormStepDef = {
  id: StaffFormStepId;
  label: string;
  shortLabel: string;
};

export type StaffFormValidationValues = {
  branchId: string;
  employeeCode: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  hireDate: string;
  probationEndDate: string;
  email: string;
  emergencyContactName: string;
  emergencyContactRelationship: string;
  emergencyContactPhone: string;
  dateOfBirth: string;
  personalEmail?: string;
  createLogin: boolean;
};

export type StaffFormValidationOptions = {
  isEdit: boolean;
  canCreateLoginForBranch: boolean;
  canManageSensitive: boolean;
  todayUtc?: string;
};

const EMPLOYEE_CODE_REGEX = /^[A-Za-z0-9_-]+$/;
const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const BASE_STAFF_FORM_STEPS: ReadonlyArray<StaffFormStepDef> = [
  { id: 'identity', label: 'Identity & photo', shortLabel: 'Identity' },
  { id: 'employment', label: 'Employment', shortLabel: 'Employment' },
  { id: 'contact', label: 'Contact & login', shortLabel: 'Contact' },
];

const PERSONAL_STAFF_FORM_STEP: StaffFormStepDef = {
  id: 'personal',
  label: 'Personal (Restricted)',
  shortLabel: 'Personal',
};

export function getStaffFormSteps(canManageSensitive: boolean): ReadonlyArray<StaffFormStepDef> {
  return canManageSensitive
    ? [...BASE_STAFF_FORM_STEPS, PERSONAL_STAFF_FORM_STEP]
    : BASE_STAFF_FORM_STEPS;
}

export function validateStaffFormStep(
  stepId: StaffFormStepId,
  values: StaffFormValidationValues,
  options: StaffFormValidationOptions,
): string | null {
  if (stepId === 'identity') {
    const normalizedCode = values.employeeCode.trim().toUpperCase();
    const normalizedFirstName = values.firstName.trim();
    const normalizedLastName = values.lastName.trim();
    const normalizedJobTitle = values.jobTitle.trim();

    if (!values.branchId) {
      return 'Select an active home branch.';
    }
    if (normalizedCode.length < 2) {
      return 'Employee code must be at least 2 characters.';
    }
    if (!EMPLOYEE_CODE_REGEX.test(normalizedCode)) {
      return 'Employee code can only contain letters, numbers, hyphens, and underscores.';
    }
    if (!normalizedFirstName || !normalizedLastName) {
      return 'First name and last name are required.';
    }
    if (!normalizedJobTitle) {
      return 'Job title is required.';
    }
    return null;
  }

  if (stepId === 'employment') {
    const normalizedHireDate = values.hireDate.trim();
    const normalizedProbationEndDate = values.probationEndDate.trim();
    if (
      normalizedHireDate.length > 0 &&
      normalizedProbationEndDate.length > 0 &&
      normalizedProbationEndDate < normalizedHireDate
    ) {
      return 'Probation end date cannot be earlier than hire date.';
    }
    return null;
  }

  if (stepId === 'contact') {
    const normalizedEmail = values.email.trim().toLowerCase();
    const normalizedEmergencyName = values.emergencyContactName.trim();
    const normalizedEmergencyRelationship = values.emergencyContactRelationship.trim();
    const normalizedEmergencyPhone = values.emergencyContactPhone.trim();

    const shouldCreateLogin =
      !options.isEdit && options.canCreateLoginForBranch && values.createLogin;
    if (shouldCreateLogin && normalizedEmail.length === 0) {
      return 'Work email is required when creating a login.';
    }
    if (normalizedEmail.length > 0 && !BASIC_EMAIL_REGEX.test(normalizedEmail)) {
      return 'Enter a valid work email address.';
    }
    const hasAnyEmergency =
      normalizedEmergencyName.length > 0 ||
      normalizedEmergencyRelationship.length > 0 ||
      normalizedEmergencyPhone.length > 0;
    if (hasAnyEmergency && (!normalizedEmergencyName || !normalizedEmergencyPhone)) {
      return 'Enter both emergency contact name and phone number, or leave all emergency contact fields blank.';
    }
    return null;
  }

  if (stepId === 'personal' && options.canManageSensitive) {
    const normalizedDob = values.dateOfBirth.trim();
    const normalizedPersonalEmail = (values.personalEmail ?? '').trim().toLowerCase();
    if (normalizedDob.length > 0) {
      const todayUtc = options.todayUtc ?? new Date().toISOString().slice(0, 10);
      if (normalizedDob > todayUtc) {
        return 'Date of birth cannot be in the future.';
      }
    }
    if (normalizedPersonalEmail.length > 0 && !BASIC_EMAIL_REGEX.test(normalizedPersonalEmail)) {
      return 'Enter a valid personal email address.';
    }
  }

  return null;
}

export function validateStaffFormStepsBefore(
  steps: ReadonlyArray<StaffFormStepDef>,
  targetIndex: number,
  values: StaffFormValidationValues,
  options: StaffFormValidationOptions,
): { stepIndex: number; stepId: StaffFormStepId; message: string } | null {
  const limit = Math.min(targetIndex, steps.length);
  for (let i = 0; i < limit; i += 1) {
    const step = steps[i]!;
    const message = validateStaffFormStep(step.id, values, options);
    if (message) {
      return { stepIndex: i, stepId: step.id, message };
    }
  }
  return null;
}

export function validateAllStaffFormSteps(
  values: StaffFormValidationValues,
  options: StaffFormValidationOptions,
): { stepId: StaffFormStepId; message: string } | null {
  for (const step of getStaffFormSteps(options.canManageSensitive)) {
    const message = validateStaffFormStep(step.id, values, options);
    if (message) {
      return { stepId: step.id, message };
    }
  }
  return null;
}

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
  /** Optional initial active step/tab (used by render tests and previews). */
  initialStep?: StaffFormStepId;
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
 * - Create mode uses a guided 3- or 4-step stepper with animated connecting lines.
 * - Edit mode uses freely clickable WAI-ARIA section tabs (`tablist` / `tab` / `tabpanel`).
 * Uses Transitions.dev `.t-modal`, stepper progress, and `51-file-dropzone`.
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
  initialStep,
}: StaffFormDialogProps) {
  const isEdit = staff !== null;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const dialogBodyRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const prevOpenRef = useRef(false);
  const prevStaffIdRef = useRef<string | null>(staff?.id ?? null);
  const titleId = useId();
  const stepNavPrefix = useId();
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

  const steps = useMemo(() => getStaffFormSteps(canManageSensitive), [canManageSensitive]);

  const resolveInitialStepIndex = (
    targetStep: StaffFormStepId | undefined,
    availableSteps: ReadonlyArray<StaffFormStepDef>,
  ): number => {
    if (!targetStep) return 0;
    const found = availableSteps.findIndex((step) => step.id === targetStep);
    return found >= 0 ? found : 0;
  };

  const [activeStepIndex, setActiveStepIndex] = useState(() =>
    resolveInitialStepIndex(initialStep, steps),
  );
  const [stepDir, setStepDir] = useState<'next' | 'prev'>('next');
  const [hasNavigated, setHasNavigated] = useState(false);
  const [formSessionKey, setFormSessionKey] = useState(0);

  const safeStepIndex = Math.min(activeStepIndex, steps.length - 1);
  const activeStep = steps[safeStepIndex] ?? steps[0]!;
  const isLastStep = safeStepIndex === steps.length - 1;

  // Clamp active step if changing Home branch toggles `canManageSensitive` off.
  useEffect(() => {
    if (activeStepIndex >= steps.length) {
      setStepDir('prev');
      setActiveStepIndex(steps.length - 1);
    }
  }, [activeStepIndex, steps.length]);

  useEffect(() => {
    const currentStaffId = staff?.id ?? null;
    if (!open) {
      prevOpenRef.current = false;
      prevStaffIdRef.current = currentStaffId;
      return;
    }
    const reopenedOrSwitchedStaff =
      !prevOpenRef.current || prevStaffIdRef.current !== currentStaffId;
    prevOpenRef.current = true;
    prevStaffIdRef.current = currentStaffId;
    if (reopenedOrSwitchedStaff) {
      setFormSessionKey((prev) => prev + 1);
    }

    const nextBranch = initialBranchId ?? staff?.branchId ?? selectableBranches[0]?.id ?? '';
    const nextCanSensitive = Boolean(
      nextBranch &&
        hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_SENSITIVE_READ, nextBranch) &&
        (!isEdit ||
          !staff ||
          (staff.canReadSensitive &&
            hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_SENSITIVE_READ, staff.branchId))),
    );
    setBranchId(nextBranch);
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
    setHasNavigated(false);
    setStepDir('next');
    setActiveStepIndex(resolveInitialStepIndex(initialStep, getStaffFormSteps(nextCanSensitive)));
    dialogBodyRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [open, staff, selectableBranches, initialBranchId, initialStep, isEdit, me]);

  // Reset scroll to top whenever the step changes or an error banner appears.
  useEffect(() => {
    if (!open || !hasNavigated) return;
    dialogBodyRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [open, safeStepIndex, hasNavigated]);

  useEffect(() => {
    if (!open || !error) return;
    dialogBodyRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [open, error]);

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

  const currentValidationValues: StaffFormValidationValues = {
    branchId,
    employeeCode,
    firstName,
    lastName,
    jobTitle,
    hireDate,
    probationEndDate,
    email,
    emergencyContactName,
    emergencyContactRelationship,
    emergencyContactPhone,
    dateOfBirth,
    personalEmail,
    createLogin,
  };

  const currentValidationOptions: StaffFormValidationOptions = {
    isEdit,
    canCreateLoginForBranch,
    canManageSensitive,
  };

  const isStep1Valid =
    validateStaffFormStep('identity', currentValidationValues, currentValidationOptions) === null;

  function goToStepIndex(nextIndex: number) {
    const clamped = Math.max(0, Math.min(nextIndex, steps.length - 1));
    if (clamped === safeStepIndex) return;
    setStepDir(clamped > safeStepIndex ? 'next' : 'prev');
    setHasNavigated(true);
    setActiveStepIndex(clamped);
  }

  function handleStepperClick(targetIndex: number) {
    if (busy || targetIndex === safeStepIndex) return;
    if (targetIndex < safeStepIndex) {
      setError(null);
      goToStepIndex(targetIndex);
      return;
    }
    const failure = validateStaffFormStepsBefore(
      steps,
      targetIndex,
      currentValidationValues,
      currentValidationOptions,
    );
    if (failure) {
      if (failure.stepIndex !== safeStepIndex) {
        goToStepIndex(failure.stepIndex);
      }
      setError(failure.message);
      return;
    }
    setError(null);
    goToStepIndex(targetIndex);
  }

  function handleEditTabSelect(targetIndex: number, moveFocus = false) {
    if (busy) return;
    setError(null);
    goToStepIndex(targetIndex);
    const tabEl = tabRefs.current[targetIndex];
    if (moveFocus) {
      tabEl?.focus();
    }
    tabEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function handleEditTabKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % steps.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + steps.length) % steps.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = steps.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      handleEditTabSelect(nextIndex, true);
    }
  }

  function handleBackStep() {
    if (busy || safeStepIndex <= 0) return;
    setError(null);
    goToStepIndex(safeStepIndex - 1);
  }

  function handleNextStep() {
    if (busy || isLastStep) return;
    const stepError = validateStaffFormStep(
      activeStep.id,
      currentValidationValues,
      currentValidationOptions,
    );
    if (stepError) {
      setError(stepError);
      return;
    }
    setError(null);
    goToStepIndex(safeStepIndex + 1);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    // In Create mode on steps 1..N-1, submitting (via Enter key or Next button) advances the step.
    if (!isEdit && !isLastStep) {
      handleNextStep();
      return;
    }

    setError(null);

    const validationFailure = validateAllStaffFormSteps(
      currentValidationValues,
      currentValidationOptions,
    );
    if (validationFailure) {
      const failingIndex = steps.findIndex((step) => step.id === validationFailure.stepId);
      if (failingIndex >= 0 && failingIndex !== safeStepIndex) {
        goToStepIndex(failingIndex);
      }
      setError(validationFailure.message);
      return;
    }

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
    const shouldCreateLogin = !isEdit && canCreateLoginForBranch && createLogin;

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

  const getTabId = (stepId: StaffFormStepId) => `${stepNavPrefix}-tab-${stepId}`;
  const getPanelId = (stepId: StaffFormStepId) => `${stepNavPrefix}-panel-${stepId}`;

  return (
    <dialog ref={dialogRef} className="app-dialog app-dialog--xl t-modal" aria-labelledby={titleId}>
      <div ref={dialogBodyRef} className="app-dialog-body">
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
                : 'Create a clinic staff profile step by step. Required details are on Step 1.'}
            </p>
          </div>
        </div>

        {isEdit ? (
          <div className="staff-section-tabs" role="tablist" aria-label="Staff profile sections">
            {steps.map((step, index) => {
              const selected = index === safeStepIndex;
              return (
                <button
                  key={step.id}
                  ref={(node) => {
                    tabRefs.current[index] = node;
                  }}
                  id={getTabId(step.id)}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={getPanelId(step.id)}
                  tabIndex={selected ? 0 : -1}
                  disabled={busy}
                  className="staff-section-tab t-focus-ring"
                  onClick={() => handleEditTabSelect(index)}
                  onKeyDown={(event) => handleEditTabKeyDown(event, index)}
                >
                  {step.shortLabel}
                </button>
              );
            })}
          </div>
        ) : (
          <nav className="staff-stepper-wrap" aria-label="Staff setup progress">
            <div className="staff-stepper-summary">
              <span className="staff-stepper-current-title">{activeStep.label}</span>
              <span className="staff-stepper-count">
                Step {safeStepIndex + 1} of {steps.length}
              </span>
            </div>

            <ol className="staff-stepper t-stepper" data-dir={stepDir}>
              {steps.map((step, index) => {
                const state: 'complete' | 'current' | 'upcoming' =
                  index < safeStepIndex
                    ? 'complete'
                    : index === safeStepIndex
                      ? 'current'
                      : 'upcoming';
                const canJump =
                  !busy &&
                  (index < safeStepIndex || (index > safeStepIndex && isStep1Valid));
                return (
                  <li key={step.id} className="staff-stepper-item t-stepper-item" data-state={state}>
                    <div className="staff-stepper-row">
                      <button
                        type="button"
                        className="staff-stepper-btn t-focus-ring"
                        aria-current={state === 'current' ? 'step' : undefined}
                        aria-label={`Step ${index + 1}: ${step.label}${state === 'complete' ? ' (completed)' : ''}`}
                        disabled={!canJump && state !== 'current'}
                        onClick={() => handleStepperClick(index)}
                      >
                        <span className="staff-stepper-dot t-stepper-dot" aria-hidden="true">
                          {state === 'complete' ? (
                            <svg
                              className="t-stepper-check"
                              width="13"
                              height="13"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M3.25 8.5 6.5 11.75 12.75 4.75" />
                            </svg>
                          ) : (
                            index + 1
                          )}
                        </span>
                        <span className="staff-stepper-label">{step.shortLabel}</span>
                      </button>

                      <span className="staff-stepper-connector" aria-hidden="true">
                        <span className="t-stepper-connector-fill" />
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </nav>
        )}

        {error ? <AlertBanner kind="error">{error}</AlertBanner> : null}

        <form key={formSessionKey} onSubmit={handleSubmit} aria-labelledby={titleId} noValidate>
          {/* Step 1: Identity & photo */}
          <div
            id={getPanelId('identity')}
            role={isEdit ? 'tabpanel' : undefined}
            aria-labelledby={isEdit ? getTabId('identity') : undefined}
            hidden={activeStep.id !== 'identity'}
            data-dir={stepDir}
            data-animated={hasNavigated ? 'true' : undefined}
            className="staff-step-panel t-step-panel"
          >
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

            <fieldset className="form-section staff-step-subsection">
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

              <div className="form-row-2">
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
              </div>
            </fieldset>
          </div>

          {/* Step 2: Employment */}
          <div
            id={getPanelId('employment')}
            role={isEdit ? 'tabpanel' : undefined}
            aria-labelledby={isEdit ? getTabId('employment') : undefined}
            hidden={activeStep.id !== 'employment'}
            data-dir={stepDir}
            data-animated={hasNavigated ? 'true' : undefined}
            className="staff-step-panel t-step-panel"
          >
            <fieldset className="form-section">
              <legend className="form-section-legend">Employment details</legend>

              <div className="form-row-2">
                <FloatingField
                  id={departmentId}
                  name="department"
                  type="text"
                  label="Department (optional)"
                  value={department}
                  onChange={(val) => setDepartment(val)}
                  maxLength={120}
                />

                <FloatingSelectField
                  id={employmentTypeId}
                  name="employmentType"
                  label="Employment type (optional)"
                  value={employmentType}
                  onChange={setEmploymentType}
                  options={EMPLOYMENT_TYPE_OPTIONS}
                />
              </div>

              <FloatingSelectField
                id={managerStaffIdField}
                name="managerStaffId"
                label="Reporting manager (optional)"
                value={managerStaffId}
                onChange={setManagerStaffId}
                options={managerSelectOptions}
              />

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
          </div>

          {/* Step 3: Contact & login */}
          <div
            id={getPanelId('contact')}
            role={isEdit ? 'tabpanel' : undefined}
            aria-labelledby={isEdit ? getTabId('contact') : undefined}
            hidden={activeStep.id !== 'contact'}
            data-dir={stepDir}
            data-animated={hasNavigated ? 'true' : undefined}
            className="staff-step-panel t-step-panel"
          >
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
                  label="Work phone (optional)"
                  value={phone}
                  onChange={(val) => setPhone(val)}
                  maxLength={40}
                  autoComplete="tel"
                />
              </div>

              {!isEdit && canCreateLoginForBranch ? (
                <div className="toggle-field-card">
                  <div className="toggle-field-text">
                    <span id={createLoginLabelId} className="toggle-field-label">
                      Create login and send invite email
                    </span>
                    <p id={createLoginDescId} className="field-hint">
                      Off by default. Sends a single-use 72-hour password setup link to the work
                      email above. Never attaches to an existing user account.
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
            </fieldset>

            <fieldset className="form-section staff-step-subsection">
              <legend className="form-section-legend">
                Emergency contact / next of kin (optional)
              </legend>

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
          </div>

          {/* Step 4: Personal (Restricted — only rendered when caller holds hr.staff.sensitive.read) */}
          {canManageSensitive ? (
            <div
              id={getPanelId('personal')}
              role={isEdit ? 'tabpanel' : undefined}
              aria-labelledby={isEdit ? getTabId('personal') : undefined}
              hidden={activeStep.id !== 'personal'}
              data-dir={stepDir}
              data-animated={hasNavigated ? 'true' : undefined}
              className="staff-step-panel t-step-panel"
            >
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
            </div>
          ) : null}

          <div className="app-dialog-actions app-dialog-actions--split">
            <button
              type="button"
              className="btn btn--secondary btn--sm t-press t-focus-ring"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>

            <div className="app-dialog-actions-end">
              {!isEdit && safeStepIndex > 0 ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm t-press t-focus-ring"
                  onClick={handleBackStep}
                  disabled={busy}
                >
                  Back
                </button>
              ) : null}

              {!isEdit && !isLastStep ? (
                <button
                  key="step-next"
                  type="submit"
                  className="btn btn--primary btn--sm t-press t-focus-ring"
                  disabled={busy || selectableBranches.length === 0}
                >
                  Next
                </button>
              ) : (
                <button
                  key="step-submit"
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
              )}
            </div>
          </div>
        </form>
      </div>
    </dialog>
  );
}
