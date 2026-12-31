import {
  EMPLOYMENT_TYPE_LABELS,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  STAFF_GENDER_LABELS,
  STAFF_PHOTO_ALLOWED_MIME_TYPES,
  type AuthMeResponse,
  type ResetStaffLoginResponse,
  type StaffDetail,
  type StaffSummary,
} from '@eye-clinic/shared';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { fetchBranches } from '../../api/branches.js';
import {
  createStaffLogin,
  deleteStaffPhoto,
  fetchStaffById,
  resendStaffInvite,
  resetStaffLogin,
  uploadStaffPhoto,
} from '../../api/staff.js';
import { AlertBanner } from '../../components/AlertBanner.js';
import { FloatingField } from '../../components/FloatingField.js';
import { PageHeader } from '../../components/PageHeader.js';
import { Spinner } from '../../components/Spinner.js';
import { useToast } from '../../components/ToastProvider.js';
import { hasAnyPermission, hasPermissionForBranch, isGlobalAdminUser } from '../auth/access.js';
import { ReauthDialog } from '../auth/components/ReauthDialog.js';
import { formatAuthError, isReauthRequiredError } from '../auth/errors.js';
import { StaffRolesCard } from '../roles/StaffRolesCard.js';
import { StaffAvatar } from './StaffAvatar.js';
import { StaffFormDialog, type StaffBranchOption } from './StaffFormDialog.js';
import {
  DeactivateStaffDialog,
  ReactivateStaffDialog,
  ResetStaffLoginDialog,
} from './StaffLifecycleDialogs.js';
import { combineStaffWarnings, formatLoginStatusBadge } from './StaffPage.js';
import { validateStaffPhotoFile } from './StaffPhotoPicker.js';

