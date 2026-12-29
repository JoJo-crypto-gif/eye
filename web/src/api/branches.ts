import {
  branchListResponseSchema,
  branchSchema,
  type BranchListQuery,
  type BranchListResponse,
  type BranchSummary,
  type CreateBranchRequest,
  type UpdateBranchRequest,
} from '@eye-clinic/shared';
import { apiRequest } from './client.js';

type RequestOpts = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

export function fetchBranches(
  query: Partial<BranchListQuery> = {},
  options?: RequestOpts,
): Promise<BranchListResponse> {
  const params = new URLSearchParams();
  if (query.page !== undefined) {
    params.set('page', String(query.page));
  }
  if (query.pageSize !== undefined) {
    params.set('pageSize', String(query.pageSize));
  }
  if (query.isActive !== undefined) {
    params.set('isActive', String(query.isActive));
  }
  if (query.search !== undefined && query.search.trim().length > 0) {
    params.set('search', query.search.trim());
  }

  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return apiRequest(`/branches${suffix}`, {
    method: 'GET',
    schema: branchListResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchBranchById(
  branchId: string,
  options?: RequestOpts,
): Promise<BranchSummary> {
  return apiRequest(`/branches/${encodeURIComponent(branchId)}`, {
    method: 'GET',
    schema: branchSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function createBranch(
  input: CreateBranchRequest,
  options?: RequestOpts,
): Promise<BranchSummary> {
  return apiRequest('/branches', {
    method: 'POST',
    body: input,
    schema: branchSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function updateBranch(
  branchId: string,
  input: UpdateBranchRequest,
  options?: RequestOpts,
): Promise<BranchSummary> {
  return apiRequest(`/branches/${encodeURIComponent(branchId)}`, {
    method: 'PATCH',
    body: input,
    schema: branchSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}
