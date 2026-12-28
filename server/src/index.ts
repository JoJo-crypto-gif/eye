import { buildApp } from './app.js';
import { parseConfig } from './platform/config/index.js';
import { createDatabase } from './platform/db/client.js';

async function main(): Promise<void> {
  const config = parseConfig(process.env);
  const database = createDatabase(config);
  const app = await buildApp({
    config,
    checkDatabaseHealth: database.checkHealth,
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down server');
    try {
      await app.close();
      await database.close();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.HOST, port: config.PORT });
}

void main().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
