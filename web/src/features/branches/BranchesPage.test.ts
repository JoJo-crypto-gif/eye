import {
  ADMIN_ROLE_SLUG,
  PLATFORM_PERMISSIONS,
  type AuthMeResponse,
  type BranchListResponse,
} from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BranchesPage } from './BranchesPage.js';

const sampleBranches: BranchListResponse = {
  items: [
    {
      id: '01950000-0000-7000-8000-000000000101',
      code: 'MAIN',
      name: 'Main Eye Clinic',
      address: '120 Vision Way, Suite 200',
      phone: '+1 (555) 010-2000',
      isActive: true,
      createdAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
    },
    {
      id: '01950000-0000-7000-8000-000000000102',
      code: 'WEST',
      name: 'West Annex',
      address: null,
      phone: null,
      isActive: false,
      createdAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
    },
  ],
  pagination: {
    page: 1,
    pageSize: 20,
    total: 2,
    totalPages: 1,
  },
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
      permissions: [PLATFORM_PERMISSIONS.BRANCHES_READ, PLATFORM_PERMISSIONS.BRANCHES_MANAGE],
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
      roleId: '01950000-0000-7000-8000-000000000011',
      roleSlug: 'hr',
      branchId: '01950000-0000-7000-8000-000000000101',
      branchName: 'Main Eye Clinic',
      permissions: [PLATFORM_PERMISSIONS.BRANCHES_READ],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const staffMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000003', email: 'staff@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000012',
      roleSlug: 'staff',
      branchId: '01950000-0000-7000-8000-000000000101',
      branchName: 'Main Eye Clinic',
      permissions: [],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

describe('BranchesPage UI', () => {
  it('renders an accessible responsive table with Add/Edit controls for global Admin', () => {
    const html = renderToStaticMarkup(
      createElement(BranchesPage, {
        me: adminMe,
        onNavigate: () => {},
        initialData: sampleBranches,
      }),
    );

    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby="branches-table-caption"');
    expect(html).toContain('<caption id="branches-table-caption"');
    expect(html).toContain('<th scope="col">Branch</th>');
    expect(html).toContain('<th scope="row">Main Eye Clinic</th>');
    expect(html).toContain('MAIN');
    expect(html).toContain('120 Vision Way, Suite 200');
    expect(html).toContain('+1 (555) 010-2000');
    expect(html).toContain('West Annex');
    expect(html).toContain('Active');
    expect(html).toContain('Inactive');
    expect(html).toContain('Add branch');
    expect(html).toContain('>Edit<');
    expect(html).toContain('<dialog');
    expect(html).toContain('<h2 id=');
    expect(html).not.toContain('<h1 id=');
    expect(html).toContain('Page 1 of 1 · 2 branches');
    expect(html).not.toContain('branch<!--');
  });

  it('renders read-only branches table without Add/Edit controls for non-Admin with platform.branches.read', () => {
    const html = renderToStaticMarkup(
      createElement(BranchesPage, {
        me: hrMe,
        onNavigate: () => {},
        initialData: {
          items: [sampleBranches.items[0]!],
          pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        },
      }),
    );

    expect(html).toContain('Main Eye Clinic');
    expect(html).toContain('120 Vision Way, Suite 200');
    expect(html).toContain('Page 1 of 1 · 1 branch');
    expect(html).not.toContain('Add branch');
    expect(html).not.toContain('>Edit<');
    expect(html).not.toContain('<dialog');
  });

  it('renders an access-required notice instead of table for users without platform.branches.read', () => {
    const html = renderToStaticMarkup(
      createElement(BranchesPage, {
        me: staffMe,
        onNavigate: () => {},
      }),
    );

    expect(html).toContain('Branches access required');
    expect(html).not.toContain('<table');
  });

  it('never shows an empty-list message when loading branches fails', () => {
    const html = renderToStaticMarkup(
      createElement(BranchesPage, {
        me: adminMe,
        onNavigate: () => {},
        initialError: 'Unable to reach the clinic server.',
      }),
    );

    expect(html).toContain('Unable to reach the clinic server.');
    expect(html).toContain('Could not load clinic branches.');
    expect(html).toContain('>Retry<');
    expect(html).not.toContain('No clinic branches found.');
    expect(html).not.toContain('No branches match your filters.');
  });
});
