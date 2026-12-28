import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../../drizzle');

export function resolveMigrationDatabaseUrl(
  env: Record<string, string | undefined>,
): string {
  const url = env.MIGRATION_DATABASE_URL;
  if (!url || (!url.startsWith('postgres://') && !url.startsWith('postgresql://'))) {
    throw new Error(
      'MIGRATION_DATABASE_URL (owner DB role) is required to run database migrations',
    );
  }
  return url;
}

export async function runMigrations(databaseUrl: string): Promise<void> {
  const database = createDatabase({
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: 2,
    DB_POOL_IDLE_TIMEOUT_MS: 5000,
    DB_POOL_CONNECTION_TIMEOUT_MS: 5000,
    DB_STATEMENT_TIMEOUT_MS: 30000,
  });

  try {
    await migrate(database.db, { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await database.close();
  }
}

const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const migrationDatabaseUrl = resolveMigrationDatabaseUrl(process.env);
  runMigrations(migrationDatabaseUrl)
    .then(() => {
      console.log('Migrations applied successfully.');
    })
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exit(1);
    });
}
