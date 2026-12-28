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
