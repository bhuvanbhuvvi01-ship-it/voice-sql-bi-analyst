import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import pg from 'pg';

async function main() {
  const config = loadConfig();
  const { db, pool } = createDb(config.DATABASE_URL);
  const analyticsPool = new pg.Pool({ connectionString: config.ANALYTICS_DATABASE_URL ?? config.DATABASE_URL, max: 10 });
  const app = await buildApp({ config, db, analyticsPool });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await Promise.all([pool.end(), analyticsPool.end()]);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.PORT, host: config.HOST });
  if (!(await app.ctx.executor.readOnlyRoleActive()) && config.ANALYTICS_ROLE) {
    app.log.warn(`Read-only role "${config.ANALYTICS_ROLE}" is not usable by this database user; queries still run in READ ONLY transactions behind the SQL guard. Run migrations as a role that can create roles.`);
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
