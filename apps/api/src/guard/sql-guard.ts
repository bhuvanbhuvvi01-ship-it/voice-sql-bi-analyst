/**
 * Static SQL guard. Every query (from the semantic parser, an LLM or a human) passes through
 * here before it reaches the database:
 *
 *  1. Parsed with a real PostgreSQL grammar (pgsql-ast-parser). Exactly one statement.
 *  2. Only SELECT / UNION / non-recursive WITH whose bindings are themselves SELECTs.
 *  3. Fail-closed AST walk: any node type, operator, function, cast or keyword that is not
 *     explicitly allow-listed is rejected (DML in CTEs, pg_sleep, set_config, dblink, FOR UPDATE…).
 *  4. Scope-aware name resolution: every table must be an introspected table of the analytics
 *     schema, every column must exist; other schemas (pg_catalog, public…) are unreachable.
 *  5. Masked (PII) columns may only be selected bare in the outermost SELECT list, so their values
 *     can be masked by result provenance and never leak through filters, joins or expressions.
 *  6. The AST is re-serialised and that canonical text, not the user's text, is executed, wrapped
 *     in an outer LIMIT. The round-trip must re-parse to an identical AST.
 */
import { isDeepStrictEqual } from 'node:util';
import { parse, toSql, type Expr, type From, type SelectedColumn, type SelectStatement, type Statement } from 'pgsql-ast-parser';
import { AppError } from '../lib/errors.js';
import type { Catalog, TableInfo } from '../services/catalog.js';

export const MAX_SQL_LENGTH = 10_000;
const MAX_DEPTH = 60;

export class GuardError extends AppError {
  constructor(
    message: string,
    public readonly rule: string,
  ) {
    super(400, 'SQL_REJECTED', message, { rule });
    this.name = 'GuardError';
  }
}

export const ALLOWED_FUNCTIONS = new Set([
  // aggregates
  'count', 'sum', 'avg', 'min', 'max', 'stddev', 'stddev_pop', 'stddev_samp', 'variance', 'var_pop', 'var_samp',
  'bool_and', 'bool_or', 'every', 'percentile_cont', 'percentile_disc', 'mode', 'corr',
  // window
  'row_number', 'rank', 'dense_rank', 'ntile', 'lag', 'lead', 'first_value', 'last_value', 'nth_value', 'percent_rank', 'cume_dist',
  // math
  'round', 'abs', 'ceil', 'ceiling', 'floor', 'trunc', 'sign', 'sqrt', 'power', 'exp', 'ln', 'log', 'mod', 'greatest', 'least',
  // conditional
  'coalesce', 'nullif', 'exists',
  // text
  'lower', 'upper', 'initcap', 'length', 'char_length', 'trim', 'btrim', 'ltrim', 'rtrim', 'substr', 'substring', 'left', 'right',
  'replace', 'concat', 'concat_ws', 'split_part', 'strpos', 'lpad', 'rpad', 'to_char', 'to_number',
  // date
  'date_trunc', 'date_part', 'to_date', 'age', 'make_date', 'now',
]);

const ALLOWED_BINARY = new Set([
  'AND', 'OR', '=', '!=', '<>', '<', '>', '<=', '>=', '+', '-', '*', '/', '%', '^', '||',
  'LIKE', 'NOT LIKE', 'ILIKE', 'NOT ILIKE', 'IN', 'NOT IN', '~', '~*', '!~', '!~*',
]);
const ALLOWED_UNARY = new Set(['+', '-', 'NOT', 'IS NULL', 'IS NOT NULL', 'IS TRUE', 'IS FALSE', 'IS NOT TRUE', 'IS NOT FALSE']);
const ALLOWED_KEYWORDS = new Set(['current_date', 'current_timestamp', 'current_time', 'localtimestamp', 'localtime']);
const ALLOWED_CASTS = new Set([
  'int', 'int2', 'int4', 'int8', 'integer', 'bigint', 'smallint', 'numeric', 'decimal', 'real', 'float', 'float4', 'float8',
  'double precision', 'text', 'varchar', 'character varying', 'date', 'timestamp', 'timestamptz',
  'timestamp without time zone', 'timestamp with time zone', 'interval', 'boolean', 'bool',
]);

