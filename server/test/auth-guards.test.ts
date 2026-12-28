import { ADMIN_ROLE_SLUG, HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  assertCanAssignRole,
  getAuthorizedBranchScope,
  hasPermission,
  requirePermission,
  type AuthenticatedPrincipal,
} from '../src/platform/auth/index.js';
import { parseConfig } from '../src/platform/config/index.js';

const BRANCH_A = '01900000-0000-7000-8000-00000000000a';
const BRANCH_B = '01900000-0000-7000-8000-00000000000b';

const testConfig = parseConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://eye_clinic:eye_clinic_dev@127.0.0.1:5433/eye_clinic_test',
});

const receptionistBranchA: AuthenticatedPrincipal = {
  userId: '01900000-0000-7000-8000-000000000101',
  email: 'receptionist@clinic.example',
  sessionId: '01900000-0000-7000-8000-000000000201',
  assignments: [
    {
      roleId: '01900000-0000-7000-8000-000000000301',
      roleSlug: 'receptionist',
      branchId: BRANCH_A,
      permissions: [HR_PERMISSIONS.STAFF_READ],
    },
  ],
};

const hrManagerBranchA: AuthenticatedPrincipal = {
  userId: '01900000-0000-7000-8000-000000000102',
  email: 'hr-branch-a@clinic.example',
  sessionId: '01900000-0000-7000-8000-000000000202',
  assignments: [
    {
      roleId: '01900000-0000-7000-8000-000000000302',
      roleSlug: 'hr_manager',
      branchId: BRANCH_A,
      permissions: [
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
        PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
      ],
    },
  ],
};

const globalAdmin: AuthenticatedPrincipal = {
  userId: '01900000-0000-7000-8000-000000000103',
  email: 'admin@clinic.example',
  sessionId: '01900000-0000-7000-8000-000000000203',
  assignments: [
    {
      roleId: '01900000-0000-7000-8000-000000000303',
      roleSlug: ADMIN_ROLE_SLUG,
      branchId: null,
      permissions: [
        HR_PERMISSIONS.STAFF_READ,
        HR_PERMISSIONS.STAFF_WRITE,
        PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE,
      ],
    },
  ],
};

