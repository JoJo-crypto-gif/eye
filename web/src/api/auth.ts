import {
  adminResetMfaResponseSchema,
  authMeResponseSchema,
  changePasswordResponseSchema,
  confirmEmailChangeResponseSchema,
  loginResponseSchema,
  okMessageResponseSchema,
  passkeyListResponseSchema,
  passkeyOptionsResponseSchema,
  passkeyRegisterVerifyResponseSchema,
  permissionsCatalogResponseSchema,
  reauthenticateResponseSchema,
  recoveryCodesRegenerateResponseSchema,
  recoveryCodesStatusResponseSchema,
  totpConfirmResponseSchema,
  totpSetupResponseSchema,
  type AdminResetMfaRequest,
  type AdminResetMfaResponse,
  type AuthMeResponse,
  type ChangePasswordRequest,
  type ChangePasswordResponse,
  type ConfirmEmailChangeResponse,
  type LoginRequest,
  type LoginResponse,
  type MfaVerifyRequest,
  type OkMessageResponse,
  type PasskeyListResponse,
  type PasskeyOptionsResponse,
  type PasskeyRegisterVerifyResponse,
  type PasswordResetConfirm,
  type PermissionsCatalogResponse,
  type ReauthenticateRequest,
  type ReauthenticateResponse,
  type RecoveryCodesRegenerateResponse,
  type RecoveryCodesStatusResponse,
  type RequestEmailChange,
  type TotpConfirmResponse,
  type TotpSetupResponse,
} from '@eye-clinic/shared';
import { ApiClientError, apiRequest, clearCsrfToken, setCsrfToken } from './client.js';

type CallOptions = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

export async function fetchAuthMe(options?: CallOptions): Promise<AuthMeResponse | null> {
  try {
    const me = await apiRequest('/auth/me', {
      method: 'GET',
      schema: authMeResponseSchema,
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
      suppressSessionExpired: true,
    });
    setCsrfToken(me.csrfToken);
    return me;
  } catch (error: unknown) {
    if (error instanceof ApiClientError && error.status === 401) {
      clearCsrfToken();
      return null;
    }
    throw error;
  }
}

export async function loginWithPassword(
  body: LoginRequest,
  options?: CallOptions,
): Promise<LoginResponse> {
  const res = await apiRequest('/auth/login', {
    method: 'POST',
    body,
    schema: loginResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    suppressSessionExpired: true,
  });
  setCsrfToken(res.csrfToken);
  return res;
}

export async function logout(options?: CallOptions): Promise<OkMessageResponse> {
  const res = await apiRequest('/auth/logout', {
    method: 'POST',
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    suppressSessionExpired: true,
  });
  clearCsrfToken();
  return res;
}

export async function logoutAll(options?: CallOptions): Promise<OkMessageResponse> {
  const res = await apiRequest('/auth/logout-all', {
    method: 'POST',
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    suppressSessionExpired: true,
  });
  clearCsrfToken();
  return res;
}