export interface GuardOptions {
  catalog: Catalog;
  maxRows: number;
  /** `table.column` keys masked for the current user. */
  maskedColumns?: Set<string>;
}

export interface GuardResult {
  /** Canonical SQL re-serialised from the validated AST (no outer limit). */
  canonicalSql: string;
  /** What is actually executed: canonical SQL wrapped in an outer LIMIT of maxRows + 1. */
  executableSql: string;
  tables: string[];
  /** Fully qualified `table.column` references. */
  columns: string[];
  ast: SelectStatement;
}

type Source =
  | { alias: string; kind: 'table'; table: TableInfo }
  | { alias: string; kind: 'derived'; columns: Set<string> | null };

interface Scope {
  sources: Source[];
  parent?: Scope;
  ctes: Map<string, Set<string> | null>;
  outputAliases: Set<string>;
}

interface Ctx {
  catalog: Catalog;
  masked: Set<string>;
  tables: Set<string>;
  columns: Set<string>;
}

const reject = (message: string, rule: string): never => {
  throw new GuardError(message, rule);
};

function stripLocations<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (k, val: unknown) => (k === '_location' ? undefined : val))) as T;
}

/** Validates a query and returns the canonical executable form. Throws GuardError when rejected. */
export function guardSql(sql: string, opts: GuardOptions): GuardResult {
  if (typeof sql !== 'string' || !sql.trim()) reject('The query is empty', 'empty');
  if (sql.length > MAX_SQL_LENGTH) reject(`Queries are limited to ${MAX_SQL_LENGTH} characters`, 'too_long');
  // NUL bytes and other control characters have no business in a query.
  for (let i = 0; i < sql.length; i++) {
    const c = sql.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) reject('The query contains control characters', 'control_chars');
  }

  let statements: Statement[];
  try {
    statements = parse(sql);
  } catch (err) {
    const first = (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? 'syntax error';
    return reject(`Could not parse the SQL (${first.slice(0, 160)}). Only plain PostgreSQL SELECT syntax is accepted.`, 'parse_error');
  }
  if (statements.length !== 1) reject('Exactly one statement is allowed (multiple statements / "; DROP …" are blocked)', 'multiple_statements');
  const stmt = statements[0]!;
  if (!isSelectLike(stmt)) reject(`Only read-only SELECT queries are allowed (got ${stmt.type.toUpperCase()})`, 'not_select');

  const ctx: Ctx = { catalog: opts.catalog, masked: opts.maskedColumns ?? new Set(), tables: new Set(), columns: new Set() };
  const ast = stmt as SelectStatement;
  checkStatement(ast, ctx, undefined, true, 0);

  const canonicalSql = toSql.statement(ast).replace(/\s+/g, ' ').trim();
  let reparsed: Statement[];
  try {
    reparsed = parse(canonicalSql);
  } catch {
    return reject('The query could not be normalised safely', 'roundtrip');
  }
  if (reparsed.length !== 1 || !isDeepStrictEqual(stripLocations(reparsed[0]), stripLocations(ast))) {
    reject('The query could not be normalised safely', 'roundtrip');
  }
  const limit = Math.max(1, Math.floor(opts.maxRows)) + 1;
  return {
    canonicalSql,
    executableSql: `SELECT * FROM (${canonicalSql}) AS vox_result LIMIT ${limit}`,
    tables: [...ctx.tables].sort(),
    columns: [...ctx.columns].sort(),
    ast,
  };
}

function isSelectLike(s: Statement | Expr): boolean {
  return s.type === 'select' || s.type === 'union' || s.type === 'union all' || s.type === 'with';
}

