import {
  createStaffResponseSchema,
  deactivateStaffResponseSchema,
  deleteStaffPhotoResponseSchema,
  reactivateStaffResponseSchema,
  resetStaffLoginResponseSchema,
  staffDetailSchema,
  staffListResponseSchema,
  staffLoginInviteResponseSchema,
  staffPhotoMetadataSchema,
  type CreateStaffLoginRequest,
  type CreateStaffRequest,
  type CreateStaffResponse,
  type DeactivateStaffRequest,
  type DeactivateStaffResponse,
  type DeleteStaffPhotoResponse,
  type ReactivateStaffRequest,
  type ReactivateStaffResponse,
  type ResetStaffLoginRequest,
  type ResetStaffLoginResponse,
  type StaffDetail,
  type StaffListQuery,
  type StaffListResponse,
  type StaffLoginInviteResponse,
  type StaffPhotoMetadata,
  type UpdateStaffRequest,
} from '@eye-clinic/shared';
import { apiRequest } from './client.js';

type RequestOpts = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

export function fetchStaffList(
  query: Partial<StaffListQuery> = {},
  options?: RequestOpts,
): Promise<StaffListResponse> {
  const params = new URLSearchParams();
  if (query.page !== undefined) {
    params.set('page', String(query.page));
  }
  if (query.pageSize !== undefined) {
    params.set('pageSize', String(query.pageSize));
  }
  if (query.branchId !== undefined && query.branchId.trim().length > 0) {
    params.set('branchId', query.branchId.trim());
  }
  if (query.isActive !== undefined) {
    params.set('isActive', String(query.isActive));
  }
  if (query.search !== undefined && query.search.trim().length > 0) {
    params.set('search', query.search.trim());
  }

  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return apiRequest(`/staff${suffix}`, {
    method: 'GET',
    schema: staffListResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchStaffById(
  staffId: string,
  options?: RequestOpts,
): Promise<StaffDetail> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}`, {
    method: 'GET',
    schema: staffDetailSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function createStaff(
  input: CreateStaffRequest,
  options?: RequestOpts,
): Promise<CreateStaffResponse> {
  return apiRequest('/staff', {
    method: 'POST',
    body: input,
    schema: createStaffResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function updateStaff(
  staffId: string,
  input: UpdateStaffRequest,
  options?: RequestOpts,
): Promise<StaffDetail> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}`, {
    method: 'PATCH',
    body: input,
    schema: staffDetailSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function createStaffLogin(
  staffId: string,
  input: CreateStaffLoginRequest = {},
  options?: RequestOpts,
): Promise<StaffLoginInviteResponse> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/login`, {
    method: 'POST',
    body: input,
    schema: staffLoginInviteResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function resendStaffInvite(
  staffId: string,
  options?: RequestOpts,
): Promise<StaffLoginInviteResponse> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/login/resend-invite`, {
    method: 'POST',
    schema: staffLoginInviteResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function deactivateStaff(
  staffId: string,
  input: DeactivateStaffRequest = {},
  options?: RequestOpts,
): Promise<DeactivateStaffResponse> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/deactivate`, {
    method: 'POST',
    body: input,
    schema: deactivateStaffResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function reactivateStaff(
  staffId: string,
  input: ReactivateStaffRequest = {},
  options?: RequestOpts,
): Promise<ReactivateStaffResponse> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/reactivate`, {
    method: 'POST',
    body: input,
    schema: reactivateStaffResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function resetStaffLogin(
  staffId: string,
  input: ResetStaffLoginRequest,
  options?: RequestOpts,
): Promise<ResetStaffLoginResponse> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/login/reset`, {
    method: 'POST',
    body: input,
    schema: resetStaffLoginResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function getStaffPhotoUrl(staffId: string, photoVersion: string): string {
  return `/api/v1/staff/${encodeURIComponent(staffId)}/photo?v=${encodeURIComponent(photoVersion)}`;
}

export function uploadStaffPhoto(
  staffId: string,
  file: Blob,
  options?: RequestOpts & { contentType?: string },
): Promise<StaffPhotoMetadata> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/photo`, {
    method: 'PUT',
    rawBody: file,
    contentType: options?.contentType ?? (file.type || 'image/jpeg'),
    schema: staffPhotoMetadataSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function deleteStaffPhoto(
  staffId: string,
  options?: RequestOpts,
): Promise<DeleteStaffPhotoResponse> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}/photo`, {
    method: 'DELETE',
    schema: deleteStaffPhotoResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}