export function requestPasswordReset(
  email: string,
  options?: CallOptions,
): Promise<OkMessageResponse> {
  return apiRequest('/auth/password-reset/request', {
    method: 'POST',
    body: { email },
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export async function confirmPasswordReset(
  body: PasswordResetConfirm,
  options?: CallOptions,
): Promise<OkMessageResponse> {
  const res = await apiRequest('/auth/password-reset/confirm', {
    method: 'POST',
    body,
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
  clearCsrfToken();
  return res;
}

export function reauthenticateWithPassword(
  body: ReauthenticateRequest,
  options?: CallOptions,
): Promise<ReauthenticateResponse> {
  return apiRequest('/auth/reauthenticate', {
    method: 'POST',
    body,
    schema: reauthenticateResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    credentialCheck401: true,
  });
}

export async function changePassword(
  body: ChangePasswordRequest,
  options?: CallOptions,
): Promise<ChangePasswordResponse> {
  const res = await apiRequest('/auth/password/change', {
    method: 'POST',
    body,
    schema: changePasswordResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
  setCsrfToken(res.csrfToken);
  return res;
}

export function requestEmailChange(
  body: RequestEmailChange,
  options?: CallOptions,
): Promise<OkMessageResponse> {
  return apiRequest('/auth/email/change/request', {
    method: 'POST',
    body,
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function confirmEmailChange(
  token: string,
  options?: CallOptions,
): Promise<ConfirmEmailChangeResponse> {
  return apiRequest('/auth/email/change/confirm', {
    method: 'POST',
    body: { token },
    schema: confirmEmailChangeResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function startTotpSetup(options?: CallOptions): Promise<TotpSetupResponse> {
  return apiRequest('/auth/mfa/totp/setup', {
    method: 'POST',
    schema: totpSetupResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export async function confirmTotpSetup(
  code: string,
  options?: CallOptions,
): Promise<TotpConfirmResponse> {
  const res = await apiRequest('/auth/mfa/totp/confirm', {
    method: 'POST',
    body: { code },
    schema: totpConfirmResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    credentialCheck401: true,
  });
  if (res.csrfToken) {
    setCsrfToken(res.csrfToken);
  }
  return res;
}

export function disableTotp(options?: CallOptions): Promise<OkMessageResponse> {
  return apiRequest('/auth/mfa/totp/disable', {
    method: 'POST',
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchRecoveryCodesStatus(
  options?: CallOptions,
): Promise<RecoveryCodesStatusResponse> {
  return apiRequest('/auth/mfa/recovery-codes/status', {
    method: 'GET',
    schema: recoveryCodesStatusResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function regenerateRecoveryCodes(
  options?: CallOptions,
): Promise<RecoveryCodesRegenerateResponse> {
  return apiRequest('/auth/mfa/recovery-codes/regenerate', {
    method: 'POST',
    schema: recoveryCodesRegenerateResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export async function verifyMfaChallenge(
  body: MfaVerifyRequest,
  options?: CallOptions,
): Promise<LoginResponse> {
  const res = await apiRequest('/auth/mfa/verify', {
    method: 'POST',
    body,
    schema: loginResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    credentialCheck401: true,
  });
  setCsrfToken(res.csrfToken);
  return res;
}

export function fetchPasskeys(options?: CallOptions): Promise<PasskeyListResponse> {
  return apiRequest('/auth/passkeys', {
    method: 'GET',
    schema: passkeyListResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function getPasskeyRegisterOptions(
  options?: CallOptions,
): Promise<PasskeyOptionsResponse> {
  return apiRequest('/auth/passkeys/register/options', {
    method: 'POST',
    schema: passkeyOptionsResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export async function verifyPasskeyRegister(
  body: { label: string; response: Record<string, unknown> },
  options?: CallOptions,
): Promise<PasskeyRegisterVerifyResponse> {
  const res = await apiRequest('/auth/passkeys/register/verify', {
    method: 'POST',
    body,
    schema: passkeyRegisterVerifyResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    credentialCheck401: true,
  });
  if (res.csrfToken) {
    setCsrfToken(res.csrfToken);
  }
  return res;
}

export function deletePasskey(
  passkeyId: string,
  options?: CallOptions,
): Promise<OkMessageResponse> {
  return apiRequest(`/auth/passkeys/${encodeURIComponent(passkeyId)}`, {
    method: 'DELETE',
    schema: okMessageResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function getPasskeyLoginOptions(
  options?: CallOptions,
): Promise<PasskeyOptionsResponse> {
  return apiRequest('/auth/passkeys/login/options', {
    method: 'POST',
    schema: passkeyOptionsResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export async function verifyPasskeyLogin(
  response: Record<string, unknown>,
  options?: CallOptions,
): Promise<LoginResponse> {
  const res = await apiRequest('/auth/passkeys/login/verify', {
    method: 'POST',
    body: { response },
    schema: loginResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    suppressSessionExpired: true,
  });
  setCsrfToken(res.csrfToken);
  return res;
}

export function getPasskeyMfaOptions(
  options?: CallOptions,
): Promise<PasskeyOptionsResponse> {
  return apiRequest('/auth/mfa/passkey/options', {
    method: 'POST',
    schema: passkeyOptionsResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export async function verifyPasskeyMfa(
  response: Record<string, unknown>,
  options?: CallOptions,
): Promise<LoginResponse> {
  const res = await apiRequest('/auth/mfa/passkey/verify', {
    method: 'POST',
    body: { response },
    schema: loginResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    credentialCheck401: true,
  });
  setCsrfToken(res.csrfToken);
  return res;
}

export function getPasskeyReauthOptions(
  options?: CallOptions,
): Promise<PasskeyOptionsResponse> {
  return apiRequest('/auth/reauthenticate/passkey/options', {
    method: 'POST',
    schema: passkeyOptionsResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function verifyPasskeyReauth(
  response: Record<string, unknown>,
  options?: CallOptions,
): Promise<ReauthenticateResponse> {
  return apiRequest('/auth/reauthenticate/passkey/verify', {
    method: 'POST',
    body: { response },
    schema: reauthenticateResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    credentialCheck401: true,
  });
}

export function adminResetUserMfa(
  body: AdminResetMfaRequest,
  options?: CallOptions,
): Promise<AdminResetMfaResponse> {
  return apiRequest('/auth/admin/mfa/reset', {
    method: 'POST',
    body: {
      email: body.email,
      ...(body.reason ? { reason: body.reason } : {}),
    },
    schema: adminResetMfaResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchPermissionsCatalog(
  options?: CallOptions,
): Promise<PermissionsCatalogResponse> {
  return apiRequest('/permissions', {
    method: 'GET',
    schema: permissionsCatalogResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}
