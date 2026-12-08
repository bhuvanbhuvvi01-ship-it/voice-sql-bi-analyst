import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { maskingPolicies } from './db/schema.js';
import { AppError } from './lib/errors.js';
import { OpenAICompatibleProvider, SemanticProvider, type NlToSqlProvider } from './nl/providers.js';
import authPlugin from './plugins/auth.js';
import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboards.js';
import historyRoutes from './routes/history.js';
import policyRoutes from './routes/policies.js';
import queryRoutes from './routes/query.js';
import savedRoutes from './routes/saved.js';
import schemaRoutes from './routes/schema.js';
import synonymRoutes from './routes/synonyms.js';
import userRoutes from './routes/users.js';
import { AnalystService } from './services/analyst.js';
import { CatalogService } from './services/catalog.js';
import { QueryExecutor } from './services/executor.js';

export interface AppContext {
  config: Config;
  db: Database;
  /** Pool for analyst queries (read-only role, READ ONLY transactions). */
  analyticsPool: pg.Pool;
  analyst: AnalystService;
  executor: QueryExecutor;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
  interface FastifyContextConfig {
    /** Rate-limit group, used in docs and error messages. */
    group?: 'auth' | 'query' | 'default';
  }
}

export interface BuildOptions {
  config: Config;
  db: Database;
  analyticsPool: pg.Pool;
  /** Override providers (tests). */
  providers?: Record<string, NlToSqlProvider>;
}

export function buildProviders(config: Config): Record<string, NlToSqlProvider> {
  const providers: Record<string, NlToSqlProvider> = { semantic: new SemanticProvider() };
  if (config.LLM_BASE_URL) {
    providers.openai = new OpenAICompatibleProvider({
      baseUrl: config.LLM_BASE_URL,
      apiKey: config.LLM_API_KEY,
      model: config.LLM_MODEL,
      timeoutMs: config.LLM_TIMEOUT_MS,
    });
  }
  return providers;
}

export async function buildApp(opts: BuildOptions): Promise<FastifyInstance> {
  const { config, db, analyticsPool } = opts;
  const catalog = new CatalogService(analyticsPool, config.ANALYTICS_SCHEMA, async () => {
    const rows = await db.select({ t: maskingPolicies.tableName, c: maskingPolicies.columnName }).from(maskingPolicies);
    const set = new Set(rows.map((r) => `${r.t}.${r.c}`));
    return (t, c) => set.has(`${t}.${c}`);
  });
  const executor = new QueryExecutor(analyticsPool, {
    schema: config.ANALYTICS_SCHEMA,
    role: config.ANALYTICS_ROLE,
    statementTimeoutMs: config.STATEMENT_TIMEOUT_MS,
  });
  const analyst = new AnalystService({ db, config, catalog, executor, providers: opts.providers ?? buildProviders(config) });
  const context: AppContext = { config, db, analyticsPool, analyst, executor };

  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : { level: config.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 256 * 1024,
    trustProxy: true,
    genReqId: () => crypto.randomUUID(),
  });
  app.decorate('ctx', context);

  await app.register(cors, {
    origin: config.CORS_ORIGINS.split(',').map((o) => o.trim()),
    credentials: true,
  });
  // Cookies + JWT first, so rate-limit keys can use the signed-in user.
  await app.register(authPlugin, { secret: config.JWT_SECRET });

  // Every route is limited per client by default (global: true). Route groups override `max`
  // through `config.rateLimit`: auth (per IP, strict) and query execution (per user).
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    keyGenerator: (req) => app.sessionKey(req),
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      error: { code: 'RATE_LIMITED', message: `Too many requests; try again in ${Math.ceil(ctx.ttl / 1000)}s` },
    }),
  });

  app.setErrorHandler((err: FastifyError | AppError | ZodError, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } });
    }
    const status = err.statusCode ?? 500;
    if (status === 429) {
      return reply.status(429).send({ error: { code: 'RATE_LIMITED', message: 'Too many requests; slow down and try again shortly' } });
    }
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    return reply.status(status).send({
      error: {
        code: status === 400 ? 'BAD_REQUEST' : (err.code ?? 'INTERNAL_ERROR'),
        message: status >= 500 ? 'Internal server error' : err.message,
      },
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url.split('?')[0]} not found` } });
  });

  app.get('/health', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      const readOnlyRole = await executor.readOnlyRoleActive();
      return { status: 'ok', time: new Date().toISOString(), guard: { readOnlyRole, statementTimeoutMs: config.STATEMENT_TIMEOUT_MS } };
    } catch {
      return reply.status(503).send({ status: 'unavailable', time: new Date().toISOString() });
    }
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(userRoutes, { prefix: '/users' });
      await api.register(schemaRoutes, { prefix: '/schema' });
      await api.register(queryRoutes, { prefix: '/query' });
      await api.register(historyRoutes, { prefix: '/history' });
      await api.register(savedRoutes, { prefix: '/saved' });
      await api.register(dashboardRoutes, { prefix: '/dashboards' });
      await api.register(policyRoutes, { prefix: '/policies' });
      await api.register(synonymRoutes, { prefix: '/synonyms' });
    },
    { prefix: '/api' },
  );

  return app;
}
