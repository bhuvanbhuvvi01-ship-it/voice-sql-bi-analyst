/**
 * NL→SQL providers. Every provider only *proposes* SQL; the SQL guard decides whether it runs.
 *
 *  - SemanticProvider (default): the offline grammar/intent parser, no network, deterministic.
 *  - OpenAICompatibleProvider: any server speaking the OpenAI chat-completions API (OpenAI,
 *    Azure-compatible gateways, vLLM, Ollama, LM Studio…), configured with LLM_* env vars.
 */
import { AppError } from '../lib/errors.js';
import type { Catalog } from '../services/catalog.js';
import { translate, type InterpretationItem } from './engine.js';
import type { Lexicon } from './lexicon.js';
import type { SemanticModel } from './semantic-model.js';

export interface NlRequest {
  question: string;
  catalog: Catalog;
  model: SemanticModel;
  lexicon: Lexicon;
  /** `table.column` keys the provider must not be told about values of. */
  maskedColumns: Set<string>;
  maxRows: number;
}

export interface NlResult {
  sql: string;
  provider: string;
  interpretation: InterpretationItem[];
  /** Provider-specific explanation (the SQL explainer adds a clause-by-clause one). */
  explanation: string[];
  confidence: number;
  unmatched: string[];
}

export interface NlToSqlProvider {
  readonly name: string;
  translate(req: NlRequest): Promise<NlResult>;
}

export class SemanticProvider implements NlToSqlProvider {
  readonly name = 'semantic';

  async translate(req: NlRequest): Promise<NlResult> {
    const t = translate(req.question, { catalog: req.catalog, model: req.model, lexicon: req.lexicon, listLimit: Math.min(100, req.maxRows) });
    return { ...t, provider: this.name };
  }
}

export class ProviderError extends AppError {
  constructor(message: string) {
    super(502, 'PROVIDER_ERROR', message);
  }
}

export interface OpenAIOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/** Compact schema description sent to the model (no sampled values of masked columns). */
export function schemaPrompt(catalog: Catalog, masked: Set<string>): string {
  const lines: string[] = [];
  for (const t of catalog.tables) {
    const cols = t.columns.map((c) => {
      const ref = c.references ? ` → ${c.references.table}.${c.references.column}` : '';
      const samples = !masked.has(`${t.name}.${c.name}`) && c.sampleValues.length && c.sampleValues.length <= 25 ? ` e.g. ${c.sampleValues.map((v) => `'${v}'`).join(', ')}` : '';
      return `  ${c.name} ${c.dataType}${c.isPrimaryKey ? ' PK' : ''}${ref}${samples}`;
    });
    lines.push(`${catalog.schema}.${t.name} (${t.rowCount} rows)\n${cols.join('\n')}`);
  }
  return lines.join('\n');
}

export class OpenAICompatibleProvider implements NlToSqlProvider {
  readonly name = 'openai';
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OpenAIOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async translate(req: NlRequest): Promise<NlResult> {
    const system = [
      'You translate business questions into a single PostgreSQL SELECT statement.',
      `Only use these tables of schema "${req.catalog.schema}" (always schema-qualify them):`,
      schemaPrompt(req.catalog, req.maskedColumns),
      'Rules: read-only SELECT only; no DDL/DML; no functions with side effects; use explicit JOINs on the foreign keys shown;',
      `alias aggregates with snake_case names; add LIMIT ${Math.min(req.maxRows, 100)} to row listings; dates are DATE columns, today is CURRENT_DATE.`,
      'Respond with JSON only: {"sql": "...", "explanation": ["step", "..."]}',
    ].join('\n');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: 0,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: req.question },
          ],
        }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ProviderError((err as Error).name === 'AbortError' ? 'The language model did not answer in time' : 'Could not reach the language model');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new ProviderError(`The language model returned HTTP ${res.status}`);
    let body: { choices?: { message?: { content?: string } }[] };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new ProviderError('The language model returned invalid JSON');
    }
    const content = body.choices?.[0]?.message?.content;
    if (!content) throw new ProviderError('The language model returned an empty answer');
    const parsed = parseModelAnswer(content);
    if (!parsed.sql) throw new ProviderError('The language model did not return SQL');
    return {
      sql: parsed.sql,
      provider: this.name,
      interpretation: [{ kind: 'note', text: `Generated by ${this.opts.model}` }],
      explanation: parsed.explanation,
      confidence: 0.7,
      unmatched: [],
    };
  }
}

/** Accepts `{"sql": …}` JSON, a ```sql fenced block, or raw SQL. */
export function parseModelAnswer(content: string): { sql: string; explanation: string[] } {
  const trimmed = content.trim();
  const jsonText = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    const obj = JSON.parse(jsonText) as { sql?: unknown; explanation?: unknown };
    if (typeof obj.sql === 'string') {
      const explanation = Array.isArray(obj.explanation) ? obj.explanation.filter((x): x is string => typeof x === 'string').slice(0, 20) : typeof obj.explanation === 'string' ? [obj.explanation] : [];
      return { sql: obj.sql.trim(), explanation };
    }
  } catch {
    /* not JSON */
  }
  const fence = trimmed.match(/```(?:sql|postgresql)?\s*([\s\S]*?)```/i);
  return { sql: (fence ? fence[1]! : trimmed).trim(), explanation: [] };
}

export interface ProviderSet {
  primary: NlToSqlProvider;
  fallback?: NlToSqlProvider;
}
