import {
  createStaffResponseSchema,
  staffListResponseSchema,
  staffLoginInviteResponseSchema,
  staffSchema,
  type CreateStaffLoginRequest,
  type CreateStaffRequest,
  type CreateStaffResponse,
  type StaffListQuery,
  type StaffListResponse,
  type StaffLoginInviteResponse,
  type StaffSummary,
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
): Promise<StaffSummary> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}`, {
    method: 'GET',
    schema: staffSchema,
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
): Promise<StaffSummary> {
  return apiRequest(`/staff/${encodeURIComponent(staffId)}`, {
    method: 'PATCH',
    body: input,
    schema: staffSchema,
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