/** Walks a SELECT-like statement. `outermost` is true only for the top-level non-set SELECT. */
function checkStatement(s: SelectStatement, ctx: Ctx, parent: Scope | undefined, outermost: boolean, depth: number, ctes = new Map<string, Set<string> | null>()): Set<string> | null {
  if (depth > MAX_DEPTH) reject('The query is nested too deeply', 'too_deep');
  switch (s.type) {
    case 'select':
      return checkSelect(s, ctx, parent, outermost, depth, ctes);
    case 'union':
    case 'union all':
      checkStatement(s.left, ctx, parent, false, depth + 1, ctes);
      checkStatement(s.right, ctx, parent, false, depth + 1, ctes);
      return null;
    case 'with': {
      const scoped = new Map(ctes);
      for (const b of s.bind) {
        if (!isSelectLike(b.statement)) reject(`Common table expression "${b.alias.name}" must be a SELECT (data-modifying CTEs are blocked)`, 'cte_dml');
        const cols = checkStatement(b.statement as SelectStatement, ctx, parent, false, depth + 1, scoped);
        scoped.set(b.alias.name, cols);
      }
      if (!isSelectLike(s.in)) reject('The body of a WITH query must be a SELECT', 'cte_dml');
      return checkStatement(s.in as SelectStatement, ctx, parent, outermost, depth + 1, scoped);
    }
    default:
      return reject(`Unsupported statement: ${(s as { type: string }).type.toUpperCase()}`, 'not_select');
  }
}

const SELECT_KEYS = new Set(['type', 'columns', 'from', 'where', 'groupBy', 'having', 'limit', 'orderBy', 'distinct', '_location']);

function checkSelect(
  s: Extract<SelectStatement, { type: 'select' }>,
  ctx: Ctx,
  parent: Scope | undefined,
  outermost: boolean,
  depth: number,
  ctes: Map<string, Set<string> | null>,
): Set<string> | null {
  for (const key of Object.keys(s)) {
    if (s[key as keyof typeof s] == null) continue;
    if (key === 'for' || key === 'skip') reject('SELECT … FOR UPDATE/SHARE takes row locks and is blocked', 'locking');
    if (!SELECT_KEYS.has(key)) reject(`Unsupported SELECT clause: ${key}`, 'unsupported');
  }
  const scope: Scope = { sources: [], parent, ctes, outputAliases: new Set() };
  for (const f of s.from ?? []) addSource(f, scope, ctx, depth);
  // Join conditions are resolved after every FROM item is in scope.
  for (const f of s.from ?? []) {
    if (f.join?.on) checkExpr(f.join.on, scope, ctx, depth + 1, false);
    for (const u of f.join?.using ?? []) resolveRef(u.name, undefined, scope, ctx, false);
  }

  const outputs = new Set<string>();
  let unknownOutputs = false;
  for (const c of s.columns ?? []) {
    if (c.alias) scope.outputAliases.add(c.alias.name);
    const name = outputName(c);
    if (name === '*') unknownOutputs = true;
    else if (name) outputs.add(name);
  }
  for (const c of s.columns ?? []) checkSelectedColumn(c, scope, ctx, depth, outermost);
  if (s.where) checkExpr(s.where, scope, ctx, depth + 1, false);
  for (const g of s.groupBy ?? []) checkExpr(g, scope, ctx, depth + 1, false, true);
  if (s.having) checkExpr(s.having, scope, ctx, depth + 1, false, true);
  for (const o of s.orderBy ?? []) checkExpr(o.by, scope, ctx, depth + 1, false, true);
  if (Array.isArray(s.distinct)) for (const d of s.distinct) checkExpr(d, scope, ctx, depth + 1, false);
  if (s.limit?.limit) checkLimitExpr(s.limit.limit);
  if (s.limit?.offset) checkLimitExpr(s.limit.offset);
  return unknownOutputs ? null : outputs;
}

function checkLimitExpr(e: Expr) {
  if (e.type !== 'integer' || e.value < 0) reject('LIMIT and OFFSET must be non-negative integer literals', 'limit');
}

function outputName(c: SelectedColumn): string | undefined {
  if (c.alias) return c.alias.name;
  const e = c.expr;
  if (e.type === 'ref') return e.name;
  if (e.type === 'call') return e.function.name;
  if (e.type === 'cast' && e.operand.type === 'ref') return e.operand.name;
  return undefined;
}

