import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: ['./src/platform/db/schema/index.ts', './src/modules/hr/schema.ts'],
  out: './drizzle',
  strict: true,
  verbose: true,
});
