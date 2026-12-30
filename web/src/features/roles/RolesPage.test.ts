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
import { RoleFormDialog } from './RoleFormDialog.js';
import { RolesPage } from './RolesPage.js';
import { StaffRolesCard } from './StaffRolesCard.js';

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
  mfa: { totpEnabled: true, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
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
  lastName: 'Lovelace',
  email: 'ada@clinic.example',
  phone: null,
  jobTitle: 'Optometrist',
  department: 'Clinical',
  hireDate: '2026-01-10',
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
        role: null,
        permissionCatalog: PERMISSION_CATALOG,
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(createHtml).toContain('Create role');
    expect(createHtml).toContain('Require two-step verification (MFA)');
    expect(createHtml).toContain('role="switch"');
    expect(createHtml).toContain('hr.staff.read');
    expect(createHtml).toContain('auth.roles.manage');
    expect(createHtml).toContain('audit.logs.read');
    expect(createHtml).not.toContain('Administrator name, slug, description, and permissions are locked');

    const adminEditHtml = renderToStaticMarkup(
      createElement(RoleFormDialog, {
        open: true,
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
});