function addSource(f: From, scope: Scope, ctx: Ctx, depth: number) {
  if (f.type === 'call') reject(`Set-returning function "${f.function.name}" in FROM is not allowed`, 'function');
  if ((f as { lateral?: boolean }).lateral) reject('LATERAL subqueries are not allowed', 'unsupported');
  if (f.type === 'statement') {
    const cols = checkStatement(f.statement, ctx, scope.parent, false, depth + 1, scope.ctes);
    scope.sources.push({ alias: f.alias, kind: 'derived', columns: f.columnNames ? new Set(f.columnNames.map((n) => n.name)) : cols });
    return;
  }
  if (f.type !== 'table') return reject('Unsupported FROM item', 'unsupported');
  const { name, schema, alias } = f.name;
  if ((f.name.columnNames?.length ?? 0) > 0) reject('Column alias lists on tables are not supported', 'unsupported');
  if (!schema) {
    for (let s: Scope | undefined = scope; s; s = s.parent) {
      if (s.ctes.has(name)) {
        scope.sources.push({ alias: alias ?? name, kind: 'derived', columns: s.ctes.get(name) ?? null });
        return;
      }
    }
  }
  if (schema && schema !== ctx.catalog.schema) {
    reject(`Schema "${schema}" is not accessible; only "${ctx.catalog.schema}" tables can be queried`, 'schema');
  }
  const table = ctx.catalog.tables.find((t) => t.name === name);
  if (!table) return reject(`Table "${schema ? `${schema}.` : ''}${name}" is not in the allow-list`, 'table');
  // Pin the table to the analytics schema so search_path can never redirect it.
  f.name.schema = ctx.catalog.schema;
  ctx.tables.add(name);
  scope.sources.push({ alias: alias ?? name, kind: 'table', table });
}

function checkSelectedColumn(c: SelectedColumn, scope: Scope, ctx: Ctx, depth: number, outermost: boolean) {
  const e = c.expr;
  if (e.type === 'ref') {
    // A bare column (or star) in the outermost select list is the only place a masked column may appear.
    resolveRef(e.name, e.table?.name, scope, ctx, outermost, e.table?.schema);
    return;
  }
  checkExpr(e, scope, ctx, depth + 1, false);
}

function checkExpr(e: Expr, scope: Scope, ctx: Ctx, depth: number, bareOutermost: boolean, allowOutputAlias = false): void {
  if (depth > MAX_DEPTH) reject('The query is nested too deeply', 'too_deep');
  const next = (x: Expr) => checkExpr(x, scope, ctx, depth + 1, false, allowOutputAlias);
  switch (e.type) {
    case 'integer':
    case 'numeric':
    case 'string':
    case 'boolean':
    case 'null':
      return;
    case 'ref':
      if (allowOutputAlias && !e.table && scope.outputAliases.has(e.name) && !isSourceColumn(e.name, scope)) return;
      resolveRef(e.name, e.table?.name, scope, ctx, bareOutermost, e.table?.schema);
      return;
    case 'keyword':
      if (!ALLOWED_KEYWORDS.has(e.keyword)) reject(`Keyword ${e.keyword.toUpperCase()} is not allowed`, 'keyword');
      return;
    case 'list':
      e.expressions.forEach(next);
      return;
    case 'binary':
      if (!ALLOWED_BINARY.has(e.op) || e.opSchema) reject(`Operator ${e.op} is not allowed`, 'operator');
      next(e.left);
      next(e.right);
      return;
    case 'unary':
      if (!ALLOWED_UNARY.has(e.op) || e.opSchema) reject(`Operator ${e.op} is not allowed`, 'operator');
      next(e.operand);
      return;
    case 'ternary':
      next(e.value);
      next(e.lo);
      next(e.hi);
      return;
    case 'cast': {
      const to = e.to as { name?: string; kind?: string; schema?: string };
      if (to.kind === 'array' || !to.name || to.schema || !ALLOWED_CASTS.has(to.name.toLowerCase())) {
        reject(`Cast to ${to.name ?? 'array'} is not allowed`, 'cast');
      }
      next(e.operand);
      return;
    }
    case 'extract':
      next(e.from);
      return;
    case 'substring':
      next(e.value);
      if (e.from) next(e.from);
      if (e.for) next(e.for);
      return;
    case 'case':
      if (e.value) next(e.value);
      for (const w of e.whens) {
        next(w.when);
        next(w.value);
      }
      if (e.else) next(e.else);
      return;
    case 'call': {
      const fn = e.function.name.toLowerCase();
      if (e.function.schema) reject(`Schema-qualified function ${e.function.schema}.${fn}() is not allowed`, 'function');
      if (!ALLOWED_FUNCTIONS.has(fn)) reject(`Function ${fn}() is not allowed`, 'function');
      for (const a of e.args) {
        if (a.type === 'ref' && a.name === '*' && !a.table) {
          if (fn !== 'count') reject('* is only allowed in count(*)', 'function');
          continue;
        }
        next(a);
      }
      if (e.filter) next(e.filter);
      for (const o of e.orderBy ?? []) next(o.by);
      if (e.withinGroup) next(e.withinGroup.by);
      if (e.over) {
        for (const p of e.over.partitionBy ?? []) next(p);
        for (const o of e.over.orderBy ?? []) next(o.by);
      }
      return;
    }
    case 'select':
    case 'union':
    case 'union all':
    case 'with': {
      const sub: Scope = { sources: [], parent: scope, ctes: scope.ctes, outputAliases: new Set() };
      checkStatement(e, ctx, sub, false, depth + 1, scope.ctes);
      return;
    }
    default:
      reject(`Unsupported SQL construct: ${e.type}`, 'unsupported');
  }
}

