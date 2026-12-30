import {
  assignUserRoleResponseSchema,
  deleteRoleResponseSchema,
  permissionsCatalogResponseSchema,
  revokeUserRoleResponseSchema,
  roleListResponseSchema,
  roleSummarySchema,
  updateRoleResponseSchema,
  userRoleListResponseSchema,
  type AssignUserRoleRequest,
  type AssignUserRoleResponse,
  type CreateRoleRequest,
  type DeleteRoleResponse,
  type PermissionsCatalogResponse,
  type RevokeUserRoleResponse,
  type RoleListQuery,
  type RoleListResponse,
  type RoleSummary,
  type UpdateRoleRequest,
  type UpdateRoleResponse,
  type UserRoleListResponse,
} from '@eye-clinic/shared';
import { apiRequest } from './client.js';

type RequestOpts = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

export function fetchPermissionCatalog(
  options?: RequestOpts,
): Promise<PermissionsCatalogResponse> {
  return apiRequest('/permissions', {
    method: 'GET',
    schema: permissionsCatalogResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchRoles(
  query: Partial<RoleListQuery> = {},
  options?: RequestOpts,
): Promise<RoleListResponse> {
  const params = new URLSearchParams();
  if (query.page !== undefined) {
    params.set('page', String(query.page));
  }
  if (query.pageSize !== undefined) {
    params.set('pageSize', String(query.pageSize));
  }
  if (query.search !== undefined && query.search.trim().length > 0) {
    params.set('search', query.search.trim());
  }

  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return apiRequest(`/roles${suffix}`, {
    method: 'GET',
    schema: roleListResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchRoleById(roleId: string, options?: RequestOpts): Promise<RoleSummary> {
  return apiRequest(`/roles/${encodeURIComponent(roleId)}`, {
    method: 'GET',
    schema: roleSummarySchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function createRole(
  input: CreateRoleRequest,
  options?: RequestOpts,
): Promise<RoleSummary> {
  return apiRequest('/roles', {
    method: 'POST',
    body: input,
    schema: roleSummarySchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function updateRole(
  roleId: string,
  input: UpdateRoleRequest,
  options?: RequestOpts,
): Promise<UpdateRoleResponse> {
  return apiRequest(`/roles/${encodeURIComponent(roleId)}`, {
    method: 'PATCH',
    body: input,
    schema: updateRoleResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function deleteRole(
  roleId: string,
  options?: RequestOpts,
): Promise<DeleteRoleResponse> {
  return apiRequest(`/roles/${encodeURIComponent(roleId)}`, {
    method: 'DELETE',
    schema: deleteRoleResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function fetchUserRoles(
  userId: string,
  options?: RequestOpts,
): Promise<UserRoleListResponse> {
  return apiRequest(`/users/${encodeURIComponent(userId)}/roles`, {
    method: 'GET',
    schema: userRoleListResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function assignUserRole(
  userId: string,
  input: AssignUserRoleRequest,
  options?: RequestOpts,
): Promise<AssignUserRoleResponse> {
  return apiRequest(`/users/${encodeURIComponent(userId)}/roles`, {
    method: 'POST',
    body: input,
    schema: assignUserRoleResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}

export function revokeUserRole(
  userId: string,
  assignmentId: string,
  options?: RequestOpts,
): Promise<RevokeUserRoleResponse> {
  return apiRequest(
    `/users/${encodeURIComponent(userId)}/roles/${encodeURIComponent(assignmentId)}`,
    {
      method: 'DELETE',
      schema: revokeUserRoleResponseSchema,
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
    },
  );
}
