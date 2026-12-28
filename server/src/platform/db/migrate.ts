import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parseConfig } from '../config/index.js';
import { createDatabase } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../../drizzle');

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
  const config = parseConfig(process.env);
  runMigrations(config.DATABASE_URL)
    .then(() => {
      console.log('Migrations applied successfully.');
    })
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exit(1);
    });
}
