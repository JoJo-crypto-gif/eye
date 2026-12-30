import { desc, sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { branches } from './branches.js';
import { users } from './users.js';

/**
 * Append-only audit log.
 * A PostgreSQL BEFORE UPDATE OR DELETE trigger enforces immutability at the database level.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: uuid('target_id'),
    outcome: text('outcome').notNull().default('success'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('audit_logs_outcome_chk', sql`${table.outcome} IN ('success', 'failure', 'denied')`),
    index('audit_logs_created_at_idx').on(desc(table.createdAt)),
    index('audit_logs_branch_created_idx').on(table.branchId, desc(table.createdAt)),
    index('audit_logs_actor_created_idx').on(table.actorUserId, desc(table.createdAt)),
    index('audit_logs_target_idx').on(table.targetType, table.targetId),
    index('audit_logs_action_idx').on(table.action),
    index('audit_logs_from_branch_idx')
      .on(sql`(${table.metadata} ->> 'fromBranchId')`)
      .where(sql`(${table.metadata} ->> 'fromBranchId') IS NOT NULL`),
    index('audit_logs_to_branch_idx')
      .on(sql`(${table.metadata} ->> 'toBranchId')`)
      .where(sql`(${table.metadata} ->> 'toBranchId') IS NOT NULL`),
  ],
);

export type AuditLogRow = typeof auditLogs.$inferSelect;
export type NewAuditLogRow = typeof auditLogs.$inferInsert;
