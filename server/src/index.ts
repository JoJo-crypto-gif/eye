import { buildApp } from './app.js';
import { parseConfig } from './platform/config/index.js';
import { createDatabase } from './platform/db/client.js';
import * as platformSchema from './platform/db/schema/index.js';
import { createEmailService } from './platform/email/index.js';

async function main(): Promise<void> {
  const config = parseConfig(process.env);
  const database = createDatabase(config, platformSchema);
  const emailService = createEmailService(config);
  const app = await buildApp({
    config,
    checkDatabaseHealth: database.checkHealth,
    db: database.db,
    emailService,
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
