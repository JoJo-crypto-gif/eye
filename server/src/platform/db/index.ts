import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as platformSchema from './schema/index.js';

export type PlatformSchema = typeof platformSchema;
export type PlatformDb = NodePgDatabase<PlatformSchema>;
export type PlatformTransaction = Parameters<Parameters<PlatformDb['transaction']>[0]>[0];
export type DbExecutor = PlatformDb | PlatformTransaction;

export { createDatabase, type Database } from './client.js';
export { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
export { assertTestDatabaseUrl } from './test-guard.js';
export * from './schema/index.js';
