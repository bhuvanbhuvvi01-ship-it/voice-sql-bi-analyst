import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EVAL_SET } from '../src/nl/eval-set.js';
import { runEvalCase, type EvalOutcome } from '../src/nl/eval-runner.js';
import { buildLexicon, type Lexicon } from '../src/nl/lexicon.js';
import { RETAIL_MODEL } from '../src/nl/semantic-model.js';
import { introspect, type Catalog } from '../src/services/catalog.js';
import { QueryExecutor } from '../src/services/executor.js';
import { TEST_DATABASE_URL } from './global-setup.js';

let pool: pg.Pool;
let catalog: Catalog;
let lexicon: Lexicon;
let executor: QueryExecutor;
const outcomes: EvalOutcome[] = [];

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4 });
  catalog = await introspect(pool, 'retail', (t, c) => t === 'customers' && (c === 'email' || c === 'phone'));
  lexicon = buildLexicon(catalog, RETAIL_MODEL);
  executor = new QueryExecutor(pool, { schema: 'retail', role: 'voicebi_reader', statementTimeoutMs: 15_000 });
});
afterAll(async () => {
  await pool.end();
});

describe(`NL→SQL evaluation set (${EVAL_SET.length} questions, results compared with hand-written SQL)`, () => {
  it('has at least 40 questions covering every feature', () => {
    expect(EVAL_SET.length).toBeGreaterThanOrEqual(40);
    const tags = new Set(EVAL_SET.flatMap((c) => c.tags));
    for (const t of ['time', 'relative-time', 'time-grain', 'top-n', 'superlative', 'join', 'having', 'value-filter', 'comparison', 'negation', 'fan-out-safe', 'speech-typo', 'list', 'distinct', 'share']) {
      expect(tags, t).toContain(t);
    }
  });

  it.each(EVAL_SET.map((c) => [c.question, c] as const))('%s', async (_q, c) => {
    const r = await runEvalCase(c, { catalog, model: RETAIL_MODEL, lexicon, executor });
    outcomes.push(r);
    expect(r.reason ?? 'ok', `generated SQL:\n${r.sql}`).toBe('ok');
  });

  it('reaches 100% accuracy', () => {
    const passed = outcomes.filter((o) => o.pass).length;
    console.log(`NL→SQL accuracy: ${passed}/${EVAL_SET.length}`);
    expect(passed).toBe(EVAL_SET.length);
  });
});
