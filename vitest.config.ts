import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@eye-clinic/shared': path.resolve(rootDir, 'shared/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['shared/src/**/*.test.ts', 'server/test/**/*.test.ts', 'web/src/**/*.test.ts'],
    fileParallelism: false,
  },
});
