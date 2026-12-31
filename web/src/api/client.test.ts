import { afterEach, describe, expect, it } from 'vitest';
import { fetchAuditLogs } from './audit.js';
import {
  adminResetUserMfa,
  changePassword,
  confirmPasswordReset,
  confirmTotpSetup,
  fetchAuthMe,
  fetchPermissionsCatalog,
  loginWithPassword,
  logout,
  verifyMfaChallenge,
} from './auth.js';
import { createBranch, fetchBranchById, fetchBranches, updateBranch } from './branches.js';
import {
  assignUserRole,
  createRole,
  deleteRole,
  fetchRoles,
  fetchUserRoles,
  revokeUserRole,
  updateRole,
} from './roles.js';
import {
  createStaff,
  createStaffLogin,
  deactivateStaff,
  deleteStaffPhoto,
  fetchStaffById,
  fetchStaffList,
  getStaffPhotoUrl,
  reactivateStaff,
  resendStaffInvite,
  resetStaffLogin,
  updateStaff,
  uploadStaffPhoto,
} from './staff.js';
import {
  ApiClientError,
  ApiNetworkError,
  clearCsrfToken,
  CSRF_HEADER_NAME,
  CSRF_SESSION_CHANGED_MESSAGE,
  fetchHealth,
  getCsrfToken,
  isCsrfError,
  NETWORK_ERROR_MESSAGE,
  onCsrfFailure,
  onUnauthorized,
  SESSION_EXPIRED_MESSAGE,
  setCsrfToken,
} from './client.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('web shared API client and in-memory CSRF lifecycle', () => {
  afterEach(() => {
    clearCsrfToken();
  });

  it('parses a valid /api/v1/health response and sends credentials: include without CSRF header on GET', async () => {
    let capturedInit: RequestInit | undefined;
    let capturedUrl: string | undefined;

    setCsrfToken('active-csrf-token');

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return jsonResponse({
        status: 'ok',
        timestamp: '2026-12-28T20:00:00.000Z',
        database: 'up',
      });
    };

    const health = await fetchHealth({ fetchImpl: fakeFetch });
    expect(capturedUrl).toBe('/api/v1/health');
    expect(capturedInit?.credentials).toBe('include');
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers[CSRF_HEADER_NAME]).toBeUndefined();
    expect(health.status).toBe('ok');
    expect(health.database).toBe('up');
  });

  it('throws typed ApiClientError when the server returns a standard error envelope', async () => {
    const fakeFetch: typeof fetch = async () =>
      jsonResponse(
        {
          error: {
            code: 'FORBIDDEN',
            message: 'Access denied',
            requestId: 'req-42',
          },
        },
        403,
      );

    await expect(fetchHealth({ fetchImpl: fakeFetch })).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'Access denied',
      requestId: 'req-42',
    } satisfies Partial<ApiClientError>);
  });

  it('tracks CSRF tokens strictly in memory across login, MFA rotation, password change, and logout', async () => {
    const seenHeaders: Array<{ url: string; method: string; csrf?: string }> = [];
    const userId = '01950000-0000-7000-8000-000000000001';

    const makeFetch = (handler: (url: string, init?: RequestInit) => Response): typeof fetch => {
      return async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenHeaders.push({
          url,
          method: init?.method ?? 'GET',
          csrf: headers[CSRF_HEADER_NAME],
        });
        expect(init?.credentials).toBe('include');
        return handler(url, init);
      };
    };

    // 1. Anonymous login sends no CSRF header and stores returned pending CSRF token
    const loginRes = await loginWithPassword(
      { email: 'doctor@clinic.example', password: 'Strong-Password-2026!' },
      {
        fetchImpl: makeFetch(() =>
          jsonResponse({
            status: 'mfa_challenge_required',
            user: { id: userId, email: 'doctor@clinic.example' },
            csrfToken: 'csrf-pending-1',
          }),
        ),
      },
    );
    expect(loginRes.status).toBe('mfa_challenge_required');
    expect(getCsrfToken()).toBe('csrf-pending-1');
    expect(seenHeaders.at(-1)?.csrf).toBeUndefined();

    // 2. Wrong MFA code (401) MUST NOT clear the live pending session's CSRF token
    await expect(
      verifyMfaChallenge(
        { method: 'totp', code: '000000' },
        {
          fetchImpl: makeFetch(() =>
            jsonResponse(
              { error: { code: 'UNAUTHORIZED', message: 'Invalid MFA code' } },
              401,
            ),
          ),
        },
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-pending-1');
    expect(getCsrfToken()).toBe('csrf-pending-1');

    // 3. Valid MFA verify sends pending CSRF token and rotates in-memory token to new verified token
    await verifyMfaChallenge(
      { method: 'totp', code: '123456' },
      {
        fetchImpl: makeFetch(() =>
          jsonResponse({
            status: 'authenticated',
            user: { id: userId, email: 'doctor@clinic.example' },
            csrfToken: 'csrf-verified-2',
          }),
        ),
      },
    );
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-pending-1');
    expect(getCsrfToken()).toBe('csrf-verified-2');

    // 4. confirmTotpSetup rotates CSRF token when present (pending_setup completion)
    await confirmTotpSetup('654321', {
      fetchImpl: makeFetch(() =>
        jsonResponse({
          enabled: true,
          recoveryCodes: null,
          csrfToken: 'csrf-verified-3',
        }),
      ),
    });
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-verified-2');
    expect(getCsrfToken()).toBe('csrf-verified-3');

    // 5. changePassword rotates CSRF token
    await changePassword(
      { newPassword: 'Brand-New-Password-2027!' },
      {
        fetchImpl: makeFetch(() =>
          jsonResponse({
            message: 'Password updated',
            csrfToken: 'csrf-verified-4',
          }),
        ),
      },
    );
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-verified-3');
    expect(getCsrfToken()).toBe('csrf-verified-4');

    // 6. logout sends active CSRF token and clears in-memory token
    await logout({
      fetchImpl: makeFetch(() => jsonResponse({ message: 'Logged out' })),
    });
    expect(seenHeaders.at(-1)?.csrf).toBe('csrf-verified-4');
    expect(getCsrfToken()).toBeNull();
  });

  it('refreshes CSRF token from /auth/me and clears it on /auth/me 401 or password-reset confirm', async () => {
    const userId = '01950000-0000-7000-8000-000000000002';

    const me = await fetchAuthMe({
      fetchImpl: async () =>
        jsonResponse({
          authenticated: true,
          mfaStatus: 'verified',
          user: { id: userId, email: 'nurse@clinic.example' },
          assignments: [],
          mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
          reauthenticatedUntil: null,
          csrfToken: 'csrf-from-me',
        }),
    });
    expect(me?.user.email).toBe('nurse@clinic.example');
    expect(getCsrfToken()).toBe('csrf-from-me');

    // 401 on /auth/me clears CSRF token and returns null
    const anonymous = await fetchAuthMe({
      fetchImpl: async () =>
        jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401),
    });
    expect(anonymous).toBeNull();
    expect(getCsrfToken()).toBeNull();

    // confirmPasswordReset clears any active CSRF token
    setCsrfToken('stale-token');
    await confirmPasswordReset(
      { token: 'a-valid-one-time-reset-token-value', newPassword: 'Fresh-Password-2027!' },
      { fetchImpl: async () => jsonResponse({ message: 'Password has been updated' }) },
    );
    expect(getCsrfToken()).toBeNull();
  });

  it('sends email address (not UUID) to POST /api/v1/auth/admin/mfa/reset with CSRF header', async () => {
    setCsrfToken('admin-csrf-token');
    let capturedUrl = '';
    let capturedBody = '';
    let capturedCsrf: string | undefined;

    const res = await adminResetUserMfa(
      { email: 'lost-phone@clinic.example', reason: 'Lost phone at reception' },
      {
        fetchImpl: async (input, init) => {
          capturedUrl = String(input);
          capturedBody = String(init?.body ?? '');
          capturedCsrf = (init?.headers as Record<string, string>)[CSRF_HEADER_NAME];
          return jsonResponse({
            message: 'User MFA has been reset',
            email: 'lost-phone@clinic.example',
            deletedSessions: 2,
          });
        },
      },
    );

    expect(capturedUrl).toBe('/api/v1/auth/admin/mfa/reset');
    expect(JSON.parse(capturedBody)).toEqual({
      email: 'lost-phone@clinic.example',
      reason: 'Lost phone at reception',
    });
    expect(capturedCsrf).toBe('admin-csrf-token');
    expect(res).toEqual({
      message: 'User MFA has been reset',
      email: 'lost-phone@clinic.example',
      deletedSessions: 2,
    });
  });

  it('fetches the code-defined permission catalogue via GET /api/v1/permissions', async () => {
    let capturedUrl = '';
    const res = await fetchPermissionsCatalog({
      fetchImpl: async (input) => {
        capturedUrl = String(input);
        return jsonResponse({
          permissions: [
            {
              key: 'hr.staff.read',
              module: 'hr',
              label: 'Read staff',
              description: 'View staff directory.',
            },
          ],
        });
      },
    });
    expect(capturedUrl).toBe('/api/v1/permissions');
    expect(res.permissions).toHaveLength(1);
    expect(res.permissions[0]?.key).toBe('hr.staff.read');
  });

  it('calls branches GET/POST/PATCH endpoints with query parameters and CSRF headers on writes', async () => {
    setCsrfToken('branches-csrf-token');
    const branchId = '01950000-0000-7000-8000-000000000099';
    const sampleBranch = {
      id: branchId,
      code: 'MAIN',
      name: 'Main Eye Clinic',
      address: '100 Vision Way',
      phone: '+1 555-0100',
      isActive: true,
      createdAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
    };

    const calls: Array<{ url: string; method: string; csrf?: string; body?: string }> = [];
    const makeFetch = (payload: unknown): typeof fetch => async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        csrf: headers[CSRF_HEADER_NAME],
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return jsonResponse(payload);
    };

    const listRes = await fetchBranches(
      { page: 2, pageSize: 10, isActive: true, search: 'Main' },
      {
        fetchImpl: makeFetch({
          items: [sampleBranch],
          pagination: { page: 2, pageSize: 10, total: 11, totalPages: 2 },
        }),
      },
    );
    expect(listRes.items[0]?.name).toBe('Main Eye Clinic');
    expect(calls.at(-1)).toEqual({
      url: '/api/v1/branches?page=2&pageSize=10&isActive=true&search=Main',
      method: 'GET',
      csrf: undefined,
      body: undefined,
    });

    const detailRes = await fetchBranchById(branchId, { fetchImpl: makeFetch(sampleBranch) });
    expect(detailRes.code).toBe('MAIN');
    expect(calls.at(-1)?.csrf).toBeUndefined();

    await createBranch(
      { code: 'MAIN', name: 'Main Eye Clinic', address: '100 Vision Way', phone: '+1 555-0100' },
      { fetchImpl: makeFetch(sampleBranch) },
    );
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe('/api/v1/branches');
    expect(calls.at(-1)?.csrf).toBe('branches-csrf-token');

    await updateBranch(
      branchId,
      { isActive: false },
      { fetchImpl: makeFetch({ ...sampleBranch, isActive: false }) },
    );
    expect(calls.at(-1)?.method).toBe('PATCH');
    expect(calls.at(-1)?.url).toBe(`/api/v1/branches/${branchId}`);
    expect(calls.at(-1)?.csrf).toBe('branches-csrf-token');
    expect(JSON.parse(calls.at(-1)?.body ?? '{}')).toEqual({ isActive: false });
  });

  it('calls staff GET/POST/PATCH endpoints with branch/status/search filters and CSRF headers on writes', async () => {
    setCsrfToken('staff-csrf-token');
    const branchId = '01950000-0000-7000-8000-000000000099';
    const staffId = '01950000-0000-7000-8000-000000000199';
    const sampleStaffSummary = {
      id: staffId,
      branchId,
      branchCode: 'MAIN',
      branchName: 'Main Eye Clinic',
      userId: null,
      employeeCode: 'EMP-001',
      firstName: 'Ada',
      middleName: null,
      lastName: 'Lovelace',
      email: 'ada@clinic.example',
      phone: '+1 555-0100',
      jobTitle: 'Optometrist',
      department: 'Clinical',
      employmentType: 'full_time' as const,
      managerStaffId: null,
      manager: null,
      hireDate: '2026-01-15',
      probationEndDate: null,
      emergencyContactName: null,
      emergencyContactRelationship: null,
      emergencyContactPhone: null,
      photoVersion: null,
      isActive: true,
      deactivatedAt: null,
      loginStatus: { state: 'none' as const, userId: null, loginEmail: null },
      createdAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
    };
    const sampleStaff = {
      ...sampleStaffSummary,
      canReadSensitive: true,
      dateOfBirth: '1990-05-12',
      gender: 'female' as const,
      residentialAddress: '12 Vision Way',
      personalEmail: 'ada.personal@example.org',
      nationalIdNumber: 'GHA-123456789-0',
    };

    const calls: Array<{ url: string; method: string; csrf?: string; body?: string }> = [];
    const makeFetch = (payload: unknown): typeof fetch => async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        csrf: headers[CSRF_HEADER_NAME],
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return jsonResponse(payload);
    };

    const listRes = await fetchStaffList(
      { page: 1, pageSize: 20, branchId, isActive: true, search: 'Ada' },
      {
        fetchImpl: makeFetch({
          items: [sampleStaffSummary],
          pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        }),
      },
    );
    expect(listRes.items[0]?.employeeCode).toBe('EMP-001');
    expect(calls.at(-1)).toEqual({
      url: `/api/v1/staff?page=1&pageSize=20&branchId=${branchId}&isActive=true&search=Ada`,
      method: 'GET',
      csrf: undefined,
      body: undefined,
    });

    const detailRes = await fetchStaffById(staffId, { fetchImpl: makeFetch(sampleStaff) });
    expect(detailRes.firstName).toBe('Ada');
    expect(calls.at(-1)?.csrf).toBeUndefined();

    await createStaff(
      {
        branchId,
        employeeCode: 'EMP-001',
        firstName: 'Ada',
        lastName: 'Lovelace',
        jobTitle: 'Optometrist',
      },
      { fetchImpl: makeFetch(sampleStaff) },
    );
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe('/api/v1/staff');
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');

    await updateStaff(
      staffId,
      { jobTitle: 'Lead Optometrist' },
      { fetchImpl: makeFetch({ ...sampleStaff, jobTitle: 'Lead Optometrist' }) },
    );
    expect(calls.at(-1)?.method).toBe('PATCH');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');
    expect(JSON.parse(calls.at(-1)?.body ?? '{}')).toEqual({ jobTitle: 'Lead Optometrist' });

    const invitedStaff = {
      ...sampleStaff,
      userId: '01950000-0000-7000-8000-000000000299',
      loginStatus: {
        state: 'invited' as const,
        userId: '01950000-0000-7000-8000-000000000299',
        loginEmail: 'ada@clinic.example',
      },
    };
    const inviteResponse = {
      staff: invitedStaff,
      inviteExpiresAt: '2027-01-02T10:00:00.000Z',
      inviteEmailSent: true,
      warning: null,
      message: 'Login created and 72-hour invite email sent.',
    };

    const createdLogin = await createStaffLogin(
      staffId,
      { email: 'ada@clinic.example' },
      { fetchImpl: makeFetch(inviteResponse) },
    );
    expect(createdLogin.staff.loginStatus.state).toBe('invited');
    expect(createdLogin.inviteEmailSent).toBe(true);
    expect(createdLogin.warning).toBeNull();
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}/login`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');
    expect(JSON.parse(calls.at(-1)?.body ?? '{}')).toEqual({ email: 'ada@clinic.example' });

    const failedResendResponse = {
      staff: invitedStaff,
      inviteExpiresAt: '2027-01-02T10:00:00.000Z',
      inviteEmailSent: false,
      warning: 'Invite email was not sent — use Resend invite to try again.',
      message: 'Invite email was not sent — use Resend invite to try again.',
    };
    const resent = await resendStaffInvite(staffId, { fetchImpl: makeFetch(failedResendResponse) });
    expect(resent.inviteExpiresAt).toBe('2027-01-02T10:00:00.000Z');
    expect(resent.inviteEmailSent).toBe(false);
    expect(resent.warning).toContain('Resend');
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}/login/resend-invite`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');

    const deactRes = await deactivateStaff(
      staffId,
      { reason: 'Offboarding' },
      {
        fetchImpl: makeFetch({
          staff: { ...invitedStaff, isActive: false, deactivatedAt: '2026-12-30T10:00:00.000Z' },
          disabledLogin: true,
          deletedSessions: 2,
          voidedAuthLinks: 1,
          deletedChallenges: 0,
          message: 'Deactivated.',
        }),
      },
    );
    expect(deactRes.disabledLogin).toBe(true);
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}/deactivate`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');

    // Photo URL + binary upload/delete send CSRF token and proper Content-Type
    expect(getStaffPhotoUrl(staffId, 'abc123')).toBe(`/api/v1/staff/${staffId}/photo?v=abc123`);
    let photoUploadContentType: string | undefined;
    let photoUploadCsrf: string | undefined;
    let photoUploadMethod: string | undefined;
    const uploadedMeta = await uploadStaffPhoto(
      staffId,
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
      {
        fetchImpl: async (_input, init) => {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          photoUploadContentType = headers['Content-Type'];
          photoUploadCsrf = headers[CSRF_HEADER_NAME];
          photoUploadMethod = init?.method;
          return jsonResponse({
            staffId,
            photoVersion: 'deadbeef01234567',
            contentType: 'image/webp',
            byteSize: 4096,
            updatedAt: '2026-12-30T11:00:00.000Z',
          });
        },
      },
    );
    expect(photoUploadMethod).toBe('PUT');
    expect(photoUploadContentType).toBe('image/png');
    expect(photoUploadCsrf).toBe('staff-csrf-token');
    expect(uploadedMeta.photoVersion).toBe('deadbeef01234567');

    const deletedMeta = await deleteStaffPhoto(staffId, {
      fetchImpl: makeFetch({ staffId, photoVersion: null, deleted: true }),
    });
    expect(deletedMeta.deleted).toBe(true);
    expect(calls.at(-1)?.method).toBe('DELETE');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}/photo`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');

    const reactRes = await reactivateStaff(
      staffId,
      { reason: 'Returned' },
      {
        fetchImpl: makeFetch({
          staff: invitedStaff,
          reactivatedLogin: true,
          removedRoleCount: 2,
          message: 'Reactivated.',
        }),
      },
    );
    expect(reactRes.removedRoleCount).toBe(2);
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}/reactivate`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');

    const resetRes = await resetStaffLogin(
      staffId,
      { email: 'right@clinic.example', reason: 'Wrong recipient' },
      {
        fetchImpl: makeFetch({
          staff: { ...invitedStaff, email: 'right@clinic.example' },
          previousEmail: 'ada@clinic.example',
          newEmail: 'right@clinic.example',
          removedTotp: true,
          removedPasskeyCount: 1,
          removedRecoveryCodeCount: 10,
          deletedSessions: 1,
          voidedAuthLinks: 2,
          deletedChallenges: 1,
          inviteExpiresAt: '2027-01-02T10:00:00.000Z',
          inviteEmailSent: true,
          warning: null,
          message: 'Login reset.',
        }),
      },
    );
    expect(resetRes.newEmail).toBe('right@clinic.example');
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe(`/api/v1/staff/${staffId}/login/reset`);
    expect(calls.at(-1)?.csrf).toBe('staff-csrf-token');
  });

  it('calls roles CRUD and user role assignment/revocation endpoints with CSRF headers on writes', async () => {
    setCsrfToken('roles-csrf-token');
    const roleId = '01950000-0000-7000-8000-000000000501';
    const userId = '01950000-0000-7000-8000-000000000601';
    const branchId = '01950000-0000-7000-8000-000000000701';
    const assignmentId = '01950000-0000-7000-8000-000000000801';

    const sampleRole = {
      id: roleId,
      slug: 'optometry_lead',
      name: 'Optometry Lead',
      description: 'Clinical lead',
      isSystem: false,
      requireMfa: false,
      permissions: ['hr.staff.read' as const],
      assignedUserCount: 0,
      createdAt: '2026-12-30T09:00:00.000Z',
      updatedAt: '2026-12-30T09:00:00.000Z',
    };

    const sampleAssignment = {
      id: assignmentId,
      userId,
      roleId,
      roleSlug: 'optometry_lead',
      roleName: 'Optometry Lead',
      requireMfa: true,
      permissions: ['hr.staff.read' as const],
      branchId,
      branchCode: 'MAIN',
      branchName: 'Main Clinic',
      assignedBy: null,
      createdAt: '2026-12-30T09:00:00.000Z',
    };

    const calls: Array<{ url: string; method: string; csrf?: string; body?: string }> = [];
    const makeFetch = (payload: unknown): typeof fetch => async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        csrf: headers[CSRF_HEADER_NAME],
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return jsonResponse(payload);
    };

    const listRes = await fetchRoles(
      { page: 1, pageSize: 20, search: 'Optometry' },
      {
        fetchImpl: makeFetch({
          items: [sampleRole],
          pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        }),
      },
    );
    expect(listRes.items[0]?.slug).toBe('optometry_lead');
    expect(calls.at(-1)?.url).toBe('/api/v1/roles?page=1&pageSize=20&search=Optometry');
    expect(calls.at(-1)?.csrf).toBeUndefined();

    await createRole(
      { slug: 'optometry_lead', name: 'Optometry Lead', permissions: ['hr.staff.read'] },
      { fetchImpl: makeFetch(sampleRole) },
    );
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe('/api/v1/roles');
    expect(calls.at(-1)?.csrf).toBe('roles-csrf-token');

    const updated = await updateRole(
      roleId,
      { requireMfa: true },
      { fetchImpl: makeFetch({ ...sampleRole, requireMfa: true, terminatedSessions: 2 }) },
    );
    expect(updated.terminatedSessions).toBe(2);
    expect(calls.at(-1)?.method).toBe('PATCH');
    expect(calls.at(-1)?.url).toBe(`/api/v1/roles/${roleId}`);
    expect(calls.at(-1)?.csrf).toBe('roles-csrf-token');

    await deleteRole(roleId, {
      fetchImpl: makeFetch({ deleted: true, roleId }),
    });
    expect(calls.at(-1)?.method).toBe('DELETE');
    expect(calls.at(-1)?.url).toBe(`/api/v1/roles/${roleId}`);
    expect(calls.at(-1)?.csrf).toBe('roles-csrf-token');

    const userRolesRes = await fetchUserRoles(userId, {
      fetchImpl: makeFetch({ userId, assignments: [sampleAssignment] }),
    });
    expect(userRolesRes.assignments[0]?.branchName).toBe('Main Clinic');
    expect(calls.at(-1)?.csrf).toBeUndefined();

    const assignRes = await assignUserRole(
      userId,
      { roleId, branchId, expectedLoginEmail: 'invited@clinic.example' },
      { fetchImpl: makeFetch({ assignment: sampleAssignment, terminatedSessions: 1 }) },
    );
    expect(assignRes.terminatedSessions).toBe(1);
    expect(calls.at(-1)?.method).toBe('POST');
    expect(calls.at(-1)?.url).toBe(`/api/v1/users/${userId}/roles`);
    expect(calls.at(-1)?.csrf).toBe('roles-csrf-token');
    expect(JSON.parse(calls.at(-1)?.body ?? '{}')).toEqual({
      roleId,
      branchId,
      expectedLoginEmail: 'invited@clinic.example',
    });

    const revokeRes = await revokeUserRole(userId, assignmentId, {
      fetchImpl: makeFetch({
        revoked: true,
        assignmentId,
        userId,
        roleId,
        branchId,
      }),
    });
    expect(revokeRes.revoked).toBe(true);
    expect(calls.at(-1)?.method).toBe('DELETE');
    expect(calls.at(-1)?.url).toBe(`/api/v1/users/${userId}/roles/${assignmentId}`);
    expect(calls.at(-1)?.csrf).toBe('roles-csrf-token');
  });

  it('calls GET /api/v1/audit-logs with strict query parameters and no CSRF header', async () => {
    setCsrfToken('audit-csrf-token');
    const branchId = '01950000-0000-7000-8000-000000000101';
    let capturedUrl = '';
    let capturedCsrf: string | undefined;

    const sampleResponse = {
      items: [
        {
          id: '01950000-0000-7000-8000-000000000901',
          createdAt: '2026-12-30T11:30:00.000Z',
          action: 'hr.staff.updated',
          outcome: 'success' as const,
          actorUserId: null,
          actorEmail: null,
          branchId,
          branchCode: 'MAIN',
          branchName: 'Main Clinic',
          targetType: 'staff',
          targetId: null,
          transferFromBranch: null,
          transferToBranch: null,
          metadata: {},
          ipAddress: null,
          userAgent: null,
          requestId: null,
        },
      ],
      pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 },
    };

    const res = await fetchAuditLogs(
      {
        page: 1,
        pageSize: 25,
        branchId,
        globalOnly: false,
        action: 'hr.staff',
        outcome: 'success',
        targetType: 'staff',
        from: '2026-12-01',
        to: '2026-12-30',
      },
      {
        fetchImpl: async (input, init) => {
          capturedUrl = String(input);
          capturedCsrf = (init?.headers as Record<string, string>)[CSRF_HEADER_NAME];
          return jsonResponse(sampleResponse);
        },
      },
    );

    expect(res.items).toHaveLength(1);
    expect(capturedCsrf).toBeUndefined();
    expect(capturedUrl).toBe(
      `/api/v1/audit-logs?page=1&pageSize=25&branchId=${branchId}&globalOnly=false&action=hr.staff&outcome=success&targetType=staff&from=2026-12-01&to=2026-12-30`,
    );
  });

  it('does not retry on CSRF failure, clears stale token, notifies session reload listeners, and shows plain message', async () => {
    setCsrfToken('stale-csrf-token');
    let fetchCalls = 0;
    const notifications: ApiClientError[] = [];
    const unsubscribe = onCsrfFailure((err) => {
      notifications.push(err);
    });

    try {
      let thrown: unknown;
      try {
        await createBranch(
          { code: 'EAST', name: 'East Clinic' },
          {
            fetchImpl: async () => {
              fetchCalls += 1;
              return jsonResponse(
                { error: { code: 'FORBIDDEN', message: 'Invalid or missing CSRF token' } },
                403,
              );
            },
          },
        );
      } catch (err) {
        thrown = err;
      }

      // Strictly 1 call — NEVER retries the state-changing action
      expect(fetchCalls).toBe(1);
      expect(thrown).toBeInstanceOf(ApiClientError);
      expect(isCsrfError(thrown)).toBe(true);
      expect((thrown as ApiClientError).message).toBe(CSRF_SESSION_CHANGED_MESSAGE);
      expect((thrown as ApiClientError).message).toContain('another tab');
      expect(getCsrfToken()).toBeNull();
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toBe(thrown);

      // Ordinary non-CSRF 403 FORBIDDEN must NOT trigger CSRF listener or clear the live token
      setCsrfToken('live-csrf-token');
      await expect(
        createBranch(
          { code: 'WEST', name: 'West Clinic' },
          {
            fetchImpl: async () =>
              jsonResponse(
                { error: { code: 'FORBIDDEN', message: 'Only an Admin can create branches' } },
                403,
              ),
          },
        ),
      ).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
        message: 'Only an Admin can create branches',
        isCsrfFailure: false,
      });
      expect(notifications).toHaveLength(1);
      expect(getCsrfToken()).toBe('live-csrf-token');
    } finally {
      unsubscribe();
    }
  });

  it('converts fetch network errors into a plain ApiNetworkError while preserving AbortError', async () => {
    for (const rawMessage of [
      'Failed to fetch',
      'Load failed',
      'NetworkError when attempting to fetch resource.',
    ]) {
      let caught: unknown;
      try {
        await fetchHealth({
          fetchImpl: async () => {
            throw new TypeError(rawMessage);
          },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiNetworkError);
      expect((caught as Error).message).toBe(NETWORK_ERROR_MESSAGE);
      expect((caught as Error).message).not.toContain('Failed to fetch');
    }

    const abortErr = new DOMException('The operation was aborted.', 'AbortError');
    await expect(
      fetchHealth({
        fetchImpl: async () => {
          throw abortErr;
        },
      }),
    ).rejects.toBe(abortErr);
  });

  it('notifies onUnauthorized and clears CSRF on session-expired 401 while ignoring wrong-credential 401s', async () => {
    const events: ApiClientError[] = [];
    const unsubscribe = onUnauthorized((err) => events.push(err));
    try {
      // 1. Protected API 401 clears CSRF token and fires onUnauthorized
      setCsrfToken('active-csrf');
      await expect(
        fetchBranches(
          {},
          {
            fetchImpl: async () =>
              jsonResponse(
                { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
                401,
              ),
          },
        ),
      ).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
      expect(getCsrfToken()).toBeNull();
      expect(events).toHaveLength(1);
      expect(SESSION_EXPIRED_MESSAGE).toContain('sign in again');

      // 2. Wrong MFA code 401 MUST NOT fire onUnauthorized or clear pending CSRF
      setCsrfToken('pending-csrf');
      await expect(
        verifyMfaChallenge(
          { method: 'totp', code: '000000' },
          {
            fetchImpl: async () =>
              jsonResponse(
                { error: { code: 'UNAUTHORIZED', message: 'Invalid MFA code' } },
                401,
              ),
          },
        ),
      ).rejects.toMatchObject({ status: 401 });
      expect(getCsrfToken()).toBe('pending-csrf');
      expect(events).toHaveLength(1);

      // 3. Expired session during MFA verify ("Authentication required") DOES fire onUnauthorized
      await expect(
        verifyMfaChallenge(
          { method: 'totp', code: '123456' },
          {
            fetchImpl: async () =>
              jsonResponse(
                { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
                401,
              ),
          },
        ),
      ).rejects.toMatchObject({ status: 401 });
      expect(getCsrfToken()).toBeNull();
      expect(events).toHaveLength(2);

      // 4. fetchAuthMe, loginWithPassword, and logout suppress onUnauthorized
      await expect(
        loginWithPassword(
          { email: 'a@b.com', password: 'wrong' },
          {
            fetchImpl: async () =>
              jsonResponse(
                { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } },
                401,
              ),
          },
        ),
      ).rejects.toMatchObject({ status: 401 });
      const me = await fetchAuthMe({
        fetchImpl: async () =>
          jsonResponse(
            { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
            401,
          ),
      });
      expect(me).toBeNull();
      await expect(
        logout({
          fetchImpl: async () =>
            jsonResponse(
              { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
              401,
            ),
        }),
      ).rejects.toMatchObject({ status: 401 });
      expect(events).toHaveLength(2);
    } finally {
      unsubscribe();
    }
  });
});
