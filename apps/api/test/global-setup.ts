import pg from 'pg';
import { runMigrations } from '../src/db/migrate.js';
import { seedRetail } from '../src/scripts/retail-data.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/voicebi_test';

/** Recreates clean app + retail schemas in the test database and seeds the demo data once per run. */
export default async function setup() {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      'DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA IF EXISTS retail CASCADE; CREATE SCHEMA public;',
    );
  } finally {
    await client.end();
  }
  await runMigrations(TEST_DATABASE_URL);
  const seed = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await seed.connect();
  try {
    await seed.query('BEGIN');
    await seedRetail(seed);
    await seed.query('COMMIT');
  } finally {
    await seed.end();
  }
}
