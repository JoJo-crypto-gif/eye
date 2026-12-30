import {
  auditLogListResponseSchema,
  type AuditLogListResponse,
  type AuditLogQueryInput,
} from '@eye-clinic/shared';
import { apiRequest } from './client.js';

type RequestOpts = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

export function fetchAuditLogs(
  query: AuditLogQueryInput = {},
  options?: RequestOpts,
): Promise<AuditLogListResponse> {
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
  if (query.globalOnly !== undefined) {
    params.set('globalOnly', query.globalOnly ? 'true' : 'false');
  }
  if (query.action !== undefined && query.action.trim().length > 0) {
    params.set('action', query.action.trim());
  }
  if (query.outcome !== undefined) {
    params.set('outcome', query.outcome);
  }
  if (query.targetType !== undefined && query.targetType.trim().length > 0) {
    params.set('targetType', query.targetType.trim().toLowerCase());
  }
  if (query.actorUserId !== undefined && query.actorUserId.trim().length > 0) {
    params.set('actorUserId', query.actorUserId.trim());
  }
  if (query.from !== undefined && query.from.trim().length > 0) {
    params.set('from', query.from.trim());
  }
  if (query.to !== undefined && query.to.trim().length > 0) {
    params.set('to', query.to.trim());
  }

  const suffix = params.size > 0 ? `?${params.toString()}` : '';
  return apiRequest(`/audit-logs${suffix}`, {
    method: 'GET',
    schema: auditLogListResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}
