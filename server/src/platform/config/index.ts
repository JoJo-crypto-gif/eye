import { isIP } from 'node:net';
import { z } from 'zod';

export const DEV_ONLY_CSRF_SECRET =
  'dev-only-csrf-secret-replace-before-production-0000000000000000';
export const DEV_ONLY_MFA_ENCRYPTION_KEY =
  '0000000000000000000000000000000000000000000000000000000000000000';

const HEX_32_BYTES_REGEX = /^[0-9a-fA-F]{64}$/;
const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RESERVED_NON_PUBLIC_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.test',
  '.example',
  '.invalid',
];

export function isRealPublicDomain(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (normalized.length === 0 || normalized.length > 253) return false;
  if (normalized === 'localhost') return false;
  if (isIP(normalized.replace(/^\[|\]$/g, '')) !== 0) return false;
  if (RESERVED_NON_PUBLIC_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return false;

  const labels = normalized.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((label) => DOMAIN_LABEL_REGEX.test(label))) return false;

  const tld = labels[labels.length - 1]!;
  // Real public TLDs are alphabetic (>=2 chars) or punycode (`xn--...`)
  return /^[a-z]{2,}$/.test(tld) || /^xn--[a-z0-9-]{2,}$/.test(tld);
}

const booleanFromEnv = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

export type TrustProxyConfig = boolean | number | string[];

const trustProxySchema = z
  .string()
  .trim()
  .default('false')
  .transform((raw, ctx): TrustProxyConfig => {
    if (raw === '' || raw.toLowerCase() === 'false') return false;
    if (raw.toLowerCase() === 'true') return true;
    if (/^\d+$/.test(raw)) {
      const hops = Number.parseInt(raw, 10);
      if (hops >= 0 && hops <= 16) {
        return hops;
      }
      ctx.addIssue({
        code: 'custom',
        message: 'TRUST_PROXY hop count must be between 0 and 16',
      });
      return z.NEVER;
    }

    const entries = raw
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (entries.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'TRUST_PROXY must be false, true, a hop count, or a comma-separated IP/CIDR list',
      });
      return z.NEVER;
    }
    return entries;
  });

const httpOriginSchema = z
  .string()
  .trim()
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be a valid http:// or https:// origin URL')
  .transform((value) => new URL(value).origin);