export type StaffDetailPageProps = {
  me: AuthMeResponse;
  staffId: string;
  onNavigate: (path: string) => void;
  /** Optional initial staff record (used by render tests). */
  initialStaff?: StaffDetail;
  /** Optional initial writable branches (used by render tests). */
  initialBranches?: readonly StaffBranchOption[];
  /** Optional initial banner notice (used by render tests). */
  initialBanner?: { kind: 'success' | 'warn'; text: string } | null;
  /** Optional initial load error (used by render tests). */
  initialError?: string | null;
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function resolveStaffDetailEditFeedback(
  previousStaff: Pick<StaffSummary, 'branchId' | 'email' | 'loginStatus'>,
  saved: Pick<StaffSummary, 'branchId' | 'firstName' | 'lastName' | 'email' | 'loginStatus'>,
  photoWarning?: string | null,
): { kind: 'warn' | 'toast'; text: string } {
  const invitedEmailChanged =
    previousStaff.loginStatus.state === 'invited' && saved.email !== previousStaff.email;
  const transferred = saved.branchId !== previousStaff.branchId;
  const transferNote = transferred
    ? ' Role assignments do not move automatically — review their branch roles below.'
    : '';

  let editWarn: string | null = null;
  if (invitedEmailChanged) {
    editWarn = `Updated staff record and login email to ${saved.loginStatus.loginEmail ?? saved.email}. Any pending invite or reset links were voided — click Resend invite to email a fresh link.${transferNote}`;
  } else if (transferred) {
    editWarn = `Updated staff record for ${saved.firstName} ${saved.lastName}.${transferNote}`;
  }

  const combinedWarn = combineStaffWarnings(editWarn, photoWarning);
  if (combinedWarn) {
    return {
      kind: 'warn',
      text: combinedWarn,
    };
  }

  return {
    kind: 'toast',
    text: `Updated staff record for ${saved.firstName} ${saved.lastName}.`,
  };
}

export function applyResetStaffLoginFeedback(
  res: Pick<ResetStaffLoginResponse, 'inviteEmailSent' | 'inviteExpiresAt' | 'message' | 'warning'>,
  handlers: {
    setBanner: (banner: { kind: 'success' | 'warn'; text: string } | null) => void;
    toastSuccess: (message: string, durationMs?: number) => void;
  },
): void {
  if (res.inviteEmailSent) {
    handlers.setBanner(null);
    handlers.toastSuccess(
      `${res.message} Setup link valid until ${formatDateTime(res.inviteExpiresAt)}.`,
      6500,
    );
  } else {
    handlers.setBanner({
      kind: 'warn',
      text: res.warning ?? res.message,
    });
  }
}

export function StaffDetailPage({
  me,
  staffId,
  onNavigate,
  initialStaff,
  initialBranches,
  initialBanner = null,
  initialError = null,
}: StaffDetailPageProps) {
  const canReadStaff = hasAnyPermission(me, HR_PERMISSIONS.STAFF_READ);
  const canReadBranches = hasAnyPermission(me, PLATFORM_PERMISSIONS.BRANCHES_READ);

  const toast = useToast();
  const inviteEmailInputId = useId();
  const [rawRecord, setRecord] = useState<StaffDetail | null>(() =>
    initialStaff && initialStaff.id === staffId ? initialStaff : null,
  );
  // Structurally guarantee a stale staff profile from a previous route `staffId`
  // can never be rendered while loading or after a failed fetch.
  const record = rawRecord && rawRecord.id === staffId ? rawRecord : null;
  const [branches, setBranches] = useState<StaffBranchOption[]>(() =>
    initialBranches ? [...initialBranches] : [],
  );
  const [loading, setLoading] = useState(
    (initialStaff === undefined || initialStaff.id !== staffId) &&
      initialError === null &&
      canReadStaff,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [banner, setBanner] = useState<{ kind: 'success' | 'warn'; text: string } | null>(
    initialBanner,
  );
  const [editOpen, setEditOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [reactivateOpen, setReactivateOpen] = useState(false);
  const [resetLoginOpen, setResetLoginOpen] = useState(false);
  const [resetLoginBusy, setResetLoginBusy] = useState(false);
  const [resetLoginError, setResetLoginError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthenticatedUntil, setReauthenticatedUntil] = useState<string | null>(
    me.reauthenticatedUntil,
  );
  const pendingResetPayloadRef = useRef<{ email: string; reason?: string } | null>(null);
  const [rolesRefreshKey, setRolesRefreshKey] = useState(0);
  const [inviteEmailInput, setInviteEmailInput] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputId = useId();

  useEffect(() => {
    setReauthenticatedUntil(me.reauthenticatedUntil);
  }, [me.reauthenticatedUntil]);

  const loadRecord = useCallback(
    async (signal?: AbortSignal) => {
      if (!canReadStaff) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchStaffById(staffId, { signal });
        if (signal?.aborted) return;
        setRecord(res);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setRecord(null);
        setError(formatAuthError(err, 'Could not load staff details.'));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [canReadStaff, staffId],
  );

  useEffect(() => {
    if (!canReadStaff) return;
    // Clear any previously loaded staff record and transient UI state before fetching the new staffId.
    setRecord(null);
    setBanner(null);
    setError(null);
    setEditOpen(false);
    setDeactivateOpen(false);
    setReactivateOpen(false);
    setResetLoginOpen(false);
    const controller = new AbortController();
    void loadRecord(controller.signal);
    return () => controller.abort();
  }, [canReadStaff, loadRecord]);

  useEffect(() => {
    if (!canReadStaff || !canReadBranches || initialBranches !== undefined) return;
    const controller = new AbortController();
    fetchBranches({ page: 1, pageSize: 100 }, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setBranches(
          res.items.map((b) => ({
            id: b.id,
            code: b.code,
            name: b.name,
            isActive: b.isActive,
          })),
        );
      })
      .catch(() => {
        // Current staff branch remains selectable in edit dialog.
      });
    return () => controller.abort();
  }, [canReadStaff, canReadBranches, initialBranches]);

  const writableBranches = useMemo(
    () =>
      branches.filter(
        (branch) =>
          branch.isActive && hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_WRITE, branch.id),
      ),
    [branches, me],
  );

  if (!canReadStaff) {
    return (
      <div className="dashboard-stack">
        <PageHeader title="Staff details" description="Branch-scoped HR staff record." />
        <section className="security-card" aria-labelledby="staff-detail-denied-heading">
          <h2 id="staff-detail-denied-heading">Staff access required</h2>
          <p style={{ marginBlockStart: '0.5rem' }}>
            Your current roles do not include permission to view staff records.
          </p>
          <button
            type="button"
            className="btn btn--secondary btn--sm t-press t-focus-ring"
            onClick={() => onNavigate('/')}
          >
            Back to Dashboard
          </button>
        </section>
      </div>
    );
  }

  const isGlobalAdmin = isGlobalAdminUser(me);
  const isSelfRecord = record !== null && record.userId !== null && record.userId === me.user.id;

  const canEditRecord =
    record !== null &&
    record.isActive &&
    hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_WRITE, record.branchId);

  const canManageLogin =
    canEditRecord &&
    record !== null &&
    hasPermissionForBranch(me, PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, record.branchId);

  const canDeactivateRecord =
    record !== null &&
    record.isActive &&
    !isSelfRecord &&
    hasPermissionForBranch(me, HR_PERMISSIONS.STAFF_DEACTIVATE, record.branchId);

  const canReactivateRecord = record !== null && !record.isActive && isGlobalAdmin;

  const canResetLogin =
    record !== null &&
    isGlobalAdmin &&
    record.isActive &&
    record.userId !== null &&
    !isSelfRecord &&
    record.loginStatus.state !== 'disabled';

  const loginBadge = record ? formatLoginStatusBadge(record.loginStatus.state) : null;

  function hasFreshReauthWindow(): boolean {
    if (!reauthenticatedUntil) return false;
    const untilMs = Date.parse(reauthenticatedUntil);
    return Number.isFinite(untilMs) && untilMs > Date.now() + 5_000;
  }

  async function executeResetStaffLogin(payload: { email: string; reason?: string }) {
    if (!record) return;
    setResetLoginBusy(true);
    setResetLoginError(null);
    setError(null);
    try {
      const res = await resetStaffLogin(record.id, payload);
      setRecord(res.staff);
      setResetLoginOpen(false);
      pendingResetPayloadRef.current = null;
      applyResetStaffLoginFeedback(res, {
        setBanner,
        toastSuccess: toast.success,
      });
    } catch (err: unknown) {
      if (isReauthRequiredError(err)) {
        setReauthenticatedUntil(null);
        pendingResetPayloadRef.current = payload;
        setResetLoginOpen(false);
        setReauthOpen(true);
        return;
      }
      setResetLoginError(formatAuthError(err, 'Could not reset staff login.'));
    } finally {
      setResetLoginBusy(false);
    }
  }

  function handleResetLoginSubmit(payload: { email: string; reason?: string }) {
    if (hasFreshReauthWindow()) {
      void executeResetStaffLogin(payload);
    } else {
      pendingResetPayloadRef.current = payload;
      setResetLoginOpen(false);
      setReauthOpen(true);
    }
  }

  async function handleReauthSuccess(nextUntil: string) {
    setReauthenticatedUntil(nextUntil);
    setReauthOpen(false);
    const pending = pendingResetPayloadRef.current;
    if (pending) {
      setResetLoginOpen(true);
      await executeResetStaffLogin(pending);
    }
  }

  async function handleCreateLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record) return;
    setError(null);
    setBanner(null);

    const emailToUse = record.email ?? inviteEmailInput.trim().toLowerCase();
    if (!emailToUse) {
      setError('Enter a work email address before creating a login.');
      return;
    }

    setInviteBusy(true);
    try {
      const res = await createStaffLogin(
        record.id,
        record.email ? {} : { email: emailToUse },
      );
      setRecord(res.staff);
      setInviteEmailInput('');
      if (res.inviteEmailSent) {
        toast.success(
          `${res.message} Setup link sent to ${res.staff.loginStatus.loginEmail ?? emailToUse} (valid until ${formatDateTime(res.inviteExpiresAt)}).`,
          6500,
        );
      } else {
        setBanner({
          kind: 'warn',
          text: res.warning ?? res.message,
        });
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not create login and send invite.'));
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleResendInvite() {
    if (!record) return;
    setError(null);
    setBanner(null);
    setInviteBusy(true);
    try {
      const res = await resendStaffInvite(record.id);
      setRecord(res.staff);
      if (res.inviteEmailSent) {
        toast.success(
          `${res.message} Sent to ${res.staff.loginStatus.loginEmail ?? 'staff email'} (valid until ${formatDateTime(res.inviteExpiresAt)}).`,
          6500,
        );
      } else {
        setBanner({
          kind: 'warn',
          text: res.warning ?? res.message,
        });
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not resend invite email.'));
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleDirectPhotoSelect(file: File | undefined) {
    if (!record || !file) return;
    const validationError = validateStaffPhotoFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setBanner(null);
    setPhotoBusy(true);
    try {
      const saved = await uploadStaffPhoto(record.id, file);
      setRecord((prev) =>
        prev
          ? { ...prev, photoVersion: saved.photoVersion, updatedAt: saved.updatedAt }
          : prev,
      );
      toast.success('Profile photo updated.');
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not upload profile photo.'));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleDirectPhotoRemove() {
    if (!record || !record.photoVersion) return;
    setError(null);
    setBanner(null);
    setPhotoBusy(true);
    try {
      await deleteStaffPhoto(record.id);
      setRecord((prev) => (prev ? { ...prev, photoVersion: null } : prev));
      toast.success('Profile photo removed.');
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not remove profile photo.'));
    } finally {
      setPhotoBusy(false);
    }
  }

  return (
    <div className="dashboard-stack">
      <div className="detail-breadcrumb">
        <button
          type="button"
          className="btn btn--secondary btn--sm t-press t-focus-ring"
          onClick={() => onNavigate('/staff')}
        >
          ← Back to Staff
        </button>
      </div>

      {banner ? (
        <AlertBanner kind={banner.kind} onDismiss={() => setBanner(null)}>
          {banner.text}
        </AlertBanner>
      ) : null}

      {error ? (
        <AlertBanner kind="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      ) : null}

      {loading && !record ? (
        <section className="security-card" role="status" aria-live="polite" aria-label="Loading staff details">
          <div className="t-skel-skeleton is-pulsing skel-card-row">
            <span className="t-skel-bar" style={{ width: '40%' }} />
            <span className="t-skel-bar" style={{ width: '68%', height: '0.75rem' }} />
          </div>
        </section>
      ) : record ? (
        <>
          <PageHeader
            title={[record.firstName, record.middleName, record.lastName].filter(Boolean).join(' ')}
            description={`${record.jobTitle} · ${record.branchName} (${record.employeeCode})`}
            actions={
              <>
                {canEditRecord ? (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm t-press t-focus-ring"
                    onClick={() => {
                      setBanner(null);
                      setEditOpen(true);
                    }}
                  >
                    Edit details
                  </button>
                ) : null}
                {canDeactivateRecord ? (
                  <button
                    type="button"
                    className="btn btn--danger btn--sm t-press t-focus-ring"
                    onClick={() => {
                      setBanner(null);
                      setDeactivateOpen(true);
                    }}
                  >
                    Deactivate staff
                  </button>
                ) : null}
                {canReactivateRecord ? (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm t-press t-focus-ring"
                    onClick={() => {
                      setBanner(null);
                      setReactivateOpen(true);
                    }}
                  >
                    Reactivate staff
                  </button>
                ) : null}
              </>
            }
          />

          <section className="security-card staff-detail-photo-card" aria-label="Profile photo">
            <div className="staff-detail-identity">
              <StaffAvatar
                staffId={record.id}
                photoVersion={record.photoVersion}
                firstName={record.firstName}
                lastName={record.lastName}
                size="lg"
                tone={
                  !record.isActive
                    ? 'inactive'
                    : record.loginStatus.state === 'active'
                      ? 'brand'
                      : 'default'
                }
              />
              <div className="staff-detail-identity-meta">
                <p className="staff-detail-identity-label">
                  {record.photoVersion ? 'Profile photo on file' : 'No profile photo uploaded'}
                </p>
                <p className="field-hint">
                  {canEditRecord
                    ? 'JPEG, PNG, or WebP up to 2 MB. Automatically cropped to 512×512 WebP with metadata stripped.'
                    : 'Staff profile photo (managed by authorized HR staff).'}
                </p>
                {canEditRecord ? (
                  <div className="btn-row" style={{ marginBlockStart: '0.5rem' }}>
                    <input
                      ref={photoInputRef}
                      id={photoInputId}
                      type="file"
                      accept={STAFF_PHOTO_ALLOWED_MIME_TYPES.join(',')}
                      className="visually-hidden"
                      tabIndex={-1}
                      aria-hidden="true"
                      disabled={photoBusy}
                      onChange={(event) => {
                        void handleDirectPhotoSelect(event.target.files?.[0]);
                        event.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm t-press t-focus-ring"
                      disabled={photoBusy}
                      aria-busy={photoBusy || undefined}
                      onClick={() => photoInputRef.current?.click()}
                    >
                      {photoBusy ? (
                        <>
                          <Spinner size={14} decorative />
                          <span>Updating…</span>
                        </>
                      ) : record.photoVersion ? (
                        'Change photo'
                      ) : (
                        'Upload photo'
                      )}
                    </button>
                    {record.photoVersion ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm t-press t-focus-ring"
                        disabled={photoBusy}
                        onClick={() => void handleDirectPhotoRemove()}
                      >
                        Remove photo
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          <div className="security-grid">
            <section className="security-card" aria-labelledby="staff-profile-heading">
              <div className="security-card-header">
                <h2 id="staff-profile-heading">Employment</h2>
                <span className="status-badge" data-state={record.isActive ? 'ok' : 'neutral'}>
                  {record.isActive ? 'Active' : 'Inactive'}
                </span>
              </div>

              <dl className="detail-dl">
                <div className="detail-dl-row">
                  <dt>Employee code</dt>
                  <dd>
                    <span className="code-pill tabular-nums">{record.employeeCode}</span>
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Home branch</dt>
                  <dd>
                    {record.branchName} <span className="field-hint">({record.branchCode})</span>
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Job title</dt>
                  <dd>{record.jobTitle}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Department</dt>
                  <dd>{record.department ?? <span className="muted-dash">—</span>}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Employment type</dt>
                  <dd>
                    {record.employmentType ? (
                      EMPLOYMENT_TYPE_LABELS[record.employmentType]
                    ) : (
                      <span className="muted-dash">—</span>
                    )}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Reporting manager</dt>
                  <dd>
                    {record.manager ? (
                      <>
                        {record.manager.canView ? (
                          <a
                            href={`/staff/${record.manager.id}`}
                            className="staff-manager-link t-focus-ring"
                            onClick={(event) => {
                              event.preventDefault();
                              onNavigate(`/staff/${record.manager!.id}`);
                            }}
                          >
                            {record.manager.firstName} {record.manager.lastName}
                          </a>
                        ) : (
                          <span>
                            {record.manager.firstName} {record.manager.lastName}
                          </span>
                        )}{' '}
                        <span className="field-hint">
                          ({record.manager.jobTitle}
                          {record.manager.isActive ? '' : ' · Inactive'})
                        </span>
                      </>
                    ) : (
                      <span className="muted-dash">—</span>
                    )}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Hire date</dt>
                  <dd className="tabular-nums">
                    {record.hireDate ?? <span className="muted-dash">—</span>}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Probation end date</dt>
                  <dd className="tabular-nums">
                    {record.probationEndDate ?? <span className="muted-dash">—</span>}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Created</dt>
                  <dd className="tabular-nums">{formatDateTime(record.createdAt)}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Last updated</dt>
                  <dd className="tabular-nums">{formatDateTime(record.updatedAt)}</dd>
                </div>
                {record.deactivatedAt ? (
                  <div className="detail-dl-row">
                    <dt>Deactivated</dt>
                    <dd className="tabular-nums">{formatDateTime(record.deactivatedAt)}</dd>
                  </div>
                ) : null}
              </dl>
            </section>

            <section className="security-card" aria-labelledby="staff-contact-heading">
              <div className="security-card-header">
                <h2 id="staff-contact-heading">Contact &amp; emergency contact</h2>
              </div>

              <dl className="detail-dl">
                <div className="detail-dl-row">
                  <dt>Work email</dt>
                  <dd>{record.email ?? <span className="muted-dash">—</span>}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Work phone</dt>
                  <dd className="tabular-nums">
                    {record.phone ?? <span className="muted-dash">—</span>}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Emergency contact</dt>
                  <dd>
                    {record.emergencyContactName ? (
                      <>
                        {record.emergencyContactName}
                        {record.emergencyContactRelationship ? (
                          <span className="field-hint">
                            {' '}
                            ({record.emergencyContactRelationship})
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="muted-dash">—</span>
                    )}
                  </dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Emergency phone</dt>
                  <dd className="tabular-nums">
                    {record.emergencyContactPhone ?? <span className="muted-dash">—</span>}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="security-card" aria-labelledby="staff-sensitive-heading">
              <div className="security-card-header">
                <h2 id="staff-sensitive-heading">Sensitive personal details</h2>
                <span
                  className="status-badge"
                  data-state={record.canReadSensitive ? 'info' : 'neutral'}
                >
                  {record.canReadSensitive ? 'Permitted' : 'Restricted'}
                </span>
              </div>

              {record.canReadSensitive ? (
                <dl className="detail-dl">
                  <div className="detail-dl-row">
                    <dt>Date of birth</dt>
                    <dd className="tabular-nums">
                      {record.dateOfBirth ?? <span className="muted-dash">—</span>}
                    </dd>
                  </div>
                  <div className="detail-dl-row">
                    <dt>Gender</dt>
                    <dd>
                      {record.gender ? (
                        STAFF_GENDER_LABELS[record.gender]
                      ) : (
                        <span className="muted-dash">—</span>
                      )}
                    </dd>
                  </div>
                  <div className="detail-dl-row">
                    <dt>Personal email</dt>
                    <dd>{record.personalEmail ?? <span className="muted-dash">—</span>}</dd>
                  </div>
                  <div className="detail-dl-row">
                    <dt>National ID</dt>
                    <dd className="tabular-nums">
                      {record.nationalIdNumber ? (
                        <span className="code-pill tabular-nums">{record.nationalIdNumber}</span>
                      ) : (
                        <span className="muted-dash">—</span>
                      )}
                    </dd>
                  </div>
                  <div className="detail-dl-row">
                    <dt>Residential address</dt>
                    <dd className="detail-dl-pre">
                      {record.residentialAddress ?? <span className="muted-dash">—</span>}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="field-hint">
                  Sensitive personal details (date of birth, gender, personal email, national ID,
                  and residential address) require the <code>hr.staff.sensitive.read</code>{' '}
                  permission for this branch.
                </p>
              )}
            </section>

            <section className="security-card" aria-labelledby="staff-login-heading">
              <div className="security-card-header">
                <h2 id="staff-login-heading">Login &amp; access status</h2>
                {loginBadge ? (
                  <span className="status-badge" data-state={loginBadge.badgeState}>
                    {loginBadge.label}
                  </span>
                ) : null}
              </div>

              <dl className="detail-dl">
                <div className="detail-dl-row">
                  <dt>Account status</dt>
                  <dd>{loginBadge?.label ?? 'No login'}</dd>
                </div>
                <div className="detail-dl-row">
                  <dt>Login email</dt>
                  <dd>{record.loginStatus.loginEmail ?? <span className="muted-dash">—</span>}</dd>
                </div>
              </dl>

              {canManageLogin && record.loginStatus.state === 'none' ? (
                <form className="login-action-panel" onSubmit={handleCreateLogin}>
                  {!record.email ? (
                    <FloatingField
                      id={inviteEmailInputId}
                      name="email"
                      type="email"
                      label="Work email for invite"
                      value={inviteEmailInput}
                      onChange={setInviteEmailInput}
                      maxLength={254}
                      autoComplete="email"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                    />
                  ) : (
                    <p className="field-hint">
                      Creates a new login account for <strong>{record.email}</strong> and emails a
                      single-use 72-hour password setup link.
                    </p>
                  )}
                  <div className="btn-row">
                    <button
                      type="submit"
                      className="btn btn--primary btn--sm t-press t-focus-ring"
                      disabled={inviteBusy}
                      aria-busy={inviteBusy || undefined}
                    >
                      {inviteBusy ? (
                        <>
                          <Spinner size={14} decorative />
                          <span>Sending invite…</span>
                        </>
                      ) : (
                        'Create login & send invite'
                      )}
                    </button>
                  </div>
                </form>
              ) : canManageLogin && record.loginStatus.state === 'invited' ? (
                <div className="login-action-panel">
                  <p className="field-hint">
                    This staff member has not set a password yet. Resending sends a fresh 72-hour
                    link and immediately voids any previous unused invite link.
                  </p>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm t-press t-focus-ring"
                      onClick={() => void handleResendInvite()}
                      disabled={inviteBusy}
                      aria-busy={inviteBusy || undefined}
                    >
                      {inviteBusy ? (
                        <>
                          <Spinner size={14} decorative />
                          <span>Resending…</span>
                        </>
                      ) : (
                        'Resend invite'
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="field-hint" style={{ marginBlockStart: '1rem' }}>
                  {record.isActive
                    ? record.loginStatus.state === 'active'
                      ? 'Password is set. Manage role assignments below.'
                      : 'Staff records and logins are separate. Creating logins requires user-write permission at this branch.'
                    : 'This staff record is inactive. Only a global Administrator can reactivate it.'}
                </p>
              )}

              {canResetLogin ? (
                <div className="login-action-panel">
                  <p className="field-hint">
                    <strong>Wrong recipient recovery (Admin):</strong> If this invite or login
                    reached the wrong person, replace the email, wipe password, MFA factors,
                    sessions, and pending links, and issue a fresh 72-hour setup invite.
                  </p>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn--danger btn--sm t-press t-focus-ring"
                      onClick={() => {
                        setResetLoginError(null);
                        setResetLoginOpen(true);
                      }}
                    >
                      Reset login &amp; change email
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          </div>

          {record.userId ? (
            <StaffRolesCard
              key={`${record.userId}-${rolesRefreshKey}`}
              me={me}
              staff={record}
              branches={branches}
            />
          ) : null}

          {canEditRecord ? (
            <StaffFormDialog
              open={editOpen}
              me={me}
              staff={record}
              writableBranches={writableBranches}
              onSaved={(saved, saveMeta) => {
                const feedback = resolveStaffDetailEditFeedback(
                  record,
                  saved,
                  saveMeta?.photoWarning,
                );
                setEditOpen(false);
                setRecord(saved);
                if (feedback.kind === 'warn') {
                  setBanner({ kind: 'warn', text: feedback.text });
                } else {
                  setBanner(null);
                  toast.success(feedback.text);
                }
              }}
              onCancel={() => setEditOpen(false)}
            />
          ) : null}

          {canDeactivateRecord ? (
            <DeactivateStaffDialog
              open={deactivateOpen}
              staff={record}
              onDeactivated={(res) => {
                setDeactivateOpen(false);
                setRecord(res.staff);
                setBanner(null);
                toast.success(res.message, 6000);
              }}
              onCancel={() => setDeactivateOpen(false)}
            />
          ) : null}

          {canReactivateRecord ? (
            <ReactivateStaffDialog
              open={reactivateOpen}
              staff={record}
              onReactivated={(res) => {
                setReactivateOpen(false);
                setRecord(res.staff);
                setRolesRefreshKey((prev) => prev + 1);
                setBanner({ kind: 'warn', text: res.message });
              }}
              onCancel={() => setReactivateOpen(false)}
            />
          ) : null}

          {canResetLogin ? (
            <>
              <ResetStaffLoginDialog
                open={resetLoginOpen}
                staff={record}
                busy={resetLoginBusy}
                error={resetLoginError}
                onSubmit={handleResetLoginSubmit}
                onCancel={() => {
                  pendingResetPayloadRef.current = null;
                  setResetLoginError(null);
                  setResetLoginOpen(false);
                }}
              />
              <ReauthDialog
                open={reauthOpen}
                mfa={me.mfa}
                reasonText="Confirm your identity before resetting another staff member’s login, password, and MFA."
                onSuccess={(until) => void handleReauthSuccess(until)}
                onCancel={() => {
                  pendingResetPayloadRef.current = null;
                  setReauthOpen(false);
                }}
              />
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
