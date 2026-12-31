import {
  ADMIN_ROLE_SLUG,
  PLATFORM_PERMISSIONS,
  type AuditLogEntry,
  type AuditLogListResponse,
  type AuthMeResponse,
} from '@eye-clinic/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AuditDetailDialog,
  formatAuditBranchScope,
  formatAuditTimestamp,
} from './AuditDetailDialog.js';
import { AuditLogPage, TARGET_TYPE_OPTIONS } from './AuditLogPage.js';

const BRANCH_A = '01950000-0000-7000-8000-000000000101';
const BRANCH_B = '01950000-0000-7000-8000-000000000102';

const adminMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000001', email: 'admin@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000501',
      roleSlug: ADMIN_ROLE_SLUG,
      branchId: null,
      branchName: null,
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
      ],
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
      roleId: '01950000-0000-7000-8000-000000000502',
      roleSlug: 'hr',
      branchId: BRANCH_A,
      branchName: 'Main Clinic',
      permissions: [
        PLATFORM_PERMISSIONS.BRANCHES_READ,
        PLATFORM_PERMISSIONS.AUDIT_LOGS_READ,
      ],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const branchManagerMe: AuthMeResponse = {
  authenticated: true,
  mfaStatus: 'verified',
  user: { id: '01950000-0000-7000-8000-000000000003', email: 'bm@clinic.example' },
  assignments: [
    {
      roleId: '01950000-0000-7000-8000-000000000503',
      roleSlug: 'branch_manager',
      branchId: BRANCH_A,
      branchName: 'Main Clinic',
      permissions: [PLATFORM_PERMISSIONS.BRANCHES_READ],
    },
  ],
  mfa: { totpEnabled: false, passkeyCount: 0, mfaRequiredByRole: false },
  reauthenticatedUntil: null,
  csrfToken: 'test-csrf',
};

const sampleBranches = [
  { id: BRANCH_A, code: 'MAIN', name: 'Main Clinic', isActive: true },
  { id: BRANCH_B, code: 'NORTH', name: 'North Clinic', isActive: true },
];

const transferEntryAdmin: AuditLogEntry = {
  id: '01950000-0000-7000-8000-000000000901',
  createdAt: '2026-12-30T11:30:00.000Z',
  action: 'hr.staff.updated',
  outcome: 'success',
  actorUserId: adminMe.user.id,
  actorEmail: 'admin@clinic.example',
  branchId: BRANCH_B,
  branchCode: 'NORTH',
  branchName: 'North Clinic',
  targetType: 'staff',
  targetId: '01950000-0000-7000-8000-000000000801',
  transferFromBranch: { id: BRANCH_A, code: 'MAIN', name: 'Main Clinic' },
  transferToBranch: { id: BRANCH_B, code: 'NORTH', name: 'North Clinic' },
  metadata: {
    transferred: true,
    fromBranchId: BRANCH_A,
    toBranchId: BRANCH_B,
    after: { firstName: 'Ada', lastName: 'Lovelace' },
  },
  ipAddress: '203.0.113.42',
  userAgent: 'ClinicBrowser/2.0',
  requestId: 'req-transfer-1',
};

const transferEntryRedactedHr: AuditLogEntry = {
  ...transferEntryAdmin,
  metadata: {
    staffName: 'Ada Lovelace',
    fromBranchId: BRANCH_A,
    toBranchId: BRANCH_B,
  },
  ipAddress: null,
  userAgent: null,
};

const sampleListAdmin: AuditLogListResponse = {
  items: [transferEntryAdmin],
  pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 },
};

const sampleListHr: AuditLogListResponse = {
  items: [transferEntryRedactedHr],
  pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 },
};

