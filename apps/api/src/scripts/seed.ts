/**
 * Seeds the demo retail dataset, a few admin synonyms, and (when SEED_PASSWORD is set) demo users
 * for every role with saved questions and a dashboard.
 *
 *   node dist/scripts/seed.js           # idempotent: skips anything that already has data
 *   node dist/scripts/seed.js --force   # regenerates the retail dataset (and demo content)
 *
 * Run migrations first (`node dist/db/migrate.js`).
 */
import bcrypt from 'bcryptjs';
import { count, eq, inArray } from 'drizzle-orm';
import pg from 'pg';
import { createDb } from '../db/client.js';
import { dashboardItems, dashboards, savedQuestions, synonyms, users } from '../db/schema.js';
import { translate } from '../nl/engine.js';
import { buildLexicon } from '../nl/lexicon.js';
import { RETAIL_MODEL } from '../nl/semantic-model.js';
import { introspect } from '../services/catalog.js';
import { chooseChart } from '../services/chart.js';
import { QueryExecutor } from '../services/executor.js';
import { resetRetail, retailHasData, seedRetail } from './retail-data.js';

const DEMO_USERS = [
  { email: 'admin@vox.dev', name: 'Ada Admin', role: 'ADMIN' as const },
  { email: 'analyst@vox.dev', name: 'Alan Analyst', role: 'ANALYST' as const },
  { email: 'viewer@vox.dev', name: 'Vera Viewer', role: 'VIEWER' as const },
];

const DEFAULT_SYNONYMS = [
  { term: 'gadgets', kind: 'value' as const, target: 'categories.name=Electronics' },
  { term: 'bestsellers', kind: 'measure' as const, target: 'units' },
  { term: 'patrons', kind: 'table' as const, target: 'customers' },
];

const DEMO_QUESTIONS = [
  'Revenue by month',
  'Revenue by category last 90 days',
  'Top 5 products by revenue this year',
  'Orders by channel by month this year',
  'Average order value by region',
  'What percentage of orders were cancelled?',
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const force = process.argv.includes('--force');
  const password = process.env.SEED_PASSWORD?.trim();
  const schema = process.env.ANALYTICS_SCHEMA ?? 'retail';
  const { db, pool } = createDb(url, 4);

  try {
    // ---- retail dataset ----
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if ((await retailHasData(client)) && !force) {
        console.log('Retail dataset already present; skipping (pass --force to regenerate).');
      } else {
        if (force) await resetRetail(client);
        const counts = await seedRetail(client);
        console.log('Seeded retail dataset:', counts);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // ---- synonyms ----
    await db.insert(synonyms).values(DEFAULT_SYNONYMS).onConflictDoNothing();

    // ---- demo users & content ----
    if (!password) {
      console.log('SEED_PASSWORD not set; skipping demo users. The first account you register becomes ADMIN.');
      return;
    }
    const [{ total }] = (await db.select({ total: count() }).from(users)) as [{ total: number }];
    if (total > 0 && !force) {
      console.log('Users already exist; skipping demo users and content.');
      return;
    }
    const hash = await bcrypt.hash(password, 12);
    for (const u of DEMO_USERS) {
      await db
        .insert(users)
        .values({ ...u, passwordHash: hash })
        .onConflictDoUpdate({ target: users.email, set: { role: u.role, passwordHash: hash, name: u.name } });
    }
    const demo = await db.select().from(users).where(inArray(users.email, DEMO_USERS.map((u) => u.email)));
    const admin = demo.find((u) => u.email === 'admin@vox.dev')!;
    const analyst = demo.find((u) => u.email === 'analyst@vox.dev')!;
    console.log(`Demo users: ${DEMO_USERS.map((u) => `${u.email} (${u.role})`).join(', ')}`);

    // Saved questions are produced by the real NL engine and charted from real results.
    await db.delete(dashboards).where(inArray(dashboards.ownerId, [admin.id, analyst.id]));
    await db.delete(savedQuestions).where(inArray(savedQuestions.ownerId, [admin.id, analyst.id]));
    const analyticsPool = new pg.Pool({ connectionString: process.env.ANALYTICS_DATABASE_URL || url, max: 2 });
    try {
      const catalog = await introspect(analyticsPool, schema, (t, c) => t === 'customers' && (c === 'email' || c === 'phone'));
      const lexicon = buildLexicon(catalog, RETAIL_MODEL);
      const executor = new QueryExecutor(analyticsPool, { schema, role: process.env.ANALYTICS_ROLE ?? 'voicebi_reader', statementTimeoutMs: 15_000 });
      const saved = [];
      for (const q of DEMO_QUESTIONS) {
        const t = translate(q, { catalog, model: RETAIL_MODEL, lexicon });
        const res = await executor.run(t.sql);
        const chart = { ...chooseChart(res.fields, res.rows), title: q };
        const [row] = await db.insert(savedQuestions).values({ ownerId: analyst.id, title: q, question: q, sql: t.sql, chart }).returning();
        saved.push(row!);
      }
      const [dash] = await db
        .insert(dashboards)
        .values({ ownerId: analyst.id, name: 'Sales overview', description: 'Revenue trend, category mix, best sellers and channel performance.' })
        .returning();
      await db.insert(dashboardItems).values(saved.map((s, i) => ({ dashboardId: dash!.id, savedQuestionId: s.id, position: i, width: i === 0 ? ('full' as const) : ('half' as const) })));
      await db.update(dashboards).set({ updatedAt: new Date() }).where(eq(dashboards.id, dash!.id));
      console.log(`Created ${saved.length} saved questions and the "Sales overview" dashboard.`);
    } finally {
      await analyticsPool.end();
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
