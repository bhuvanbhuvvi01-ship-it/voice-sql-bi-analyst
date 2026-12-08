/**
 * Orchestrates a question end to end: provider → SQL guard → read-only execution → PII masking →
 * chart selection → spoken summary → history. Also used for hand-written SQL and saved questions.
 */
import { asc } from 'drizzle-orm';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import { maskingPolicies, queryHistory, synonyms, type MaskingPolicy, type MaskStrategy, type Role } from '../db/schema.js';
import { explainAst } from '../guard/explain.js';
import { GuardError, guardSql, type GuardResult } from '../guard/sql-guard.js';
import { AppError, badRequest } from '../lib/errors.js';
import type { InterpretationItem } from '../nl/engine.js';
import { buildLexicon, type Lexicon } from '../nl/lexicon.js';
import type { NlToSqlProvider } from '../nl/providers.js';
import { RETAIL_MODEL, type SemanticModel } from '../nl/semantic-model.js';
import type { SessionUser } from '../plugins/auth.js';
import type { Catalog, CatalogService } from './catalog.js';
import { chooseChart, validateChartAgainst, type ChartConfig } from './chart.js';
import type { FieldKind, QueryExecutor } from './executor.js';
import { maskedColumnsFor, maskValue } from './masking.js';
import { summarize } from './summary.js';

export interface AnswerField {
  name: string;
  kind: FieldKind;
  /** Masking strategy applied to this column, if any. */
  masked?: MaskStrategy;
}

export interface Answer {
  question: string | null;
  sql: string;
  executedSql: string;
  provider: string | null;
  interpretation: InterpretationItem[];
  explanation: string[];
  sqlExplanation: string[];
  confidence: number | null;
  unmatched: string[];
  tables: string[];
  fields: AnswerField[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  chart: ChartConfig;
  summary: string;
  historyId: string | null;
}

export interface AnalystDeps {
  db: Database;
  config: Config;
  catalog: CatalogService;
  executor: QueryExecutor;
  providers: Record<string, NlToSqlProvider>;
  model?: SemanticModel;
}

export class AnalystService {
  private policies?: Promise<MaskingPolicy[]>;
  private lexicon?: Promise<{ catalog: Catalog; lexicon: Lexicon }>;
  readonly model: SemanticModel;

  constructor(readonly deps: AnalystDeps) {
    this.model = deps.model ?? RETAIL_MODEL;
  }

  get defaultProvider(): string {
    return this.deps.config.NL_PROVIDER;
  }

  providerNames(): string[] {
    return Object.keys(this.deps.providers);
  }

  // ---- caches --------------------------------------------------------------------------------

  getPolicies(): Promise<MaskingPolicy[]> {
    this.policies ??= this.deps.db.select().from(maskingPolicies).orderBy(asc(maskingPolicies.tableName), asc(maskingPolicies.columnName));
    this.policies.catch(() => (this.policies = undefined));
    return this.policies;
  }

  invalidatePolicies() {
    this.policies = undefined;
    // Sampled values of newly masked columns must disappear from the catalog too.
    this.lexicon = undefined;
    void this.deps.catalog.refresh().catch(() => undefined);
  }

  invalidateLexicon() {
    this.lexicon = undefined;
  }

  async refreshCatalog(): Promise<Catalog> {
    this.lexicon = undefined;
    return this.deps.catalog.refresh();
  }

  private getLexicon() {
    this.lexicon ??= (async () => {
      const catalog = await this.deps.catalog.get();
      const userSynonyms = await this.deps.db.select().from(synonyms);
      return { catalog, lexicon: buildLexicon(catalog, this.model, userSynonyms) };
    })();
    this.lexicon.catch(() => (this.lexicon = undefined));
    return this.lexicon;
  }

  async maskedFor(role: Role): Promise<Map<string, MaskStrategy>> {
    return maskedColumnsFor(await this.getPolicies(), role);
  }

  // ---- operations ----------------------------------------------------------------------------

  /** Validates SQL without running it. */
  async validate(user: SessionUser, sql: string): Promise<{ canonicalSql: string; executedSql: string; tables: string[]; columns: string[]; sqlExplanation: string[] }> {
    const catalog = await this.deps.catalog.get();
    const masked = await this.maskedFor(user.role);
    const g = guardSql(sql, { catalog, maxRows: this.deps.config.MAX_RESULT_ROWS, maskedColumns: new Set(masked.keys()) });
    return { canonicalSql: g.canonicalSql, executedSql: g.executableSql, tables: g.tables, columns: g.columns, sqlExplanation: explainAst(g.ast) };
  }

