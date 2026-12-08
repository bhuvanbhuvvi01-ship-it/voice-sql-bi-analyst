import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDb, type DbHandle } from '../src/db/client.js';
import type { NlToSqlProvider } from '../src/nl/providers.js';
import { TEST_DATABASE_URL } from './global-setup.js';

export interface TestContext {
  app: FastifyInstance;
  config: Config;
  handle: DbHandle;
  analyticsPool: pg.Pool;
  close: () => Promise<void>;
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    LOG_LEVEL: 'silent',
    BCRYPT_ROUNDS: '4',
    RATE_LIMIT_PER_MINUTE: '10000',
    AUTH_RATE_LIMIT_PER_MINUTE: '1000',
    QUERY_RATE_LIMIT_PER_MINUTE: '1000',
    ...overrides,
  });
}

export async function createTestContext(overrides: Record<string, string> = {}, providers?: Record<string, NlToSqlProvider>): Promise<TestContext> {
  const config = testConfig(overrides);
  const handle = createDb(config.DATABASE_URL, 5);
  const analyticsPool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 5 });
  const app = await buildApp({ config, db: handle.db, analyticsPool, providers });
  await app.ready();
  return {
    app,
    config,
    handle,
    analyticsPool,
    close: async () => {
      await app.close();
      await handle.pool.end();
      await analyticsPool.end();
    },
  };
}

/** Clears application tables (not the retail dataset) and restores default masking policies. */
export async function resetState(ctx: TestContext): Promise<void> {
  await ctx.handle.db.execute(sql`TRUNCATE dashboard_items, dashboards, saved_questions, query_history, synonyms, users CASCADE`);
  await ctx.handle.db.execute(sql`DELETE FROM masking_policies`);
  await ctx.handle.db.execute(
    sql`INSERT INTO masking_policies (table_name, column_name, strategy, exempt_roles) VALUES ('customers', 'email', 'email', '{ADMIN}'), ('customers', 'phone', 'partial', '{ADMIN}')`,
  );
  ctx.app.ctx.analyst.invalidatePolicies();
  ctx.app.ctx.analyst.invalidateLexicon();
}

export async function register(app: FastifyInstance, email: string, password = 'Passw0rd!') {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, name: email.split('@')[0], password } });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const json = res.json() as { token: string; user: { id: string; role: string } };
  return { token: json.token, userId: json.user.id, role: json.user.role };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Registers an admin plus an analyst and a viewer (roles granted by the admin). */
export async function team(ctx: TestContext) {
  const admin = await register(ctx.app, 'admin@acme.io');
  const analyst = await register(ctx.app, 'analyst@acme.io');
  const viewer = await register(ctx.app, 'viewer@acme.io');
  await ctx.app.inject({ method: 'PATCH', url: `/api/users/${analyst.userId}/role`, headers: bearer(admin.token), payload: { role: 'ANALYST' } });
  // Roles live in the JWT, so log in again to pick up the new role.
  const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'analyst@acme.io', password: 'Passw0rd!' } });
  return { admin: admin.token, analyst: (login.json() as { token: string }).token, viewer: viewer.token, analystId: analyst.userId, adminId: admin.userId };
}
