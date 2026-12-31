import {
  ADMIN_ROLE_SLUG,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type StaffDetail,
  type StaffListResponse,
  type StaffSummary,
} from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  applyResetStaffLoginFeedback,
  resolveStaffDetailEditFeedback,
  StaffDetailPage,
} from './StaffDetailPage.js';
import {
  BRANCH_TRANSFER_ROLES_NOTICE,
  buildUpdateStaffManagerField,
  isBranchTransferSelection,
  StaffFormDialog,
} from './StaffFormDialog.js';
import {
  DeactivateStaffDialog,
  ReactivateStaffDialog,
  ResetStaffLoginDialog,
} from './StaffLifecycleDialogs.js';
import {
  combineStaffWarnings,
  getStaffInitials,
  resolveStaffEditFeedback,
  resolveStaffSaveFeedback,
  StaffPage,
} from './StaffPage.js';
import { validateStaffPhotoFile } from './StaffPhotoPicker.js';

const BRANCH_A = '01950000-0000-7000-8000-000000000101';
const BRANCH_B = '01950000-0000-7000-8000-000000000102';

const activeStaffRecord: StaffSummary = {
  id: '01950000-0000-7000-8000-000000000201',
  branchId: BRANCH_A,
  branchCode: 'MAIN',
  branchName: 'Main Eye Clinic',
  userId: null,
  employeeCode: 'EMP-001',
  firstName: 'Ada',
  middleName: 'Augusta',
  lastName: 'Lovelace',
  email: 'ada@clinic.example',
  phone: '+1 (555) 010-2001',
  jobTitle: 'Senior Optometrist',
  department: 'Clinical Optometry',
  employmentType: 'full_time',
  managerStaffId: null,
  manager: null,
  hireDate: '2026-01-15',
  probationEndDate: '2026-04-15',
  emergencyContactName: 'Charles Babbage',
  emergencyContactRelationship: 'Colleague',
  emergencyContactPhone: '+1 (555) 010-9999',
  photoVersion: 'a1b2c3d4e5f60718',
  isActive: true,
  deactivatedAt: null,
  loginStatus: { state: 'none', userId: null, loginEmail: null },
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

const activeStaffDetailPermitted: StaffDetail = {
  ...activeStaffRecord,
  canReadSensitive: true,
  dateOfBirth: '1990-05-12',
  gender: 'female',
  residentialAddress: '12 Vision Avenue, Accra',
  personalEmail: 'ada.personal@example.org',
  nationalIdNumber: 'GHA-123456789-0',
};

const activeStaffDetailRestricted: StaffDetail = {
  ...activeStaffRecord,
  canReadSensitive: false,
  dateOfBirth: null,
  gender: null,
  residentialAddress: null,
  personalEmail: null,
  nationalIdNumber: null,
};

const inactiveStaffRecord: StaffSummary = {
  id: '01950000-0000-7000-8000-000000000202',
  branchId: BRANCH_A,
  branchCode: 'MAIN',
  branchName: 'Main Eye Clinic',
  userId: '01950000-0000-7000-8000-000000000302',
  employeeCode: 'EMP-002',
  firstName: 'Grace',
  middleName: null,
  lastName: 'Hopper',
  email: 'grace@clinic.example',
  phone: null,
  jobTitle: 'Clinic Coordinator',
  department: null,
  employmentType: 'locum',
  managerStaffId: null,
  manager: null,
  hireDate: null,
  probationEndDate: null,
  emergencyContactName: null,
  emergencyContactRelationship: null,
  emergencyContactPhone: null,
  photoVersion: null,
  isActive: false,
  deactivatedAt: '2026-12-28T12:00:00.000Z',
  loginStatus: {
    state: 'disabled',
    userId: '01950000-0000-7000-8000-000000000302',
    loginEmail: 'grace@clinic.example',
  },
  createdAt: '2026-12-28T10:00:00.000Z',
  updatedAt: '2026-12-28T12:00:00.000Z',
};

const inactiveStaffDetail: StaffDetail = {
  ...inactiveStaffRecord,
  canReadSensitive: true,
  dateOfBirth: null,
  gender: null,
  residentialAddress: null,
  personalEmail: null,
  nationalIdNumber: null,
};

const sampleStaffList: StaffListResponse = {
  items: [activeStaffRecord, inactiveStaffRecord],
  pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
};

const sampleBranches = [
  { id: BRANCH_A, code: 'MAIN', name: 'Main Eye Clinic', isActive: true },
  { id: BRANCH_B, code: 'NORTH', name: 'North Clinic', isActive: true },
];

const hrBranchAMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000002', email: 'hr@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000011',
      roleSlug: 'hr',
      branchId: BRANCH_A,
      branchName: 'Main Eye Clinic',
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
        HR_PERMISSIONS.STAFF_DEACTIVATE,
        HR_PERMISSIONS.STAFF_SENSITIVE_READ,
        PLATFORM_PERMISSIONS.AUTH_USERS_WRITE,
      ],
    },
  ],
  mfa: { totpEnabled: true, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const adminMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000001', email: 'admin@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000010',
      roleSlug: ADMIN_ROLE_SLUG,
      branchId: null,
      branchName: null,
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        PLATFORM_PERMISSIONS.BRANCHES_MANAGE,
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
        HR_PERMISSIONS.STAFF_DEACTIVATE,
        HR_PERMISSIONS.STAFF_SENSITIVE_READ,
        PLATFORM_PERMISSIONS.AUTH_USERS_READ,
        PLATFORM_PERMISSIONS.AUTH_USERS_WRITE,
        PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
        PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
        PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
      ],
    },
  ],
  mfa: { totpEnabled: true, passkeyCount: 0, mfaRequiredByRole: false, sessionMfaVerified: true },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const hrClerkWithoutUsersWriteMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000005', email: 'clerk@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000014',
      roleSlug: 'hr_clerk',
      branchId: BRANCH_A,
      branchName: 'Main Eye Clinic',
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
      ],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const invitedStaffRecord: StaffDetail = {
  ...activeStaffDetailPermitted,
  id: '01950000-0000-7000-8000-000000000203',
  userId: '01950000-0000-7000-8000-000000000303',
  employeeCode: 'EMP-003',
  loginStatus: {
    state: 'invited',
    userId: '01950000-0000-7000-8000-000000000303',
    loginEmail: 'ada@clinic.example',
  },
};

const branchManagerMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000003', email: 'bm@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000012',
      roleSlug: 'branch_manager',
      branchId: BRANCH_A,
      branchName: 'Main Eye Clinic',
      permissions: [PLATFORM_PERMISSIONS.BRANCHES_READ, HR_PERMISSIONS.STAFF_READ],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const staffOnlyMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000004', email: 'staff@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000013',
      roleSlug: 'staff',
      branchId: BRANCH_A,
      branchName: 'Main Eye Clinic',
      permissions: [],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

describe('Staff directory and detail UI', () => {
  it('renders an accessible responsive table with Add/Edit controls for HR with hr.staff.write', () => {
    const html = renderToStaticMarkup(
      createElement(StaffPage, {
        me: hrBranchAMe,
        onNavigate: () => {},
        initialData: sampleStaffList,
        initialBranches: sampleBranches,
      }),
    );

    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby="staff-table-caption"');
    expect(html).toContain('<caption id="staff-table-caption"');
    expect(html).toContain('<th scope="col">Staff member</th>');
    expect(html).toContain('Ada Lovelace');
    expect(html).toContain('staff-avatar');
    expect(html).toContain('/api/v1/staff/01950000-0000-7000-8000-000000000201/photo?v=a1b2c3d4e5f60718');
    expect(html).toContain('Profile photo (optional)');
    expect(html).toContain('t-dropzone');
    expect(html).toContain('directory-toolbar');
    expect(html).toContain('row-actions-trigger');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('row-actions-menu t-dropdown');
    expect(getStaffInitials('Ada', 'Lovelace')).toBe('AL');
    expect(getStaffInitials(' ', ' ')).toBe('ST');
    expect(html).toContain('EMP-001');
    expect(html).toContain('Senior Optometrist');
    expect(html).toContain('Clinical Optometry');
    expect(html).toContain('Main Eye Clinic');
    expect(html).toContain('No login');
    expect(html).toContain('Login disabled');
    expect(html).toContain('Add staff');
    // Only the active staff row has Edit; inactive staff cannot be edited
    expect((html.match(/>Edit</g) ?? []).length).toBe(1);
    expect(html).toContain('<dialog');
    expect(html).toContain('Create login and send invite email');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('Page 1 of 1 · 2 staff members');
    expect(html).not.toContain('staff member<!--');
    expect(html).toContain('<h2 id=');
    expect(html).not.toContain('<h1 id=');

    // Without auth.users.write, the optional create-login toggle is hidden
    const clerkHtml = renderToStaticMarkup(
      createElement(StaffPage, {
        me: hrClerkWithoutUsersWriteMe,
        onNavigate: () => {},
        initialData: sampleStaffList,
        initialBranches: sampleBranches,
      }),
    );
    expect(clerkHtml).toContain('Add staff');
    expect(clerkHtml).not.toContain('Create login and send invite email');
  });

  it('renders read-only staff table without Add/Edit controls or modal for Branch Manager', () => {
    const html = renderToStaticMarkup(
      createElement(StaffPage, {
        me: branchManagerMe,
        onNavigate: () => {},
        initialData: sampleStaffList,
        initialBranches: sampleBranches,
      }),
    );

    expect(html).toContain('Ada Lovelace');
    expect(html).toContain('>View<');
    expect(html).not.toContain('Add staff');
    expect(html).not.toContain('>Edit<');
    expect(html).not.toContain('<dialog');
  });

  it('renders an access-required notice instead of table for users without hr.staff.read', () => {
    const html = renderToStaticMarkup(
      createElement(StaffPage, {
        me: staffOnlyMe,
        onNavigate: () => {},
      }),
    );

    expect(html).toContain('Staff access required');
    expect(html).not.toContain('<table');
  });

  it('never shows an empty-list message when loading staff fails', () => {
    const html = renderToStaticMarkup(
      createElement(StaffPage, {
        me: hrBranchAMe,
        onNavigate: () => {},
        initialBranches: sampleBranches,
        initialError: 'Unable to reach the clinic server.',
      }),
    );

    expect(html).toContain('Unable to reach the clinic server.');
    expect(html).toContain('Could not load staff records.');
    expect(html).toContain('>Retry<');
    expect(html).not.toContain('No staff records yet.');
    expect(html).not.toContain('No staff records match your filters.');
  });

  it('renders StaffDetailPage with profile/login details and Edit only for active records when caller holds hr.staff.write', () => {
    const hrActiveHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrBranchAMe,
        staffId: activeStaffDetailPermitted.id,
        onNavigate: () => {},
        initialStaff: activeStaffDetailPermitted,
        initialBranches: sampleBranches,
      }),
    );
    expect(hrActiveHtml).toContain('Ada Augusta Lovelace');
    expect(hrActiveHtml).toContain('Profile photo on file');
    expect(hrActiveHtml).toContain('Change photo');
    expect(hrActiveHtml).toContain('Remove photo');
    expect(hrActiveHtml).toContain('EMP-001');
    expect(hrActiveHtml).toContain('Main Eye Clinic');
    expect(hrActiveHtml).toContain('Full-time');
    expect(hrActiveHtml).toContain('Charles Babbage');
    expect(hrActiveHtml).toContain('2026-01-15');
    expect(hrActiveHtml).toContain('2026-04-15');
    expect(hrActiveHtml).toContain('GHA-123456789-0');
    expect(hrActiveHtml).toContain('1990-05-12');
    expect(hrActiveHtml).toContain('12 Vision Avenue, Accra');
    expect(hrActiveHtml).toContain('No login');
    expect(hrActiveHtml).toContain('Create login &amp; send invite');
    expect(hrActiveHtml).toContain('Edit details');
    expect(hrActiveHtml).toContain('<dialog');
    expect(hrActiveHtml).toContain('Sensitive personal details (restricted)');

    const hrInvitedHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrBranchAMe,
        staffId: invitedStaffRecord.id,
        onNavigate: () => {},
        initialStaff: invitedStaffRecord,
        initialBranches: sampleBranches,
        initialBanner: {
          kind: 'warn',
          text: 'Invite email was not sent — use Resend invite to try again.',
        },
      }),
    );
    expect(hrInvitedHtml).toContain('Invite sent');
    expect(hrInvitedHtml).toContain('Resend invite');
    expect(hrInvitedHtml).toContain('alert--warn');
    expect(hrInvitedHtml).toContain('Invite email was not sent');
    expect(hrInvitedHtml).not.toContain('Create login &amp; send invite');

    const clerkActiveHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrClerkWithoutUsersWriteMe,
        staffId: activeStaffDetailRestricted.id,
        onNavigate: () => {},
        initialStaff: activeStaffDetailRestricted,
        initialBranches: sampleBranches,
      }),
    );
    expect(clerkActiveHtml).toContain('Edit details');
    expect(clerkActiveHtml).not.toContain('Create login &amp; send invite');
    expect(clerkActiveHtml).not.toContain('Resend invite');
    expect(clerkActiveHtml).not.toContain('Sensitive personal details (restricted)');
    expect(clerkActiveHtml).not.toContain('GHA-123456789-0');

    const bmActiveHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: branchManagerMe,
        staffId: activeStaffDetailRestricted.id,
        onNavigate: () => {},
        initialStaff: activeStaffDetailRestricted,
        initialBranches: sampleBranches,
      }),
    );
    expect(bmActiveHtml).toContain('Ada Augusta Lovelace');
    expect(bmActiveHtml).toContain('Profile photo on file');
    expect(bmActiveHtml).not.toContain('Change photo');
    expect(bmActiveHtml).not.toContain('Remove photo');
    expect(bmActiveHtml).toContain('Charles Babbage');
    expect(bmActiveHtml).toContain('hr.staff.sensitive.read');
    expect(bmActiveHtml).not.toContain('GHA-123456789-0');
    expect(bmActiveHtml).not.toContain('Edit details');
    expect(bmActiveHtml).not.toContain('<dialog');

    const hrInactiveHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrBranchAMe,
        staffId: inactiveStaffDetail.id,
        onNavigate: () => {},
        initialStaff: inactiveStaffDetail,
        initialBranches: sampleBranches,
      }),
    );
    expect(hrInactiveHtml).toContain('Grace Hopper');
    expect(hrInactiveHtml).toContain('Login disabled');
    expect(hrInactiveHtml).toContain('grace@clinic.example');
    expect(hrInactiveHtml).not.toContain('Edit details');
    expect(hrInactiveHtml).not.toContain('Reactivate staff');
    expect(hrInactiveHtml).not.toContain('Reset login &amp; change email');
    expect(hrInactiveHtml).not.toContain('<dialog');

    // Global Admin sees Reactivate staff on inactive records and Reset login on active records with a login
    const adminInactiveHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: adminMe,
        staffId: inactiveStaffDetail.id,
        onNavigate: () => {},
        initialStaff: inactiveStaffDetail,
        initialBranches: sampleBranches,
      }),
    );
    expect(adminInactiveHtml).toContain('Reactivate staff');
    expect(adminInactiveHtml).not.toContain('Deactivate staff');

    const adminInvitedHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: adminMe,
        staffId: invitedStaffRecord.id,
        onNavigate: () => {},
        initialStaff: invitedStaffRecord,
        initialBranches: sampleBranches,
      }),
    );
    expect(adminInvitedHtml).toContain('Deactivate staff');
    expect(adminInvitedHtml).toContain('Reset login &amp; change email');

    // HR sees Deactivate staff but NEVER Reset login (Admin-only)
    expect(hrInvitedHtml).toContain('Deactivate staff');
    expect(hrInvitedHtml).not.toContain('Reset login &amp; change email');
  });

  it('informs callers on branch transfer that role assignments do not move and renders Step 6 lifecycle dialogs', () => {
    expect(isBranchTransferSelection(activeStaffRecord, BRANCH_A)).toBe(false);
    expect(isBranchTransferSelection(activeStaffRecord, BRANCH_B)).toBe(true);
    expect(isBranchTransferSelection(null, BRANCH_B)).toBe(false);

    const transferFormHtml = renderToStaticMarkup(
      createElement(StaffFormDialog, {
        open: true,
        me: adminMe,
        staff: activeStaffDetailPermitted,
        writableBranches: sampleBranches,
        initialBranchId: BRANCH_B,
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(transferFormHtml).toContain(BRANCH_TRANSFER_ROLES_NOTICE);
    expect(transferFormHtml).toContain('Role assignments do not move automatically');
    expect(transferFormHtml).toContain('<h2 id=');
    expect(transferFormHtml).not.toContain('<h1');

    const deactDialogHtml = renderToStaticMarkup(
      createElement(DeactivateStaffDialog, {
        open: true,
        staff: invitedStaffRecord,
        onDeactivated: () => {},
        onCancel: () => {},
      }),
    );
    expect(deactDialogHtml).toContain('Deactivate Ada Lovelace?');
    expect(deactDialogHtml).toContain('disables their login account');
    expect(deactDialogHtml).toContain('<h2 id=');
    expect(deactDialogHtml).not.toContain('<h1');

    const reactDialogHtml = renderToStaticMarkup(
      createElement(ReactivateStaffDialog, {
        open: true,
        staff: inactiveStaffRecord,
        onReactivated: () => {},
        onCancel: () => {},
      }),
    );
    expect(reactDialogHtml).toContain('Reactivate Grace Hopper?');
    expect(reactDialogHtml).toContain('All previous role assignments for this login will be removed');
    expect(reactDialogHtml).toContain('<h2 id=');
    expect(reactDialogHtml).not.toContain('<h1');

    const resetDialogHtml = renderToStaticMarkup(
      createElement(ResetStaffLoginDialog, {
        open: true,
        staff: invitedStaffRecord,
        onSubmit: () => {},
        onCancel: () => {},
      }),
    );
    expect(resetDialogHtml).toContain('Reset login for Ada Lovelace');
    expect(resetDialogHtml).toContain('ada@clinic.example');
    expect(resetDialogHtml).toContain('removes any password, authenticator app, passkeys');
    expect(resetDialogHtml).toContain('Reset login &amp; send new invite');
    expect(resetDialogHtml).toContain('<h2 id=');
    expect(resetDialogHtml).not.toContain('<h1');
  });

  it('uses persistent warning banners for branch transfers and clears stale banners after successful login reset', () => {
    const transferredRecord: StaffSummary = {
      ...activeStaffRecord,
      branchId: BRANCH_B,
      branchCode: 'NORTH',
      branchName: 'North Clinic',
    };
    const plainEditedRecord: StaffSummary = {
      ...activeStaffRecord,
      jobTitle: 'Lead Optometrist',
    };

    // StaffPage: branch transfer and invited-email change stay persistent warning banners; plain edits use toast
    const listTransfer = resolveStaffEditFeedback(activeStaffRecord, transferredRecord);
    expect(listTransfer.kind).toBe('warn');
    expect(listTransfer.text).toContain('Role assignments do not move automatically');

    const listPlain = resolveStaffEditFeedback(activeStaffRecord, plainEditedRecord);
    expect(listPlain.kind).toBe('toast');

    const staffPageWarnHtml = renderToStaticMarkup(
      createElement(StaffPage, {
        me: hrBranchAMe,
        onNavigate: () => {},
        initialData: sampleStaffList,
        initialBranches: sampleBranches,
        initialWarnBanner: listTransfer.text,
      }),
    );
    expect(staffPageWarnHtml).toContain('alert--warn');
    expect(staffPageWarnHtml).toContain('Role assignments do not move automatically');

    // StaffDetailPage: branch transfer and invited-email change stay persistent warning banners; plain edits use toast
    const detailTransfer = resolveStaffDetailEditFeedback(activeStaffRecord, transferredRecord);
    expect(detailTransfer.kind).toBe('warn');
    expect(detailTransfer.text).toContain('Role assignments do not move automatically');

    const detailInvitedChanged = resolveStaffDetailEditFeedback(invitedStaffRecord, {
      ...invitedStaffRecord,
      email: 'updated.invite@clinic.example',
      loginStatus: {
        ...invitedStaffRecord.loginStatus,
        loginEmail: 'updated.invite@clinic.example',
      },
    });
    expect(detailInvitedChanged.kind).toBe('warn');
    expect(detailInvitedChanged.text).toContain('Resend invite');

    const detailPlain = resolveStaffDetailEditFeedback(activeStaffRecord, plainEditedRecord);
    expect(detailPlain.kind).toBe('toast');

    // Successful staff login reset clears any old banner and emits a toast; failed invite email sets warning banner
    const setBanner = vi.fn();
    const toastSuccess = vi.fn();

    applyResetStaffLoginFeedback(
      {
        inviteEmailSent: true,
        inviteExpiresAt: '2027-01-02T10:00:00.000Z',
        message: 'Login reset and fresh invite sent.',
        warning: null,
      },
      { setBanner, toastSuccess },
    );
    expect(setBanner).toHaveBeenCalledWith(null);
    expect(toastSuccess).toHaveBeenCalledTimes(1);

    setBanner.mockClear();
    toastSuccess.mockClear();
    applyResetStaffLoginFeedback(
      {
        inviteEmailSent: false,
        inviteExpiresAt: '2027-01-02T10:00:00.000Z',
        message: 'Login reset, but invite email failed.',
        warning: 'Invite email was not sent — click Resend invite to try again.',
      },
      { setBanner, toastSuccess },
    );
    expect(setBanner).toHaveBeenCalledWith({
      kind: 'warn',
      text: 'Invite email was not sent — click Resend invite to try again.',
    });
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('validates staff photo file MIME type and size client-side', () => {
    expect(validateStaffPhotoFile({ type: 'image/jpeg', size: 1024 })).toBeNull();
    expect(validateStaffPhotoFile({ type: 'image/png', size: 2 * 1024 * 1024 })).toBeNull();
    expect(validateStaffPhotoFile({ type: 'image/webp', size: 50_000 })).toBeNull();
    expect(validateStaffPhotoFile({ type: 'image/svg+xml', size: 500 })).toMatch(/JPEG, PNG, or WebP/i);
    expect(validateStaffPhotoFile({ type: 'application/pdf', size: 500 })).toMatch(/JPEG, PNG, or WebP/i);
    expect(validateStaffPhotoFile({ type: 'image/png', size: 0 })).toMatch(/empty/i);
    expect(validateStaffPhotoFile({ type: 'image/jpeg', size: 2 * 1024 * 1024 + 1 })).toMatch(/2 MB/i);
  });

  it('omits unchanged managerStaffId on edit, renders valid /v pattern, hides file inputs from tab order, handles cross-branch manager canView, clears stale profiles, and combines warnings', () => {
    const managerIdA = '01950000-0000-7000-8000-000000000901';
    const managerIdB = '01950000-0000-7000-8000-000000000902';

    // 1. Unchanged managerStaffId is omitted on edit PATCH; changed or cleared values are sent
    expect(buildUpdateStaffManagerField(managerIdA, managerIdA)).toEqual({});
    expect(buildUpdateStaffManagerField(null, '')).toEqual({});
    expect(buildUpdateStaffManagerField(managerIdA, managerIdB)).toEqual({
      managerStaffId: managerIdB,
    });
    expect(buildUpdateStaffManagerField(managerIdA, '')).toEqual({
      managerStaffId: null,
    });

    // 2. StaffFormDialog employeeCode pattern is valid under browser RegExp `/v` mode, and hidden file input is removed from Tab order
    const formHtml = renderToStaticMarkup(
      createElement(StaffFormDialog, {
        open: true,
        me: adminMe,
        staff: activeStaffDetailPermitted,
        writableBranches: sampleBranches,
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    const employeeCodeInputMatch = formHtml.match(/<input[^>]*name="employeeCode"[^>]*>/);
    expect(employeeCodeInputMatch).not.toBeNull();
    const patternMatch = employeeCodeInputMatch![0].match(/pattern="([^"]+)"/);
    expect(patternMatch).not.toBeNull();
    expect(patternMatch![1]).toBe('[A-Za-z0-9_\\-]+');
    const compiledV = new RegExp(`^(?:${patternMatch![1]})$`, 'v');
    expect(compiledV.test('EMP-001_A')).toBe(true);
    expect(compiledV.test('EMP 001')).toBe(false);

    const formFileInputMatch = formHtml.match(/<input[^>]*type="file"[^>]*>/);
    expect(formFileInputMatch).not.toBeNull();
    expect(formFileInputMatch![0]).toContain('tabindex="-1"');
    expect(formFileInputMatch![0]).toContain('aria-hidden="true"');

    // 3. Cross-branch manager (canView: false) renders as plain text, not a dead link;
    //    viewable manager (canView: true) renders as a link; hidden profile file input has tabindex=-1 & aria-hidden=true
    const withViewableManager: StaffDetail = {
      ...activeStaffDetailPermitted,
      managerStaffId: managerIdA,
      manager: {
        id: managerIdA,
        employeeCode: 'EMP-MGR-A',
        firstName: 'Main',
        lastName: 'Director',
        jobTitle: 'Medical Director',
        isActive: true,
        canView: true,
      },
    };
    const viewableMgrHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrBranchAMe,
        staffId: withViewableManager.id,
        onNavigate: () => {},
        initialStaff: withViewableManager,
        initialBranches: sampleBranches,
      }),
    );
    expect(viewableMgrHtml).toContain(`href="/staff/${managerIdA}"`);
    expect(viewableMgrHtml).toContain('staff-manager-link');
    const detailFileInputMatch = viewableMgrHtml.match(/<input[^>]*type="file"[^>]*>/);
    expect(detailFileInputMatch).not.toBeNull();
    expect(detailFileInputMatch![0]).toContain('tabindex="-1"');
    expect(detailFileInputMatch![0]).toContain('aria-hidden="true"');

    const withCrossBranchManager: StaffDetail = {
      ...activeStaffDetailPermitted,
      managerStaffId: managerIdB,
      manager: {
        id: managerIdB,
        employeeCode: 'EMP-MGR-B',
        firstName: 'North',
        lastName: 'Director',
        jobTitle: 'Regional Director',
        isActive: true,
        canView: false,
      },
    };
    const hiddenMgrHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrBranchAMe,
        staffId: withCrossBranchManager.id,
        onNavigate: () => {},
        initialStaff: withCrossBranchManager,
        initialBranches: sampleBranches,
      }),
    );
    expect(hiddenMgrHtml).toContain('North Director');
    expect(hiddenMgrHtml).not.toContain(`href="/staff/${managerIdB}"`);
    expect(hiddenMgrHtml).not.toContain('staff-manager-link');

    // 4. Stale staff record from a different staffId NEVER renders below a load error
    const failedNavHtml = renderToStaticMarkup(
      createElement(StaffDetailPage, {
        me: hrBranchAMe,
        staffId: managerIdB,
        onNavigate: () => {},
        initialStaff: activeStaffDetailPermitted,
        initialBranches: sampleBranches,
        initialError: 'You do not have permission to perform this action',
      }),
    );
    expect(failedNavHtml).toContain('You do not have permission to perform this action');
    expect(failedNavHtml).not.toContain('Ada Augusta Lovelace');
    expect(failedNavHtml).not.toContain('EMP-001');

    // 5. Warnings combine photoWarning with invite-email, voided-invite, and branch-transfer warnings
    expect(combineStaffWarnings('First warning.', 'Second warning.')).toBe(
      'First warning. Second warning.',
    );

    const transferredAndPhoto = resolveStaffSaveFeedback({
      previousStaff: activeStaffRecord,
      saved: {
        ...activeStaffDetailPermitted,
        branchId: BRANCH_B,
        branchName: 'North Clinic',
      },
      photoWarning: 'Photo could not be uploaded.',
    });
    expect(transferredAndPhoto.warnBanner).toContain('Role assignments do not move automatically');
    expect(transferredAndPhoto.warnBanner).toContain('Photo could not be uploaded.');
    expect(transferredAndPhoto.toast).toBeNull();

    const failedInviteAndPhoto = resolveStaffSaveFeedback({
      previousStaff: null,
      saved: {
        ...invitedStaffRecord,
        inviteEmailSent: false,
        warning: 'Invite email failed — use Resend invite.',
      },
      photoWarning: 'Photo could not be uploaded.',
    });
    expect(failedInviteAndPhoto.warnBanner).toContain('Invite email failed');
    expect(failedInviteAndPhoto.warnBanner).toContain('Photo could not be uploaded.');

    const detailVoidedAndPhoto = resolveStaffDetailEditFeedback(
      invitedStaffRecord,
      {
        ...invitedStaffRecord,
        email: 'changed@clinic.example',
        loginStatus: {
          ...invitedStaffRecord.loginStatus,
          loginEmail: 'changed@clinic.example',
        },
      },
      'Photo could not be removed.',
    );
    expect(detailVoidedAndPhoto.kind).toBe('warn');
    expect(detailVoidedAndPhoto.text).toContain('Resend invite');
    expect(detailVoidedAndPhoto.text).toContain('Photo could not be removed.');
  });
});
