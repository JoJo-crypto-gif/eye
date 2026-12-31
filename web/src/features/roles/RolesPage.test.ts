import {
  ADMIN_ROLE_SLUG,
  HR_PERMISSIONS,
  PERMISSION_CATALOG,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type RoleListResponse,
  type RoleSummary,
  type StaffSummary,
  type UserRoleAssignmentSummary,
} from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  RoleFormDialog,
  willTurningOnRequireMfaSignOutCurrentUser,
} from './RoleFormDialog.js';
import { RolesPage } from './RolesPage.js';
import {
  buildAssignRolePayload,
  buildInvitedRoleConfirmation,
  buildRoleAssignConfirmation,
  needsAdminRoleConfirmation,
  needsElevatedRoleConfirmation,
  needsInvitedRoleConfirmation,
  needsRoleAssignConfirmation,
  resolveConfirmedLoginEmail,
  StaffRolesCard,
} from './StaffRolesCard.js';

const BRANCH_A = '01950000-0000-7000-8000-000000000101';
const BRANCH_B = '01950000-0000-7000-8000-000000000102';

const adminRole: RoleSummary = {
  id: '01950000-0000-7000-8000-000000000501',
  slug: ADMIN_ROLE_SLUG,
  name: 'Administrator',
  description: 'System administrator with full access across all branches',
  isSystem: true,
  requireMfa: false,
  permissions: PERMISSION_CATALOG.map((item) => item.key),
  assignedUserCount: 1,
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

const hrRole: RoleSummary = {
  id: '01950000-0000-7000-8000-000000000502',
  slug: 'hr',
  name: 'HR Manager',
  description: 'Manages staff records and branch role assignments',
  isSystem: false,
  requireMfa: true,
  permissions: [
    PLATFORM_PERMISSIONS.BRANCHES_READ,
    HR_PERMISSIONS.STAFF_READ,
    HR_PERMISSIONS.STAFF_WRITE,
    HR_PERMISSIONS.STAFF_DEACTIVATE,
    PLATFORM_PERMISSIONS.AUTH_USERS_READ,
    PLATFORM_PERMISSIONS.AUTH_USERS_WRITE,
    PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
    PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
    PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
  ],
  assignedUserCount: 2,
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

const branchManagerRole: RoleSummary = {
  id: '01950000-0000-7000-8000-000000000503',
  slug: 'branch_manager',
  name: 'Branch Manager',
  description: 'Read-only access to staff directory within assigned branches',
  isSystem: false,
  requireMfa: false,
  permissions: [
    PLATFORM_PERMISSIONS.BRANCHES_READ,
    HR_PERMISSIONS.STAFF_READ,
    PLATFORM_PERMISSIONS.AUTH_USERS_READ,
    PLATFORM_PERMISSIONS.AUTH_ROLES_READ,
  ],
  assignedUserCount: 0,
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

const sampleRoleList: RoleListResponse = {
  items: [adminRole, hrRole, branchManagerRole],
  pagination: { page: 1, pageSize: 20, total: 3, totalPages: 1 },
};

const adminMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000001', email: 'admin@clinic.example' },
  assignments: [
    {
      roleId: adminRole.id,
      roleSlug: ADMIN_ROLE_SLUG,
      branchId: null,
      branchName: null,
      permissions: adminRole.permissions,
    },
  ],
  mfa: { totpEnabled: true, passkeyCount: 0, mfaRequiredByRole: false, sessionMfaVerified: true },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const adminUnverifiedSessionMe: AuthMeResponse = {
  ...adminMe,
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false, sessionMfaVerified: false },
};

const hrMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000002', email: 'hr@clinic.example' },
  assignments: [
    {
      roleId: hrRole.id,
      roleSlug: 'hr',
      branchId: BRANCH_A,
      branchName: 'Main Eye Clinic',
      permissions: hrRole.permissions,
    },
  ],
  mfa: { totpEnabled: true, passkeyCount: 0, mfaRequiredByRole: true },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const staffMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000003', email: 'staff@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000504',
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

const staffWithLogin: StaffSummary = {
  id: '01950000-0000-7000-8000-000000000201',
  branchId: BRANCH_A,
  branchCode: 'MAIN',
  branchName: 'Main Eye Clinic',
  userId: '01950000-0000-7000-8000-000000000301',
  employeeCode: 'EMP-101',
  firstName: 'Ada',
  middleName: null,
  lastName: 'Lovelace',
  email: 'ada@clinic.example',
  phone: null,
  jobTitle: 'Optometrist',
  department: 'Clinical',
  employmentType: null,
  managerStaffId: null,
  manager: null,
  hireDate: '2026-01-10',
  probationEndDate: null,
  emergencyContactName: null,
  emergencyContactRelationship: null,
  emergencyContactPhone: null,
  photoVersion: null,
  isActive: true,
  deactivatedAt: null,
  loginStatus: {
    state: 'active',
    userId: '01950000-0000-7000-8000-000000000301',
    loginEmail: 'ada@clinic.example',
  },
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

const sampleBranches = [
  { id: BRANCH_A, code: 'MAIN', name: 'Main Eye Clinic', isActive: true },
  { id: BRANCH_B, code: 'NORTH', name: 'North Clinic', isActive: true },
];

const sampleAssignments: UserRoleAssignmentSummary[] = [
  {
    id: '01950000-0000-7000-8000-000000000701',
    userId: staffWithLogin.userId!,
    roleId: branchManagerRole.id,
    roleSlug: branchManagerRole.slug,
    roleName: branchManagerRole.name,
    requireMfa: false,
    permissions: branchManagerRole.permissions,
    branchId: BRANCH_A,
    branchCode: 'MAIN',
    branchName: 'Main Eye Clinic',
    assignedBy: adminMe.user.id,
    createdAt: '2026-12-29T10:00:00.000Z',
  },
];

describe('Roles management and Staff role assignment UI', () => {
  it('renders an accessible Roles table with Admin create/edit/delete controls and read-only view for HR', () => {
    const adminHtml = renderToStaticMarkup(
      createElement(RolesPage, {
        me: adminMe,
        onNavigate: () => {},
        initialData: sampleRoleList,
        initialCatalog: PERMISSION_CATALOG,
      }),
    );

    expect(adminHtml).toContain('tabindex="0"');
    expect(adminHtml).toContain('role="region"');
    expect(adminHtml).toContain('aria-labelledby="roles-table-caption"');
    expect(adminHtml).toContain('Administrator');
    expect(adminHtml).toContain('HR Manager');
    expect(adminHtml).toContain('Branch Manager');
    expect(adminHtml).toContain('Add role');
    expect(adminHtml).toContain('MFA policy');
    expect(adminHtml).toContain('Required');
    expect(adminHtml).toContain('Optional');
    expect(adminHtml).toContain('Unassigned');
    expect(adminHtml).toContain('Page 1 of 1 · 3 roles');
    expect(adminHtml).not.toContain('role<!--');
    expect(adminHtml).toContain('<h2 id=');
    expect(adminHtml).not.toContain('<h1 id=');

    // HR Manager has auth.roles.read + auth.roles.manage, but CANNOT create/edit/delete roles
    const hrHtml = renderToStaticMarkup(
      createElement(RolesPage, {
        me: hrMe,
        onNavigate: () => {},
        initialData: sampleRoleList,
        initialCatalog: PERMISSION_CATALOG,
      }),
    );
    expect(hrHtml).toContain('HR Manager');
    expect(hrHtml).toContain('Branch Manager');
    expect(hrHtml).not.toContain('Add role');
    expect(hrHtml).not.toContain('MFA policy');
    expect(hrHtml).not.toContain('>Delete<');
    expect(hrHtml).not.toContain('<dialog');

    // Staff Member lacks auth.roles.read and sees access-required notice
    const staffHtml = renderToStaticMarkup(
      createElement(RolesPage, {
        me: staffMe,
        onNavigate: () => {},
      }),
    );
    expect(staffHtml).toContain('Role read access required');
    expect(staffHtml).not.toContain('<table');
  });

  it('renders RoleFormDialog with catalogue checkboxes and locks Administrator fields except require_mfa', () => {
    const createHtml = renderToStaticMarkup(
      createElement(RoleFormDialog, {
        open: true,
        me: adminMe,
        role: null,
        permissionCatalog: PERMISSION_CATALOG,
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(createHtml).toContain('Create role');
    expect(createHtml).toContain('<h2 id=');
    expect(createHtml).not.toContain('<h1');
    expect(createHtml).toContain('Require two-step verification (MFA)');
    expect(createHtml).toContain('role="switch"');
    expect(createHtml).toContain('hr.staff.read');
    expect(createHtml).toContain('auth.roles.manage');
    expect(createHtml).toContain('audit.logs.read');
    expect(createHtml).not.toContain('Administrator name, slug, description, and permissions are locked');

    const adminEditHtml = renderToStaticMarkup(
      createElement(RoleFormDialog, {
        open: true,
        me: adminMe,
        role: adminRole,
        permissionCatalog: PERMISSION_CATALOG,
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(adminEditHtml).toContain('Edit role: Administrator');
    expect(adminEditHtml).toContain(
      'Administrator name, slug, description, and permissions are locked by system policy',
    );
    // Name, slug, description, and permission fieldsets are disabled, while the require_mfa switch stays enabled
    expect(adminEditHtml).toContain('<fieldset class="perm-fieldset" disabled=""');
    expect(adminEditHtml).toMatch(/role="switch"[^>]*data-on="false"/);
    expect(adminEditHtml).not.toMatch(/role="switch"[^>]*disabled/);
    expect(adminEditHtml).not.toContain('will sign you out immediately');

    // Self-sign-out detection & warning when Admin turns on require_mfa without an MFA-verified session
    expect(willTurningOnRequireMfaSignOutCurrentUser(adminUnverifiedSessionMe, adminRole, true)).toBe(
      true,
    );
    expect(willTurningOnRequireMfaSignOutCurrentUser(adminMe, adminRole, true)).toBe(false);
    expect(willTurningOnRequireMfaSignOutCurrentUser(adminUnverifiedSessionMe, hrRole, true)).toBe(
      false,
    );
    expect(
      willTurningOnRequireMfaSignOutCurrentUser(adminUnverifiedSessionMe, adminRole, false),
    ).toBe(false);

    const selfSignOutWarnHtml = renderToStaticMarkup(
      createElement(RoleFormDialog, {
        open: true,
        me: adminUnverifiedSessionMe,
        role: adminRole,
        permissionCatalog: PERMISSION_CATALOG,
        initialRequireMfa: true,
        initialConfirmSelfSignOut: true,
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(selfSignOutWarnHtml).toContain('will sign you out immediately');
    expect(selfSignOutWarnHtml).toContain('Save and sign me out');
    expect(selfSignOutWarnHtml).toContain('Go back');
  });

  it('renders StaffRolesCard scoped properly for Admin, HR Manager, and self-profile views', () => {
    const adminCardHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialAssignments: sampleAssignments,
        initialRoles: sampleRoleList.items,
      }),
    );
    expect(adminCardHtml).toContain('Role assignments');
    expect(adminCardHtml).toContain('Branch Manager');
    expect(adminCardHtml).toContain('Main Eye Clinic (MAIN)');
    expect(adminCardHtml).toContain('All branches (global)');
    expect(adminCardHtml).toContain('North Clinic (NORTH)');
    expect(adminCardHtml).toContain('Administrator (admin)');
    expect(adminCardHtml).toContain('HR Manager (hr)');
    expect(adminCardHtml).toContain('Assign role');
    expect(adminCardHtml).toContain('>Revoke<');

    // HR Manager at Main Eye Clinic sees only Main Eye Clinic and non-auth.roles.manage roles
    const hrCardHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: hrMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialAssignments: sampleAssignments,
        initialRoles: sampleRoleList.items,
      }),
    );
    expect(hrCardHtml).toContain('Showing role assignments within your authorized branches.');
    expect(hrCardHtml).toContain('Main Eye Clinic (MAIN)');
    expect(hrCardHtml).toContain('Branch Manager (branch_manager)');
    expect(hrCardHtml).not.toContain('All branches (global)');
    expect(hrCardHtml).not.toContain('North Clinic (NORTH)');
    expect(hrCardHtml).not.toContain('Administrator (admin)');
    expect(hrCardHtml).not.toContain('HR Manager (hr)');
    expect(hrCardHtml).toContain('Assign role');
    expect(hrCardHtml).toContain('>Revoke<');

    // Self-profile hides assign/revoke controls and explains self-modification is forbidden
    const selfStaff: StaffSummary = { ...staffWithLogin, userId: hrMe.user.id };
    const selfCardHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: hrMe,
        staff: selfStaff,
        branches: sampleBranches,
        initialAssignments: sampleAssignments,
        initialRoles: sampleRoleList.items,
      }),
    );
    expect(selfCardHtml).toContain('You cannot assign or revoke your own roles.');
    expect(selfCardHtml).not.toContain('Assign role');
    expect(selfCardHtml).not.toContain('>Revoke<');
  });

  it('never shows an empty-list message when loading roles or user role assignments fails', () => {
    const rolesFailedHtml = renderToStaticMarkup(
      createElement(RolesPage, {
        me: adminMe,
        onNavigate: () => {},
        initialError: 'Unable to reach the clinic server.',
      }),
    );
    expect(rolesFailedHtml).toContain('Unable to reach the clinic server.');
    expect(rolesFailedHtml).toContain('Could not load roles.');
    expect(rolesFailedHtml).toContain('>Retry<');
    expect(rolesFailedHtml).not.toContain('No roles found.');
    expect(rolesFailedHtml).not.toContain('No roles match your search.');

    const assignmentsFailedHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialError: 'Unable to reach the clinic server.',
      }),
    );
    expect(assignmentsFailedHtml).toContain('Unable to reach the clinic server.');
    expect(assignmentsFailedHtml).toContain('Could not load role assignments.');
    expect(assignmentsFailedHtml).toContain('>Retry<');
    expect(assignmentsFailedHtml).not.toContain('No roles assigned');
  });

  it('requires confirmation showing the login email when assigning a role to someone who has not set a password', () => {
    const invitedStaff: StaffSummary = {
      ...staffWithLogin,
      loginStatus: {
        state: 'invited',
        userId: staffWithLogin.userId,
        loginEmail: 'new.invite@clinic.example',
      },
    };

    expect(needsInvitedRoleConfirmation(invitedStaff)).toBe(true);
    expect(needsInvitedRoleConfirmation(staffWithLogin)).toBe(false);
    expect(resolveConfirmedLoginEmail(invitedStaff)).toBe('new.invite@clinic.example');
    expect(resolveConfirmedLoginEmail(staffWithLogin)).toBeNull();
    expect(
      buildAssignRolePayload({
        roleId: branchManagerRole.id,
        branchId: BRANCH_A,
        expectedLoginEmail: resolveConfirmedLoginEmail(invitedStaff),
      }),
    ).toEqual({
      roleId: branchManagerRole.id,
      branchId: BRANCH_A,
      expectedLoginEmail: 'new.invite@clinic.example',
    });
    expect(
      buildAssignRolePayload({
        roleId: branchManagerRole.id,
        branchId: BRANCH_A,
        expectedLoginEmail: resolveConfirmedLoginEmail(staffWithLogin),
      }),
    ).toEqual({
      roleId: branchManagerRole.id,
      branchId: BRANCH_A,
    });

    const confirmCopy = buildInvitedRoleConfirmation(
      invitedStaff,
      'Branch Manager',
      'Main Eye Clinic (MAIN)',
    );
    expect(confirmCopy.loginEmail).toBe('new.invite@clinic.example');
    expect(confirmCopy.description).toContain('new.invite@clinic.example');
    expect(confirmCopy.description).toContain('has not set a password yet');

    const invitedCardHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: invitedStaff,
        branches: sampleBranches,
        initialAssignments: [],
        initialRoles: sampleRoleList.items,
        initialPendingInvitedAssign: {
          roleId: branchManagerRole.id,
          roleName: branchManagerRole.name,
          branchId: BRANCH_A,
          scopeLabel: 'Main Eye Clinic (MAIN)',
        },
      }),
    );
    expect(invitedCardHtml).toContain('new.invite@clinic.example');
    expect(invitedCardHtml).toContain('Password not set yet');
    expect(invitedCardHtml).toContain('Assign &quot;Branch Manager&quot; before password setup?');
    expect(invitedCardHtml).toContain('Confirm &amp; assign role');
  });

  it('starts the role dropdown empty ("Choose a role") with Assign disabled and confirms Admin, all-branches, and auth.roles.manage grants', () => {
    const adminCardHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialAssignments: sampleAssignments,
        initialRoles: sampleRoleList.items,
      }),
    );

    // Role dropdown starts empty with "Choose a role" placeholder and Assign role disabled
    expect(adminCardHtml).toContain('Choose a role');
    expect(adminCardHtml).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Assign role<\/button>/);

    // Elevated confirmation triggers for Administrator, any all-branches grant, and any role with auth.roles.manage
    expect(needsAdminRoleConfirmation(adminRole)).toBe(true);
    expect(needsAdminRoleConfirmation(branchManagerRole)).toBe(false);

    expect(needsElevatedRoleConfirmation(adminRole, BRANCH_A)).toBe(true);
    expect(needsElevatedRoleConfirmation(adminRole, null)).toBe(true);
    expect(needsElevatedRoleConfirmation(branchManagerRole, null)).toBe(true);
    expect(needsElevatedRoleConfirmation(hrRole, BRANCH_A)).toBe(true);
    expect(needsElevatedRoleConfirmation(branchManagerRole, BRANCH_A)).toBe(false);
    expect(needsElevatedRoleConfirmation(null, null)).toBe(false);

    expect(needsRoleAssignConfirmation(staffWithLogin, adminRole, null)).toBe(true);
    expect(needsRoleAssignConfirmation(staffWithLogin, branchManagerRole, null)).toBe(true);
    expect(needsRoleAssignConfirmation(staffWithLogin, hrRole, BRANCH_A)).toBe(true);
    expect(needsRoleAssignConfirmation(staffWithLogin, branchManagerRole, BRANCH_A)).toBe(false);

    const activeAdminConfirm = buildRoleAssignConfirmation(staffWithLogin, {
      roleName: adminRole.name,
      roleSlug: adminRole.slug,
      hasRolesManage: true,
      branchId: null,
      scopeLabel: 'All branches',
    });
    expect(activeAdminConfirm.danger).toBe(true);
    expect(activeAdminConfirm.title).toContain('Grant Administrator to Ada Lovelace?');
    expect(activeAdminConfirm.confirmLabel).toBe('Grant Administrator');

    const allBranchesConfirm = buildRoleAssignConfirmation(staffWithLogin, {
      roleName: branchManagerRole.name,
      roleSlug: branchManagerRole.slug,
      hasRolesManage: false,
      branchId: null,
      scopeLabel: 'All branches',
    });
    expect(allBranchesConfirm.danger).toBe(true);
    expect(allBranchesConfirm.title).toContain('across all branches');
    expect(allBranchesConfirm.description).toContain('all clinic branches');

    const rolesManageConfirm = buildRoleAssignConfirmation(staffWithLogin, {
      roleName: hrRole.name,
      roleSlug: hrRole.slug,
      hasRolesManage: true,
      branchId: BRANCH_A,
      scopeLabel: 'Main Eye Clinic (MAIN)',
    });
    expect(rolesManageConfirm.danger).toBe(true);
    expect(rolesManageConfirm.title).toContain('role-management access');
    expect(rolesManageConfirm.description).toContain('auth.roles.manage');

    const invitedStaff: StaffSummary = {
      ...staffWithLogin,
      loginStatus: {
        state: 'invited',
        userId: staffWithLogin.userId,
        loginEmail: 'new.admin@clinic.example',
      },
    };
    const invitedAdminConfirm = buildRoleAssignConfirmation(invitedStaff, {
      roleName: adminRole.name,
      roleSlug: adminRole.slug,
      hasRolesManage: true,
      branchId: null,
      scopeLabel: 'All branches',
    });
    expect(invitedAdminConfirm.danger).toBe(true);
    expect(invitedAdminConfirm.description).toContain('new.admin@clinic.example');
    expect(invitedAdminConfirm.confirmLabel).toBe('Confirm & grant Administrator');

    const invitedRolesManageGlobalConfirm = buildRoleAssignConfirmation(invitedStaff, {
      roleName: hrRole.name,
      roleSlug: hrRole.slug,
      hasRolesManage: true,
      branchId: null,
      scopeLabel: 'All branches',
    });
    expect(invitedRolesManageGlobalConfirm.danger).toBe(true);
    expect(invitedRolesManageGlobalConfirm.description).toContain('new.admin@clinic.example');
    expect(invitedRolesManageGlobalConfirm.description).toContain('auth.roles.manage');
    expect(invitedRolesManageGlobalConfirm.description).toContain('all clinic branches');

    const pendingAdminHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialAssignments: [],
        initialRoles: sampleRoleList.items,
        initialPendingAssign: {
          roleId: adminRole.id,
          roleName: adminRole.name,
          roleSlug: adminRole.slug,
          hasRolesManage: true,
          branchId: null,
          scopeLabel: 'All branches',
        },
      }),
    );
    expect(pendingAdminHtml).toContain('Grant Administrator to Ada Lovelace?');
    expect(pendingAdminHtml).toContain('full administrative access');
    expect(pendingAdminHtml).toContain('Grant Administrator');

    const pendingAllBranchesHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialAssignments: [],
        initialRoles: sampleRoleList.items,
        initialPendingAssign: {
          roleId: branchManagerRole.id,
          roleName: branchManagerRole.name,
          roleSlug: branchManagerRole.slug,
          hasRolesManage: false,
          branchId: null,
          scopeLabel: 'All branches',
        },
      }),
    );
    expect(pendingAllBranchesHtml).toContain('Grant &quot;Branch Manager&quot; across all branches?');

    const pendingRolesManageHtml = renderToStaticMarkup(
      createElement(StaffRolesCard, {
        me: adminMe,
        staff: staffWithLogin,
        branches: sampleBranches,
        initialAssignments: [],
        initialRoles: sampleRoleList.items,
        initialPendingAssign: {
          roleId: hrRole.id,
          roleName: hrRole.name,
          roleSlug: hrRole.slug,
          hasRolesManage: true,
          branchId: BRANCH_A,
          scopeLabel: 'Main Eye Clinic (MAIN)',
        },
      }),
    );
    expect(pendingRolesManageHtml).toContain('Grant &quot;HR Manager&quot; with role-management access?');
    expect(pendingRolesManageHtml).toContain('auth.roles.manage');
  });
});
