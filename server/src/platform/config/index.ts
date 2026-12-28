import { z } from 'zod';

const booleanFromEnv = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),

    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
        'DATABASE_URL must start with postgres:// or postgresql://',
      ),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
    DB_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    DB_POOL_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(5000),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(500).max(120000).default(10000),

    COOKIE_SECURE: booleanFromEnv.optional(),
  })
  .transform((parsed) => ({
    ...parsed,
    COOKIE_SECURE: parsed.COOKIE_SECURE ?? parsed.NODE_ENV === 'production',
  }));

export type AppConfig = z.infer<typeof envSchema>;

export function parseConfig(env: Record<string, string | undefined>): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server configuration: ${formatted}`);
  }
  return result.data;
}