describe('AuditLogPage and AuditDetailDialog', () => {
  it('renders accessible Audit Log table for global Admin with Global events option, transfer badge, and Admin-only IP/User-Agent details', () => {
    expect(formatAuditBranchScope(transferEntryAdmin)).toBe('Main Clinic → North Clinic');

    const html = renderToStaticMarkup(
      createElement(AuditLogPage, {
        me: adminMe,
        onNavigate: () => {},
        initialData: sampleListAdmin,
        initialBranches: sampleBranches,
        initialSelectedEntry: transferEntryAdmin,
      }),
    );

    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby="audit-table-caption"');
    expect(html).toContain('All branches &amp; global');
    expect(html).not.toContain('All events (global &amp; branches)');
    expect(html).toContain('audit-scope-select');
    expect(html).toContain('Global events only');
    expect(html).toContain('hr.staff.updated');
    expect(html).toContain('2026-12-30 11:30:00 GMT');
    expect(html).not.toContain('2026-12-30 11:30:00 UTC');
    expect(html).toContain('Ada Lovelace');
    expect(html).toContain('Main Clinic → North Clinic');
    expect(html).toContain('Transfer');
    expect(html).toContain('Page 1 of 1 · 1 entry');
    expect(html).not.toContain('entr<!--');
    expect(html).toContain('IP address');
    expect(html).toContain('203.0.113.42');
    expect(html).toContain('User-Agent');
    expect(html).toContain('ClinicBrowser/2.0');

    // AuditDetailDialog uses <h2> (not <h1>) and scrollable flex layout with pinned footer
    expect(html).toContain('<h2 id=');
    expect(html).not.toContain('<h1 id=');
    expect(html).toContain('audit-dialog-scroll');
    expect(html).toContain('audit-dialog-actions');

    // TARGET_TYPE_OPTIONS only includes real audit target types (no session/passkey/totp)
    expect(TARGET_TYPE_OPTIONS.map((opt) => opt.value)).toEqual([
      '',
      'staff',
      'user',
      'role',
      'branch',
    ]);
    expect(html).not.toContain('>Session<');
    expect(html).not.toContain('>Passkey<');
    expect(html).not.toContain('>TOTP<');

    // Reset button is visible whenever From/To date inputs have pending values (e.g. invalid From > To)
    const pendingDatesHtml = renderToStaticMarkup(
      createElement(AuditLogPage, {
        me: adminMe,
        onNavigate: () => {},
        initialData: {
          ...sampleListAdmin,
          pagination: { page: 1, pageSize: 25, total: 2, totalPages: 1 },
        },
        initialBranches: sampleBranches,
        initialFromInput: '2026-12-30',
        initialToInput: '2026-12-01',
      }),
    );
    expect(pendingDatesHtml).toContain('>Reset<');
    expect(pendingDatesHtml).toContain('Page 1 of 1 · 2 entries');
  });

  it('hides Global events option and omits IP/User-Agent for non-Admin HR Manager, and denies roles without audit.logs.read', () => {
    const hrHtml = renderToStaticMarkup(
      createElement(AuditLogPage, {
        me: hrMe,
        onNavigate: () => {},
        initialData: sampleListHr,
        initialBranches: sampleBranches,
      }),
    );

    expect(hrHtml).toContain('Main Clinic → North Clinic');
    expect(hrHtml).toContain('Ada Lovelace');
    expect(hrHtml).not.toContain('Global events only');

    const hrDialogHtml = renderToStaticMarkup(
      createElement(AuditDetailDialog, {
        entry: transferEntryRedactedHr,
        onClose: () => {},
      }),
    );
    expect(hrDialogHtml).toContain('Audit entry details');
    expect(hrDialogHtml).toContain('Ada Lovelace');
    expect(hrDialogHtml).not.toContain('IP address');
    expect(hrDialogHtml).not.toContain('User-Agent');

    const deniedHtml = renderToStaticMarkup(
      createElement(AuditLogPage, {
        me: branchManagerMe,
        onNavigate: () => {},
      }),
    );
    expect(deniedHtml).toContain('Audit log access required');
    expect(deniedHtml).not.toContain('<table');
  });

  it('never shows an empty-list message when loading the audit log fails', () => {
    const failedHtml = renderToStaticMarkup(
      createElement(AuditLogPage, {
        me: adminMe,
        onNavigate: () => {},
        initialError: 'Unable to reach the clinic server.',
      }),
    );

    expect(failedHtml).toContain('Unable to reach the clinic server.');
    expect(failedHtml).toContain('Could not load audit log entries.');
    expect(failedHtml).toContain('>Retry<');
    expect(failedHtml).not.toContain('No audit entries recorded yet.');
    expect(failedHtml).not.toContain('No audit entries match your filters.');
  });

  it('formats audit timestamps in Ghana GMT (Africa/Accra) with 24-hour midnight and invalid-input fallback', () => {
    expect(formatAuditTimestamp('2026-12-30T11:30:00.000Z')).toBe('2026-12-30 11:30:00 GMT');
    expect(formatAuditTimestamp('2026-12-30T00:00:00.000Z')).toBe('2026-12-30 00:00:00 GMT');
    expect(formatAuditTimestamp('2026-07-15T23:59:59.000Z')).toBe('2026-07-15 23:59:59 GMT');
    expect(formatAuditTimestamp('not-a-timestamp')).toBe('not-a-timestamp');
  });
});
