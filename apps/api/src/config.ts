import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

/** Empty strings in .env files mean "not set". */
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().url(),
    /** Connection used for analyst queries. Defaults to DATABASE_URL (with SET ROLE to ANALYTICS_ROLE). */
    ANALYTICS_DATABASE_URL: optionalString.pipe(z.string().url().optional()),
    /** Schema exposed to the analyst. Only tables in this schema are allow-listed. */
    ANALYTICS_SCHEMA: z
      .string()
      .regex(/^[a-z_][a-z0-9_]*$/, 'ANALYTICS_SCHEMA must be a lowercase identifier')
      .default('retail'),
    /** Read-only role assumed with SET LOCAL ROLE for every analyst query; empty disables. */
    ANALYTICS_ROLE: z
      .string()
      .regex(/^([a-z_][a-z0-9_]*)?$/, 'ANALYTICS_ROLE must be a lowercase identifier')
      .default('voicebi_reader'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    PORT: z.coerce.number().int().positive().default(4700),
    HOST: z.string().default('0.0.0.0'),
    CORS_ORIGINS: z.string().default('http://localhost:3700'),
    /** Defaults to true when NODE_ENV=production. Set false only when serving over plain HTTP. */
    COOKIE_SECURE: bool.optional(),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
    QUERY_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
    STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(5000),
    MAX_RESULT_ROWS: z.coerce.number().int().min(1).max(10_000).default(500),
    NL_PROVIDER: z.enum(['semantic', 'openai']).default('semantic'),
    LLM_BASE_URL: optionalString.pipe(z.string().url().optional()),
    LLM_API_KEY: optionalString,
    LLM_MODEL: z.string().default('gpt-4o-mini'),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(15_000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.NL_PROVIDER === 'openai' && !env.LLM_BASE_URL) {
      ctx.addIssue({ code: 'custom', path: ['LLM_BASE_URL'], message: 'LLM_BASE_URL is required when NL_PROVIDER=openai' });
    }
  });

export type Config = z.infer<typeof EnvSchema>;

let cached: Config | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached && env === process.env) return cached;
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}

export function cookieSecure(config: Config): boolean {
  return config.COOKIE_SECURE ?? config.NODE_ENV === 'production';
}
