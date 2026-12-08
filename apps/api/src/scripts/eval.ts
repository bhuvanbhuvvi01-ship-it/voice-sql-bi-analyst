/** Prints NL→SQL accuracy on the evaluation set against DATABASE_URL (seeded retail data). */
import pg from 'pg';
import { EVAL_SET } from '../nl/eval-set.js';
import { runEvalCase } from '../nl/eval-runner.js';
import { buildLexicon } from '../nl/lexicon.js';
import { RETAIL_MODEL } from '../nl/semantic-model.js';
import { introspect } from '../services/catalog.js';
import { QueryExecutor } from '../services/executor.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 4 });
const schema = process.env.ANALYTICS_SCHEMA ?? 'retail';
const catalog = await introspect(pool, schema);
const lexicon = buildLexicon(catalog, RETAIL_MODEL);
const executor = new QueryExecutor(pool, { schema, role: process.env.ANALYTICS_ROLE ?? 'voicebi_reader', statementTimeoutMs: 15_000 });
let passed = 0;
for (const c of EVAL_SET) {
  const r = await runEvalCase(c, { catalog, model: RETAIL_MODEL, lexicon, executor });
  if (r.pass) passed++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${c.question}${r.reason ? `\n      ${r.reason}` : ''}`);
}
console.log(`\nNL→SQL accuracy: ${passed}/${EVAL_SET.length} (${((passed / EVAL_SET.length) * 100).toFixed(1)}%)`);
await pool.end();
process.exit(passed === EVAL_SET.length ? 0 : 1);