const envSchema = z
  .object({
    // Required: never silently fall back to development
    NODE_ENV: z.enum(['development', 'test', 'production']),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    CORS_ORIGIN: httpOriginSchema.optional(),
    APP_ORIGIN: httpOriginSchema.optional(),
    CSRF_TRUST_APP_ORIGIN: booleanFromEnv.default(false),
    REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
    TRUST_PROXY: trustProxySchema,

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
    SESSION_MAX_AGE_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(30 * 24 * 60 * 60 * 1000)
      .default(12 * 60 * 60 * 1000),
    SESSION_IDLE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(24 * 60 * 60 * 1000)
      .default(30 * 60 * 1000),
    REAUTH_WINDOW_MS: z.coerce
      .number()
      .int()
      .min(30_000)
      .max(60 * 60 * 1000)
      .default(5 * 60 * 1000),

    CSRF_SECRET: z.string().min(32, 'CSRF_SECRET must be at least 32 characters').optional(),
    MFA_ENCRYPTION_KEY: z
      .string()
      .regex(HEX_32_BYTES_REGEX, 'MFA_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)')
      .optional(),

    WEBAUTHN_RP_ID: z.string().trim().min(1).optional(),
    WEBAUTHN_RP_NAME: z.string().trim().min(1).default('Eye Clinic ERP'),

    EMAIL_TRANSPORT: z.enum(['dev_capture', 'smtp']).optional(),
    EMAIL_FROM: z.string().trim().min(3).default('no-reply@eye-clinic.local'),
  })
  .superRefine((data, ctx) => {
    if (data.SESSION_IDLE_TIMEOUT_MS > data.SESSION_MAX_AGE_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_IDLE_TIMEOUT_MS'],
        message: 'SESSION_IDLE_TIMEOUT_MS cannot exceed SESSION_MAX_AGE_MS',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (data.TRUST_PROXY === true) {
        ctx.addIssue({
          code: 'custom',
          path: ['TRUST_PROXY'],
          message:
            'TRUST_PROXY=true is prohibited in production; specify an explicit hop count or trusted proxy IP/CIDR list',
        });
      }

      if (!data.APP_ORIGIN) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_ORIGIN'],
          message: 'APP_ORIGIN is required in production and must be a real https:// origin',
        });
      } else {
        const parsed = new URL(data.APP_ORIGIN);
        if (parsed.protocol !== 'https:' || !isRealPublicDomain(parsed.hostname)) {
          ctx.addIssue({
            code: 'custom',
            path: ['APP_ORIGIN'],
            message: 'APP_ORIGIN must be an https:// URL with a real public domain in production',
          });
        }
      }

      if (!data.CORS_ORIGIN) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGIN'],
          message: 'CORS_ORIGIN is required in production and must be a real https:// origin',
        });
      } else {
        const parsed = new URL(data.CORS_ORIGIN);
        if (parsed.protocol !== 'https:' || !isRealPublicDomain(parsed.hostname)) {
          ctx.addIssue({
            code: 'custom',
            path: ['CORS_ORIGIN'],
            message: 'CORS_ORIGIN must be an https:// URL with a real public domain in production',
          });
        }
      }

      if (!data.WEBAUTHN_RP_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['WEBAUTHN_RP_ID'],
          message: 'WEBAUTHN_RP_ID is required in production and must be a real domain',
        });
      } else {
        const rpId = data.WEBAUTHN_RP_ID.toLowerCase();
        if (!isRealPublicDomain(rpId) || rpId !== data.WEBAUTHN_RP_ID) {
          ctx.addIssue({
            code: 'custom',
            path: ['WEBAUTHN_RP_ID'],
            message: 'WEBAUTHN_RP_ID must be a real lowercase public domain in production',
          });
        } else if (data.APP_ORIGIN) {
          const appHost = new URL(data.APP_ORIGIN).hostname.toLowerCase();
          if (appHost !== rpId && !appHost.endsWith(`.${rpId}`)) {
            ctx.addIssue({
              code: 'custom',
              path: ['WEBAUTHN_RP_ID'],
              message: `WEBAUTHN_RP_ID ("${rpId}") must match or be a parent domain of APP_ORIGIN host ("${appHost}")`,
            });
          }
        }
      }

      if (!data.CSRF_SECRET || data.CSRF_SECRET === DEV_ONLY_CSRF_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['CSRF_SECRET'],
          message: 'CSRF_SECRET must be set to a unique random secret in production',
        });
      }

      if (!data.MFA_ENCRYPTION_KEY || data.MFA_ENCRYPTION_KEY === DEV_ONLY_MFA_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['MFA_ENCRYPTION_KEY'],
          message: 'MFA_ENCRYPTION_KEY must be set to a unique 32-byte hex key in production',
        });
      }

      if (!data.EMAIL_TRANSPORT || data.EMAIL_TRANSPORT === 'dev_capture') {
        ctx.addIssue({
          code: 'custom',
          path: ['EMAIL_TRANSPORT'],
          message: 'EMAIL_TRANSPORT=dev_capture is prohibited in production; configure smtp',
        });
      }

      if (data.COOKIE_SECURE === false) {
        ctx.addIssue({
          code: 'custom',
          path: ['COOKIE_SECURE'],
          message: 'COOKIE_SECURE cannot be false in production',
        });
      }
    }
  })
  .transform((parsed) => ({
    ...parsed,
    CORS_ORIGIN: parsed.CORS_ORIGIN ?? 'http://localhost:5173',
    APP_ORIGIN: parsed.APP_ORIGIN ?? 'http://localhost:5173',
    WEBAUTHN_RP_ID: parsed.WEBAUTHN_RP_ID ?? 'localhost',
    COOKIE_SECURE: parsed.COOKIE_SECURE ?? parsed.NODE_ENV === 'production',
    CSRF_SECRET: parsed.CSRF_SECRET ?? DEV_ONLY_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: parsed.MFA_ENCRYPTION_KEY ?? DEV_ONLY_MFA_ENCRYPTION_KEY,
    EMAIL_TRANSPORT: parsed.EMAIL_TRANSPORT ?? ('dev_capture' as const),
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
