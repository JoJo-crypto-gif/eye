import type { Permission } from '@eye-clinic/shared';
import type { SessionMfaStatus } from '../db/schema/sessions.js';

export type RoleAssignment = {
  roleId: string;
  roleSlug: string;
  /**
   * `null` indicates an all-branches assignment (can only be created by an Admin).
   */
  branchId: string | null;
  /**
   * Display name of the assigned branch, or `null` for an all-branches assignment.
   */
  branchName: string | null;
  permissions: readonly Permission[];
};

/**
 * Server-side session context resolved for the current request.
 *
 * Security invariant: MUST only be populated after PostgreSQL validates the session
 * (hashed token match, absolute expiry, idle timeout, non-revoked status, and active user).
 * Never populate from an unverified cookie.
 *
 * Includes both fully verified sessions (`mfaStatus === 'verified'`) and MFA-pending
 * sessions (`'pending_challenge' | 'pending_setup'`) so central CSRF enforcement binds
 * tokens to MFA-pending sessions while `request.principal` remains `null`.
 */
export type RequestSessionContext = {
  sessionId: string;
  userId: string;
  mfaStatus: SessionMfaStatus;
  mfaVerifiedAt?: Date | null;
  reauthenticatedAt?: Date | null;
};

export type AuthenticatedPrincipal = {
  userId: string;
  email: string;
  sessionId: string;
  assignments: readonly RoleAssignment[];
};

export type BranchAccessScope =
  | { scope: 'all' }
  | { scope: 'branches'; branchIds: readonly string[] };

export type AuthSessionLifecycleFlow =
  | 'password_login'
  | 'passkey_login'
  | 'mfa_verify'
  | 'mfa_passkey_verify'
  | 'password_change';

/**
 * Optional deterministic synchronization hooks used solely by concurrency tests
 * to force exact transaction interleavings without relying on wall-clock timing.
 * Omitted in production (zero runtime overhead).
 */
export type AuthTransactionTestHooks = {
  onBeforeSessionTransaction?: (event: {
    flow: AuthSessionLifecycleFlow;
    userId: string;
  }) => Promise<void> | void;
  onInsideSessionTransaction?: (event: {
    flow: AuthSessionLifecycleFlow;
    userId: string;
  }) => Promise<void> | void;
};
