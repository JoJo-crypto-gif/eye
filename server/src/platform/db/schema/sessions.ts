import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.js';

export const SESSION_MFA_STATUSES = ['verified', 'pending_challenge', 'pending_setup'] as const;
export type SessionMfaStatus = (typeof SESSION_MFA_STATUSES)[number];

/**
 * Server-side sessions stored in Postgres.
 * - `mfa_status` intentionally has NO default so inserts must explicitly state the
 *   session's MFA state (fail-closed; never silently defaults to `'verified'`).
 * - `expires_at` enforces the absolute max lifetime (default 12h).
 * - `last_seen_at` enforces the idle timeout (default 30m).
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    mfaStatus: text('mfa_status').$type<SessionMfaStatus>().notNull(),
    mfaVerifiedAt: timestamp('mfa_verified_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    reauthenticatedAt: timestamp('reauthenticated_at', { withTimezone: true }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'sessions_mfa_status_chk',
      sql`${table.mfaStatus} IN ('verified', 'pending_challenge', 'pending_setup')`,
    ),
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_user_mfa_verified_idx').on(table.userId, table.mfaVerifiedAt),
    index('sessions_expires_at_idx').on(table.expiresAt),
    index('sessions_last_seen_at_idx').on(table.lastSeenAt),
  ],
);

export type SessionRow = typeof sessions.$inferSelect;
export type NewSessionRow = typeof sessions.$inferInsert;
