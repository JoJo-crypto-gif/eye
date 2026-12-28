import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { AppConfig } from '../config/index.js';

export type Database<TSchema extends Record<string, unknown> = Record<string, never>> = {
  pool: Pool;
  db: NodePgDatabase<TSchema>;
  checkHealth: () => Promise<boolean>;
  close: () => Promise<void>;
};

export function createDatabase<TSchema extends Record<string, unknown> = Record<string, never>>(
  config: Pick<
    AppConfig,
    | 'DATABASE_URL'
    | 'DB_POOL_MAX'
    | 'DB_POOL_IDLE_TIMEOUT_MS'
    | 'DB_POOL_CONNECTION_TIMEOUT_MS'
    | 'DB_STATEMENT_TIMEOUT_MS'
  >,
  schema?: TSchema,
): Database<TSchema> {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    idleTimeoutMillis: config.DB_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: config.DB_POOL_CONNECTION_TIMEOUT_MS,
    statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
    application_name: 'eye-clinic-server',
  });

  const db = (schema ? drizzle(pool, { schema }) : drizzle(pool)) as NodePgDatabase<TSchema>;

  async function checkHealth(): Promise<boolean> {
    try {
      await pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async function close(): Promise<void> {
    await pool.end();
  }

  return { pool, db, checkHealth, close };
}