describe('platform auth policy and default-deny guards', () => {
  let appToClose: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

  it('denies by default when principal is missing and enforces per-role branch scope', () => {
    expect(hasPermission(null, HR_PERMISSIONS.STAFF_READ, BRANCH_A)).toBe(false);
    expect(hasPermission(hrManagerBranchA, HR_PERMISSIONS.STAFF_WRITE, BRANCH_A)).toBe(true);
    expect(hasPermission(hrManagerBranchA, HR_PERMISSIONS.STAFF_WRITE, BRANCH_B)).toBe(false);
    expect(hasPermission(hrManagerBranchA, HR_PERMISSIONS.STAFF_WRITE, 'all')).toBe(false);
    expect(hasPermission(globalAdmin, HR_PERMISSIONS.STAFF_WRITE, BRANCH_B)).toBe(true);
    expect(hasPermission(globalAdmin, HR_PERMISSIONS.STAFF_WRITE, 'all')).toBe(true);

    expect(getAuthorizedBranchScope(hrManagerBranchA, HR_PERMISSIONS.STAFF_WRITE)).toEqual({
      scope: 'branches',
      branchIds: [BRANCH_A],
    });
    expect(getAuthorizedBranchScope(globalAdmin, HR_PERMISSIONS.STAFF_WRITE)).toEqual({
      scope: 'all',
    });
  });

  it('prevents cross-branch privilege bleed when a user holds different roles in different branches', () => {
    const multiRoleUser: AuthenticatedPrincipal = {
      userId: '01900000-0000-7000-8000-000000000104',
      email: 'floating@clinic.example',
      sessionId: '01900000-0000-7000-8000-000000000204',
      assignments: [
        {
          roleId: 'role-manager',
          roleSlug: 'hr_manager',
          branchId: BRANCH_A,
          permissions: [HR_PERMISSIONS.STAFF_READ, HR_PERMISSIONS.STAFF_WRITE],
        },
        {
          roleId: 'role-viewer',
          roleSlug: 'receptionist',
          branchId: BRANCH_B,
          permissions: [HR_PERMISSIONS.STAFF_READ],
        },
      ],
    };

    expect(hasPermission(multiRoleUser, HR_PERMISSIONS.STAFF_WRITE, BRANCH_A)).toBe(true);
    expect(hasPermission(multiRoleUser, HR_PERMISSIONS.STAFF_READ, BRANCH_B)).toBe(true);
    expect(hasPermission(multiRoleUser, HR_PERMISSIONS.STAFF_WRITE, BRANCH_B)).toBe(false);
  });

  it('enforces role assignment rules (no self-change, admin-only admin grant, admin-only all-branches)', () => {
    // Nobody can change their own role (even global Admin)
    expect(() =>
      assertCanAssignRole({
        actor: globalAdmin,
        targetUserId: globalAdmin.userId,
        targetRoleSlug: 'hr_manager',
        targetBranchId: BRANCH_A,
      }),
    ).toThrow(/own role/i);

    // Non-admin cannot grant admin role
    expect(() =>
      assertCanAssignRole({
        actor: hrManagerBranchA,
        targetUserId: receptionistBranchA.userId,
        targetRoleSlug: ADMIN_ROLE_SLUG,
        targetBranchId: BRANCH_A,
      }),
    ).toThrow(/Admin/i);

    // Non-admin cannot create an all-branches assignment
    expect(() =>
      assertCanAssignRole({
        actor: hrManagerBranchA,
        targetUserId: receptionistBranchA.userId,
        targetRoleSlug: 'receptionist',
        targetBranchId: null,
      }),
    ).toThrow(/all-branches/i);

    // Branch A manager cannot assign roles in Branch B
    expect(() =>
      assertCanAssignRole({
        actor: hrManagerBranchA,
        targetUserId: receptionistBranchA.userId,
        targetRoleSlug: 'receptionist',
        targetBranchId: BRANCH_B,
      }),
    ).toThrow(/permission/i);

    // Branch A manager can assign non-admin role in Branch A
    expect(() =>
      assertCanAssignRole({
        actor: hrManagerBranchA,
        targetUserId: receptionistBranchA.userId,
        targetRoleSlug: 'receptionist',
        targetBranchId: BRANCH_A,
      }),
    ).not.toThrow();

    // Global Admin can grant Admin & all-branches to another user
    expect(() =>
      assertCanAssignRole({
        actor: globalAdmin,
        targetUserId: hrManagerBranchA.userId,
        targetRoleSlug: ADMIN_ROLE_SLUG,
        targetBranchId: null,
      }),
    ).not.toThrow();
  });

  it('refuses unauthenticated (401), wrong role (403), and wrong branch (403) on protected routes', async () => {
    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => true,
    });

    const principals: Record<string, AuthenticatedPrincipal> = {
      receptionist: receptionistBranchA,
      hrBranchA: hrManagerBranchA,
      admin: globalAdmin,
    };

    // Test-only principal injector simulating verified session resolution
    appToClose.addHook('onRequest', async (request) => {
      const testActor = request.headers['x-test-actor'];
      if (typeof testActor === 'string' && principals[testActor]) {
        request.principal = principals[testActor];
      }
    });

    appToClose.post<{ Params: { branchId: string } }>(
      '/api/v1/branches/:branchId/staff',
      {
        preHandler: requirePermission(
          HR_PERMISSIONS.STAFF_WRITE,
          (request) => (request.params as { branchId?: string }).branchId,
        ),
      },
      async (request) => ({ ok: true, branchId: request.params.branchId }),
    );

    // 1. Unauthenticated -> 401
    const unauth = await appToClose.inject({
      method: 'POST',
      url: `/api/v1/branches/${BRANCH_A}/staff`,
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.json().error.code).toBe('UNAUTHORIZED');

    // 2. Wrong role (receptionist only has hr.staff.read, not hr.staff.write) -> 403
    const wrongRole = await appToClose.inject({
      method: 'POST',
      url: `/api/v1/branches/${BRANCH_A}/staff`,
      headers: { 'x-test-actor': 'receptionist' },
    });
    expect(wrongRole.statusCode).toBe(403);
    expect(wrongRole.json().error.code).toBe('FORBIDDEN');

    // 3. Wrong branch (Branch A HR manager attempting Branch B) -> 403
    const wrongBranch = await appToClose.inject({
      method: 'POST',
      url: `/api/v1/branches/${BRANCH_B}/staff`,
      headers: { 'x-test-actor': 'hrBranchA' },
    });
    expect(wrongBranch.statusCode).toBe(403);
    expect(wrongBranch.json().error.code).toBe('FORBIDDEN');

    // 4. Correct role and branch -> 200
    const allowedBranch = await appToClose.inject({
      method: 'POST',
      url: `/api/v1/branches/${BRANCH_A}/staff`,
      headers: { 'x-test-actor': 'hrBranchA' },
    });
    expect(allowedBranch.statusCode).toBe(200);

    // 5. Global admin (all branches) -> 200 on Branch B
    const allowedAdmin = await appToClose.inject({
      method: 'POST',
      url: `/api/v1/branches/${BRANCH_B}/staff`,
      headers: { 'x-test-actor': 'admin' },
    });
    expect(allowedAdmin.statusCode).toBe(200);
  });
});