  async ask(user: SessionUser, question: string, providerName?: string): Promise<Answer> {
    const name = providerName ?? this.defaultProvider;
    const provider = this.deps.providers[name];
    if (!provider) throw badRequest(`Unknown provider "${name}". Available: ${this.providerNames().join(', ')}`);
    const { catalog, lexicon } = await this.getLexicon();
    const masked = await this.maskedFor(user.role);
    let proposal;
    try {
      proposal = await provider.translate({
        question,
        catalog,
        model: this.model,
        lexicon,
        maskedColumns: new Set(masked.keys()),
        maxRows: this.deps.config.MAX_RESULT_ROWS,
      });
    } catch (err) {
      await this.record(user, { source: 'nl', question, provider: name, status: 'error', error: errorMessage(err) });
      throw err;
    }
    return this.execute(user, proposal.sql, {
      question,
      provider: proposal.provider,
      interpretation: proposal.interpretation,
      explanation: proposal.explanation,
      confidence: proposal.confidence,
      unmatched: proposal.unmatched,
      source: 'nl',
    });
  }

  async runSql(user: SessionUser, sql: string, opts: { question?: string | null; chart?: ChartConfig; record?: boolean } = {}): Promise<Answer> {
    return this.execute(user, sql, { question: opts.question ?? null, source: 'sql', chart: opts.chart, record: opts.record });
  }

  private async execute(
    user: SessionUser,
    sql: string,
    meta: {
      question: string | null;
      provider?: string;
      interpretation?: InterpretationItem[];
      explanation?: string[];
      confidence?: number;
      unmatched?: string[];
      source: 'nl' | 'sql';
      chart?: ChartConfig;
      record?: boolean;
    },
  ): Promise<Answer> {
    const catalog = await this.deps.catalog.get();
    const masked = await this.maskedFor(user.role);
    const record = meta.record !== false;
    let guarded: GuardResult;
    try {
      guarded = guardSql(sql, { catalog, maxRows: this.deps.config.MAX_RESULT_ROWS, maskedColumns: new Set(masked.keys()) });
    } catch (err) {
      if (record) await this.record(user, { source: meta.source, question: meta.question, sql, provider: meta.provider ?? null, status: 'rejected', error: errorMessage(err) });
      if (err instanceof GuardError) throw new AppError(400, err.code, err.message, { rule: err.rule, sql });
      throw err;
    }

    let result;
    try {
      result = await this.deps.executor.run(guarded.executableSql);
    } catch (err) {
      if (record) await this.record(user, { source: meta.source, question: meta.question, sql, provider: meta.provider ?? null, status: 'error', error: errorMessage(err) });
      throw err;
    }

    // Mask by result provenance: PostgreSQL reports the origin table/column of every plain column.
    const fields: AnswerField[] = result.fields.map((f) => {
      const origin = catalog.origins[`${f.tableID}:${f.columnID}`];
      const strategy = origin ? masked.get(origin) : undefined;
      return { name: f.name, kind: f.kind, ...(strategy ? { masked: strategy } : {}) };
    });
    const truncated = result.rows.length > this.deps.config.MAX_RESULT_ROWS;
    const rows = (truncated ? result.rows.slice(0, this.deps.config.MAX_RESULT_ROWS) : result.rows).map((r) =>
      r.map((v, i) => (fields[i]!.masked ? maskValue(v, fields[i]!.masked!) : v)),
    );

    let chart = chooseChart(fields, rows);
    if (meta.chart && !validateChartAgainst(meta.chart, fields)) chart = meta.chart;
    const summary = summarize(fields, rows, chart, truncated);
    const historyId = record
      ? await this.record(user, {
          source: meta.source,
          question: meta.question,
          sql,
          provider: meta.provider ?? null,
          status: 'ok',
          rowCount: rows.length,
          durationMs: result.durationMs,
          chartType: chart.type,
        })
      : null;

    return {
      question: meta.question,
      sql,
      executedSql: guarded.executableSql,
      provider: meta.provider ?? null,
      interpretation: meta.interpretation ?? [],
      explanation: meta.explanation ?? [],
      sqlExplanation: explainAst(guarded.ast),
      confidence: meta.confidence ?? null,
      unmatched: meta.unmatched ?? [],
      tables: guarded.tables,
      fields,
      rows,
      rowCount: rows.length,
      truncated,
      durationMs: result.durationMs,
      chart,
      summary,
      historyId,
    };
  }

  private async record(
    user: SessionUser,
    h: {
      source: 'nl' | 'sql';
      question?: string | null;
      sql?: string | null;
      provider?: string | null;
      status: 'ok' | 'rejected' | 'error';
      error?: string;
      rowCount?: number;
      durationMs?: number;
      chartType?: string;
    },
  ): Promise<string | null> {
    try {
      const [row] = await this.deps.db
        .insert(queryHistory)
        .values({
          userId: user.sub,
          source: h.source,
          question: h.question ?? null,
          sql: h.sql ?? null,
          provider: h.provider ?? null,
          status: h.status,
          error: h.error?.slice(0, 1000) ?? null,
          rowCount: h.rowCount ?? null,
          durationMs: h.durationMs ?? null,
          chartType: h.chartType ?? null,
        })
        .returning({ id: queryHistory.id });
      return row?.id ?? null;
    } catch {
      // History is best-effort; never fail the answer because of it.
      return null;
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof AppError ? err.message : 'Internal error';
}
