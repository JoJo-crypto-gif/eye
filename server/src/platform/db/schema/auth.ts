import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './users.js';

export const AUTH_TOKEN_PURPOSES = ['set_password', 'password_reset', 'email_change'] as const;
export type AuthTokenPurpose = (typeof AUTH_TOKEN_PURPOSES)[number];

/**
 * Single-use emailed links for initial set-password, password reset, and new-email verification.
 * Only SHA-256 `token_hash` is persisted; raw tokens are never stored.
 */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<AuthTokenPurpose>().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    pendingEmail: text('pending_email'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'auth_tokens_purpose_chk',
      sql`${table.purpose} IN ('set_password', 'password_reset', 'email_change')`,
    ),
    check(
      'auth_tokens_pending_email_chk',
      sql`(${table.purpose} = 'email_change' AND ${table.pendingEmail} IS NOT NULL) OR (${table.purpose} <> 'email_change' AND ${table.pendingEmail} IS NULL)`,
    ),
    index('auth_tokens_user_purpose_idx').on(table.userId, table.purpose),
    index('auth_tokens_expires_at_idx').on(table.expiresAt),
  ],
);

/**
 * Per-user TOTP factor.
 * - `secret_encrypted` stores an AES-256-GCM encrypted TOTP secret.
 * - `last_used_step` records the highest accepted 30-second TOTP counter to reject reused codes.
 */
export const userTotp = pgTable('user_totp', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  secretEncrypted: text('secret_encrypted').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  lastUsedStep: bigint('last_used_step', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const PASSKEY_DEVICE_TYPES = ['singleDevice', 'multiDevice'] as const;
export type PasskeyDeviceType = (typeof PASSKEY_DEVICE_TYPES)[number];

/**
 * Registered WebAuthn / Passkey credentials (used for MFA and passwordless login with UV).
 */
export const userPasskeys = pgTable(
  'user_passkeys',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: text('public_key').notNull(),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    transports: text('transports').array(),
    deviceType: text('device_type').$type<PasskeyDeviceType>().notNull(),
    backedUp: boolean('backed_up').notNull().default(false),
    label: text('label').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'user_passkeys_device_type_chk',
      sql`${table.deviceType} IN ('singleDevice', 'multiDevice')`,
    ),
    index('user_passkeys_user_id_idx').on(table.userId),
  ],
);

/**
 * One-time MFA recovery codes, stored exclusively as SHA-256 hashes.
 */
export const userRecoveryCodes = pgTable(
  'user_recovery_codes',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_recovery_codes_user_hash_uq').on(table.userId, table.codeHash),
    index('user_recovery_codes_user_id_idx').on(table.userId),
  ],
);

export const WEBAUTHN_CHALLENGE_PURPOSES = [
  'register',
  'authenticate_passwordless',
  'authenticate_mfa',
  'reauthenticate',
] as const;
export type WebAuthnChallengePurpose = (typeof WEBAUTHN_CHALLENGE_PURPOSES)[number];

/**
 * Short-lived single-use WebAuthn challenges stored in Postgres to keep the app stateless.
 */
export const webauthnChallenges = pgTable(
  'webauthn_challenges',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    challenge: text('challenge').notNull().unique(),
    purpose: text('purpose').$type<WebAuthnChallengePurpose>().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'webauthn_challenges_purpose_chk',
      sql`${table.purpose} IN ('register', 'authenticate_passwordless', 'authenticate_mfa', 'reauthenticate')`,
    ),
    index('webauthn_challenges_user_purpose_idx').on(table.userId, table.purpose),
    index('webauthn_challenges_expires_at_idx').on(table.expiresAt),
  ],
);

/**
 * Stateless PostgreSQL-backed rate limiting buckets (keyed separately by IP and by account).
 */
export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    bucketKey: text('bucket_key').primaryKey(),
    hitCount: integer('hit_count').notNull(),
    resetAt: timestamp('reset_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('rate_limit_buckets_hit_count_chk', sql`${table.hitCount} >= 0`),
    index('rate_limit_buckets_reset_at_idx').on(table.resetAt),
  ],
);

export type AuthTokenRow = typeof authTokens.$inferSelect;
export type NewAuthTokenRow = typeof authTokens.$inferInsert;
export type UserTotpRow = typeof userTotp.$inferSelect;
export type UserPasskeyRow = typeof userPasskeys.$inferSelect;
export type UserRecoveryCodeRow = typeof userRecoveryCodes.$inferSelect;
export type WebAuthnChallengeRow = typeof webauthnChallenges.$inferSelect;
export type RateLimitBucketRow = typeof rateLimitBuckets.$inferSelect;
