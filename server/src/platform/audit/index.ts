import { auditLogs, type AuditLogRow, type DbExecutor, type PlatformDb } from '../db/index.js';

export {
  buildBranchTransferMatchCondition,
  createAuditLogQueryService,
  type AuditLogQueryService,
  type CreateAuditLogQueryServiceDeps,
} from './query-service.js';
export { auditRoutesPlugin, type AuditRoutesPluginOptions } from './routes.js';

export type AuditOutcome = 'success' | 'failure' | 'denied';

export type AuditEventInput = {
  actorUserId?: string | null;
  branchId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome?: AuditOutcome;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

export interface AuditService {
  record(input: AuditEventInput, executor?: DbExecutor): Promise<AuditLogRow>;
}

const SENSITIVE_KEY_PATTERN = /(password|token|secret|cookie|authorization|recoverycode)/i;

function sanitizeMetadata(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeMetadata);
  }
  if (value !== null && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = sanitizeMetadata(entry);
      }
    }
    return clean;
  }
  return value;
}

export function createAuditService(db: PlatformDb): AuditService {
  return {
    async record(input: AuditEventInput, executor: DbExecutor = db): Promise<AuditLogRow> {
      const sanitizedMetadata = (sanitizeMetadata(input.metadata ?? {}) ??
        {}) as Record<string, unknown>;

      const [row] = await executor
        .insert(auditLogs)
        .values({
          actorUserId: input.actorUserId ?? null,
          branchId: input.branchId ?? null,
          action: input.action,
          targetType: input.targetType ?? null,
          targetId: input.targetId ?? null,
          outcome: input.outcome ?? 'success',
          metadata: sanitizedMetadata,
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
          requestId: input.requestId ?? null,
        })
        .returning();

      if (!row) {
        throw new Error('Failed to insert audit log entry');
      }
      return row;
    },
  };
}
