import { guardSql } from '../guard/sql-guard.js';
import type { Catalog } from '../services/catalog.js';
import type { QueryExecutor } from '../services/executor.js';
import { translate } from './engine.js';
import type { EvalCase } from './eval-set.js';
import type { Lexicon } from './lexicon.js';
import type { SemanticModel } from './semantic-model.js';

export interface EvalOutcome {
  question: string;
  pass: boolean;
  sql?: string;
  reason?: string;
}

const close = (a: unknown, b: unknown) => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 0.011 + Math.abs(b) * 1e-9;
  return String(a) === String(b);
};
const key = (r: unknown[]) => JSON.stringify(r.map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)));

export function sameRows(actual: unknown[][], expected: unknown[][], ordered: boolean): string | undefined {
  if (actual.length !== expected.length) return `expected ${expected.length} rows, got ${actual.length}`;
  const a = ordered ? actual : [...actual].sort((x, y) => key(x).localeCompare(key(y)));
  const e = ordered ? expected : [...expected].sort((x, y) => key(x).localeCompare(key(y)));
  for (let i = 0; i < a.length; i++) {
    const ra = a[i]!;
    const re = e[i]!;
    if (ra.length !== re.length) return `row ${i}: expected ${re.length} columns, got ${ra.length}`;
    for (let j = 0; j < ra.length; j++) if (!close(ra[j], re[j])) return `row ${i} col ${j}: expected ${JSON.stringify(re[j])}, got ${JSON.stringify(ra[j])}`;
  }
  return undefined;
}

export async function runEvalCase(
  c: EvalCase,
  ctx: { catalog: Catalog; model: SemanticModel; lexicon: Lexicon; executor: QueryExecutor },
): Promise<EvalOutcome> {
  let sql: string | undefined;
  try {
    sql = translate(c.question, { catalog: ctx.catalog, model: ctx.model, lexicon: ctx.lexicon }).sql;
    const g = guardSql(sql, { catalog: ctx.catalog, maxRows: 10_000 });
    const [actual, expected] = await Promise.all([ctx.executor.run(g.canonicalSql), ctx.executor.run(c.expected)]);
    const diff = sameRows(actual.rows, expected.rows, !!c.ordered);
    return { question: c.question, pass: !diff, sql, ...(diff ? { reason: diff } : {}) };
  } catch (err) {
    return { question: c.question, pass: false, sql, reason: (err as Error).message };
  }
}
