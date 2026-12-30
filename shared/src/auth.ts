import { z } from 'zod';

export const sessionMfaStatusSchema = z.enum(['verified', 'pending_challenge', 'pending_setup']);
export type SharedSessionMfaStatus = z.infer<typeof sessionMfaStatusSchema>;

export const authUserSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
});
export type AuthUserSummary = z.infer<typeof authUserSummarySchema>;

export const authRoleAssignmentSchema = z.object({
  roleId: z.string().uuid(),
  roleSlug: z.string(),
  branchId: z.string().uuid().nullable(),
  branchName: z.string().nullable(),
  permissions: z.array(z.string()),
});
export type AuthRoleAssignment = z.infer<typeof authRoleAssignmentSchema>;

export const loginRequestSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const loginStatusSchema = z.enum([
  'authenticated',
  'mfa_challenge_required',
  'mfa_setup_required',
]);

export const loginResponseSchema = z.object({
  status: loginStatusSchema,
  user: authUserSummarySchema,
  csrfToken: z.string().min(1),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const authMeResponseSchema = z.object({
  authenticated: z.literal(true),
  mfaStatus: sessionMfaStatusSchema,
  user: authUserSummarySchema,
  assignments: z.array(authRoleAssignmentSchema),
  mfa: z.object({
    totpEnabled: z.boolean(),
    passkeyCount: z.number().int().min(0),
    mfaRequiredByRole: z.boolean(),
    sessionMfaVerified: z.boolean().optional(),
  }),
  reauthenticatedUntil: z.iso.datetime().nullable(),
  csrfToken: z.string().min(1),
});
export type AuthMeResponse = z.infer<typeof authMeResponseSchema>;

export const passwordResetRequestSchema = z.object({
  email: z.string().trim().email(),
});
export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;

export const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(16).max(256),
  newPassword: z.string().min(12).max(128),
});
export type PasswordResetConfirm = z.infer<typeof passwordResetConfirmSchema>;

export const reauthenticateRequestSchema = z.object({
  password: z.string().min(1).max(128),
  totpCode: z.string().trim().min(6).max(12).optional(),
  recoveryCode: z.string().trim().min(16).max(32).optional(),
});
export type ReauthenticateRequest = z.infer<typeof reauthenticateRequestSchema>;

export const reauthenticateResponseSchema = z.object({
  reauthenticatedUntil: z.iso.datetime(),
});
export type ReauthenticateResponse = z.infer<typeof reauthenticateResponseSchema>;

export const changePasswordRequestSchema = z.object({
  newPassword: z.string().min(12).max(128),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const changePasswordResponseSchema = z.object({
  message: z.string(),
  csrfToken: z.string().min(1),
});
export type ChangePasswordResponse = z.infer<typeof changePasswordResponseSchema>;

export const requestEmailChangeSchema = z.object({
  newEmail: z.string().trim().email(),
});
export type RequestEmailChange = z.infer<typeof requestEmailChangeSchema>;

export const confirmEmailChangeSchema = z.object({
  token: z.string().trim().min(16).max(256),
});
export type ConfirmEmailChange = z.infer<typeof confirmEmailChangeSchema>;

export const confirmEmailChangeResponseSchema = z.object({
  email: z.string().email(),
  message: z.string(),
});
export type ConfirmEmailChangeResponse = z.infer<typeof confirmEmailChangeResponseSchema>;

export const okMessageResponseSchema = z.object({
  message: z.string(),
});
export type OkMessageResponse = z.infer<typeof okMessageResponseSchema>;

export const totpSetupResponseSchema = z.object({
  secret: z.string().min(1),
  otpauthUri: z.string().min(1),
});
export type TotpSetupResponse = z.infer<typeof totpSetupResponseSchema>;

export const totpConfirmRequestSchema = z.object({
  code: z.string().trim().min(6).max(12),
});
export type TotpConfirmRequest = z.infer<typeof totpConfirmRequestSchema>;

export const totpConfirmResponseSchema = z.object({
  enabled: z.literal(true),
  recoveryCodes: z.array(z.string()).nullable(),
  csrfToken: z.string().min(1).optional(),
});
export type TotpConfirmResponse = z.infer<typeof totpConfirmResponseSchema>;

export const recoveryCodesStatusResponseSchema = z.object({
  remainingCount: z.number().int().min(0),
});
export type RecoveryCodesStatusResponse = z.infer<typeof recoveryCodesStatusResponseSchema>;

export const recoveryCodesRegenerateResponseSchema = z.object({
  recoveryCodes: z.array(z.string()),
});
export type RecoveryCodesRegenerateResponse = z.infer<
  typeof recoveryCodesRegenerateResponseSchema
>;

export const mfaVerifyRequestSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('totp'),
    code: z.string().trim().min(6).max(12),
  }),
  z.object({
    method: z.literal('recovery_code'),
    code: z.string().trim().min(16).max(32),
  }),
]);
export type MfaVerifyRequest = z.infer<typeof mfaVerifyRequestSchema>;

export const passkeySummarySchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  deviceType: z.enum(['singleDevice', 'multiDevice']),
  backedUp: z.boolean(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export type PasskeySummary = z.infer<typeof passkeySummarySchema>;

export const passkeyListResponseSchema = z.object({
  passkeys: z.array(passkeySummarySchema),
});
export type PasskeyListResponse = z.infer<typeof passkeyListResponseSchema>;

export const passkeyRegisterVerifyRequestSchema = z.object({
  label: z.string().trim().min(1).max(80),
  response: z.record(z.string(), z.unknown()),
});
export type PasskeyRegisterVerifyRequest = z.infer<typeof passkeyRegisterVerifyRequestSchema>;

export const passkeyRegisterVerifyResponseSchema = z.object({
  passkey: passkeySummarySchema,
  recoveryCodes: z.array(z.string()).nullable(),
  csrfToken: z.string().min(1).optional(),
});
export type PasskeyRegisterVerifyResponse = z.infer<typeof passkeyRegisterVerifyResponseSchema>;

export const passkeyOptionsResponseSchema = z.object({
  options: z.record(z.string(), z.unknown()),
});
export type PasskeyOptionsResponse = z.infer<typeof passkeyOptionsResponseSchema>;

export const passkeyVerifyRequestSchema = z.object({
  response: z.record(z.string(), z.unknown()),
});
export type PasskeyVerifyRequest = z.infer<typeof passkeyVerifyRequestSchema>;

export const adminResetMfaRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type AdminResetMfaRequest = z.infer<typeof adminResetMfaRequestSchema>;

export const adminResetMfaResponseSchema = z.object({
  message: z.string(),
  email: z.string().email(),
  deletedSessions: z.number().int().min(0),
});
export type AdminResetMfaResponse = z.infer<typeof adminResetMfaResponseSchema>;
