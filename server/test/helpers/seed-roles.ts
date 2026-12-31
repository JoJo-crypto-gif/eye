import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database, PlatformSchema } from '../../src/platform/db/index.js';

const DRIZZLE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

const ROLE_SEED_MIGRATION_FILES = [
  '0006_seed_starting_roles.sql',
  '0010_staff_extended_profile_and_sensitive_perm.sql',
] as const;

const INSERT_STATEMENT_REGEX = /^\s*(?:--[^\n]*\n\s*)*INSERT\s+INTO\b/i;

/**
 * Re-applies all idempotent starting-role and permission seed `INSERT INTO` statements
 * directly from the committed Drizzle migration files after a test database `TRUNCATE`.
 */
export async function seedStartingRolesFromMigrations(
  ownerDb: Database<PlatformSchema>,
): Promise<void> {
  for (const filename of ROLE_SEED_MIGRATION_FILES) {
    const rawSql = await fs.readFile(path.join(DRIZZLE_DIR, filename), 'utf8');
    const statements = rawSql
      .split('--> statement-breakpoint')
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && INSERT_STATEMENT_REGEX.test(part));

    for (const stmt of statements) {
      await ownerDb.pool.query(stmt);
    }
  }
}