function isSourceColumn(name: string, scope: Scope): boolean {
  return scope.sources.some((s) => (s.kind === 'table' ? s.table.columns.some((c) => c.name === name) : !!s.columns?.has(name)));
}

function findSource(alias: string, scope: Scope): Source | undefined {
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    const hit = s.sources.find((x) => x.alias === alias);
    if (hit) return hit;
  }
  return undefined;
}

function recordColumn(table: TableInfo, column: string, ctx: Ctx, bareOutermost: boolean) {
  const key = `${table.name}.${column}`;
  ctx.columns.add(key);
  if (ctx.masked.has(key) && !bareOutermost) {
    reject(
      `Column ${key} is masked by policy: it can only be selected directly in the outer SELECT list, not filtered, grouped, sorted, joined or transformed`,
      'masked_column',
    );
  }
}

function recordStar(source: Source, ctx: Ctx, bareOutermost: boolean) {
  if (source.kind !== 'table') return;
  for (const c of source.table.columns) recordColumn(source.table, c.name, ctx, bareOutermost);
}

function resolveRef(name: string, qualifier: string | undefined, scope: Scope, ctx: Ctx, bareOutermost: boolean, schema?: string) {
  if (schema && schema !== ctx.catalog.schema) reject(`Schema "${schema}" is not accessible`, 'schema');
  if (qualifier) {
    const src = findSource(qualifier, scope);
    if (!src) return reject(`Unknown table reference "${qualifier}"`, 'column');
    if (name === '*') return recordStar(src, ctx, bareOutermost);
    if (src.kind === 'derived') {
      if (src.columns && !src.columns.has(name)) reject(`Column "${qualifier}.${name}" does not exist`, 'column');
      return;
    }
    if (!src.table.columns.some((c) => c.name === name)) reject(`Column "${qualifier}.${name}" does not exist`, 'column');
    return recordColumn(src.table, name, ctx, bareOutermost);
  }
  if (name === '*') {
    if (scope.sources.length === 0) reject('SELECT * needs a FROM clause', 'column');
    for (const s of scope.sources) recordStar(s, ctx, bareOutermost);
    return;
  }
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    const tableHits = s.sources.filter((x): x is Extract<Source, { kind: 'table' }> => x.kind === 'table' && x.table.columns.some((c) => c.name === name));
    const derivedHits = s.sources.filter((x) => x.kind === 'derived' && (x.columns === null || x.columns.has(name)));
    if (tableHits.length + derivedHits.length > 1 && tableHits.length > 0) {
      reject(`Column reference "${name}" is ambiguous; qualify it with a table alias`, 'ambiguous');
    }
    if (tableHits.length === 1) return recordColumn(tableHits[0]!.table, name, ctx, bareOutermost);
    if (derivedHits.length > 0) return;
  }
  reject(`Column "${name}" does not exist in the referenced tables`, 'column');
}
