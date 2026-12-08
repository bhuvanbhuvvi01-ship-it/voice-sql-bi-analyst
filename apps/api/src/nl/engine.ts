/**
 * Offline semantic NL→SQL parser.
 *
 * Pipeline: normalise → claim comparisons / time expressions / rankings → match lexicon phrases
 * (tables, columns, measures, sampled values; fuzzy for misheard words) → read keywords
 * (aggregates, "by/per", negation) → assemble a typed query plan → choose a fan-out-safe grain and
 * join path over the FK graph → render PostgreSQL. Every step is recorded for the explanation.
 */
import { AppError } from '../lib/errors.js';
import { quoteLiteral } from '../lib/sql.js';
import type { Catalog, ColumnInfo, TableInfo } from '../services/catalog.js';
import type { LexTarget, Lexicon } from './lexicon.js';
import { AliasMap, JoinGraph, type Edge } from './planner.js';
import type { Agg, MeasureDef, SemanticModel } from './semantic-model.js';
import { normalize, singular, STOPWORDS } from './text.js';
import { boundSql, extractTime, type Grain, type TimeRange } from './time.js';

export interface InterpretationItem {
  kind: 'measure' | 'dimension' | 'filter' | 'time' | 'sort' | 'limit' | 'entity' | 'note';
  text: string;
}

export interface Translation {
  sql: string;
  interpretation: InterpretationItem[];
  explanation: string[];
  confidence: number;
  unmatched: string[];
}

export class NlParseError extends AppError {
  constructor(message: string, details: { unmatched: string[]; suggestions: string[] }) {
    super(422, 'NOT_UNDERSTOOD', message, details);
  }
}

export interface EngineContext {
  catalog: Catalog;
  model: SemanticModel;
  lexicon: Lexicon;
  today?: Date;
  /** Default LIMIT for row listings. */
  listLimit?: number;
}

// ---------------------------------------------------------------------------------------------
// Plan types
// ---------------------------------------------------------------------------------------------

type ColRef = { table: string; column: string };

interface MeasurePlan {
  alias: string;
  label: string;
  agg: Agg;
  /** measure definition (sum/avg of an expression) */
  def?: MeasureDef;
  /** plain column aggregate */
  column?: ColRef;
  /** COUNT(DISTINCT table.pk) */
  countTable?: string;
  /** Percentage of counted rows matching these conditions. */
  share?: FilterPlan[];
  currency?: boolean;
}

type DimPlan =
  | { kind: 'column'; ref: ColRef; alias: string }
  | { kind: 'label'; table: string; alias: string }
  | { kind: 'time'; ref?: ColRef; grain: Grain; alias: string };

interface FilterPlan {
  ref: ColRef;
  op: '=' | '<>' | 'IN' | 'NOT IN' | '>' | '>=' | '<' | '<=' | 'BETWEEN' | 'ILIKE';
  values: (string | number)[];
  label: string;
}

interface HavingPlan {
  measure: MeasurePlan;
  op: string;
  values: number[];
}

interface Comparison {
  op: '>' | '>=' | '<' | '<=' | '=' | 'BETWEEN';
  values: number[];
  start: number;
  end: number;
}

interface Mention {
  start: number;
  end: number;
  target: LexTarget;
  alts: LexTarget[];
  text: string;
  role?: 'dim' | 'measure' | 'rank' | 'filter' | 'entity' | 'compare' | 'context' | 'subject';
  negated?: boolean;
}

const AGG_WORDS: { re: RegExp; agg: Agg; count?: boolean }[] = [
  { re: /\b(how many|number of|count of|count|counts|total number of|no of|amount of)\b/g, agg: 'count', count: true },
  { re: /\b(average|avg|mean|typical)\b/g, agg: 'avg' },
  { re: /\b(total|sum of|sum|overall|combined|aggregate)\b/g, agg: 'sum' },
  { re: /\b(maximum|max)\b/g, agg: 'max' },
  { re: /\b(minimum|min)\b/g, agg: 'min' },
];

const COMPARATORS: [RegExp, Comparison['op']][] = [
  [/^(more than|greater than|over|above|exceeding|exceeds|exceed|higher than|bigger than|larger than|gt|beyond)$/, '>'],
  [/^(at least|no less than|minimum of|gte|or more)$/, '>='],
  [/^(less than|fewer than|under|below|lower than|smaller than|lt|beneath)$/, '<'],
  [/^(at most|no more than|maximum of|lte|up to)$/, '<='],
  [/^(equal to|equals|exactly|eq)$/, '='],
];
const COMP_WORDS =
  'more than|greater than|over|above|exceeding|exceeds|exceed|higher than|bigger than|larger than|gt|beyond|at least|no less than|minimum of|gte|less than|fewer than|under|below|lower than|smaller than|lt|beneath|at most|no more than|maximum of|lte|up to|equal to|equals|exactly|eq';

const GROUP_MARKERS = /\b(by|per|for each|for every|in each|each|across|grouped by|group by|broken down by|split by|breakdown by|segmented by)\b/g;
const NEGATIONS = /\b(not|excluding|exclude|except|without|other than|non|isnt|arent|outside|apart from)\b/g;
const DESC_SUPER = /\b(most|highest|largest|biggest|greatest|best|top|maximum|max|leading|strongest|peak)\b/;
const ASC_SUPER = /\b(least|lowest|fewest|smallest|worst|bottom|minimum|min|weakest|slowest)\b/;
const FILLERS = new Set(['the', 'a', 'an', 'each', 'every', 'their', 'its', 'our', 'of', 'in', 'by', 'and', 'with', 'for', 'which', 'what', 'all', 'has', 'have', 'had', 'did', 'does', 'is', 'are', 'was', 'were', 'number', 'total', 'amount', 'many', 'much', 'how', 'that', 'we', 'see', 'get', 'got', 'generated', 'made', 'unique', 'distinct', 'different', 'individual', 'separate']);

// ---------------------------------------------------------------------------------------------

export function translate(question: string, ctx: EngineContext): Translation {
  return new Parser(question, ctx).run();
}

class Parser {
  private readonly tokens: string[];
  private readonly text: string;
  private readonly offsets: number[] = [];
  private readonly claimed: boolean[];
  private readonly today: Date;
  private readonly graph: JoinGraph;
  private readonly quoted: string[] = [];
  private readonly interp: InterpretationItem[] = [];
  private readonly notes: string[] = [];

  private comparisons: Comparison[] = [];
  private ranges: TimeRange[] = [];
  private grain?: { grain: Grain; start: number; explicit: boolean };
  private topN?: { n?: number; dir: 'asc' | 'desc'; start: number; end: number; superlative: boolean };
  private adjective?: { target: string; dir: 'asc' | 'desc'; end: number; words: string };
  private mentions: Mention[] = [];
  private aggs: { agg: Agg; count?: boolean; start: number; end: number }[] = [];
  private groupMarkers: { start: number; end: number; word: string }[] = [];
  private negations: number[] = [];
  private whichAt: number[] = [];
  private explicitText: { col?: Mention; op: 'ILIKE' | '='; value: string; start: number; end: number }[] = [];

  constructor(
    private readonly question: string,
    private readonly ctx: EngineContext,
  ) {
    // Quoted strings keep their exact text and become placeholder tokens.
    const withPlaceholders = question.replace(/"([^"]{1,100})"|“([^”]{1,100})”/g, (_m, a?: string, b?: string) => {
      this.quoted.push((a ?? b)!.trim());
      return ` qstr${this.quoted.length - 1} `;
    });
    this.tokens = normalize(withPlaceholders).slice(0, 80);
    // Speech recognisers often hear "by" as "buy"/"bye" ("revenue buy month").
    this.tokens = this.tokens.map((t, i) => {
      if (t !== 'buy' && t !== 'bye') return t;
      const next = this.tokens[i + 1] === 'the' ? this.tokens[i + 2] : this.tokens[i + 1];
      if (!next) return t;
      if (/^(day|week|month|quarter|year)s?$/.test(next)) return 'by';
      const hit = ctx.lexicon.lookup([singular(next)]) ?? ctx.lexicon.fuzzy(singular(next));
      return hit && (hit.targets[0]!.kind === 'table' || hit.targets[0]!.kind === 'column') ? 'by' : t;
    });
    let pos = 0;
    for (const t of this.tokens) {
      this.offsets.push(pos);
      pos += t.length + 1;
    }
    this.text = this.tokens.join(' ');
    this.claimed = this.tokens.map(() => false);
    this.today = ctx.today ?? new Date();
    this.graph = new JoinGraph(ctx.catalog);
  }

  // ---- token helpers ---------------------------------------------------------------------

  private tokenRange(startChar: number, endChar: number): [number, number] {
    let a = this.offsets.findIndex((o, i) => o + this.tokens[i]!.length > startChar);
    let b = this.offsets.findIndex((o) => o >= endChar);
    if (a < 0) a = this.tokens.length;
    if (b < 0) b = this.tokens.length;
    return [a, b];
  }

  private claimChars = (startChar: number, endChar: number): boolean => {
    const [a, b] = this.tokenRange(startChar, endChar);
    for (let i = a; i < b; i++) if (this.claimed[i]) return false;
    for (let i = a; i < b; i++) this.claimed[i] = true;
    return true;
  };

  private scan(re: RegExp, fn: (m: RegExpExecArray, a: number, b: number) => boolean | void) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.text))) {
      const [a, b] = this.tokenRange(m.index, m.index + m[0].length);
      if (this.claimed.slice(a, b).some(Boolean)) continue;
      if (fn(m, a, b) !== false) for (let i = a; i < b; i++) this.claimed[i] = true;
    }
  }

  /** Next non-filler token index at or after `i`. */
  private skipFillers(i: number, extra: Set<string> = new Set()): number {
    while (i < this.tokens.length && (FILLERS.has(this.tokens[i]!) || extra.has(this.tokens[i]!))) i++;
    return i;
  }

  private mentionAt(i: number): Mention | undefined {
    return this.mentions.find((m) => m.start === i);
  }

  // ---- phases ------------------------------------------------------------------------------

  run(): Translation {
    if (!this.tokens.length) throw new NlParseError('Ask a question about your data', { unmatched: [], suggestions: this.suggestions() });
    this.extractComparisons();
    this.extractTime();
    this.extractRankings();
    this.extractExplicitText();
    this.matchLexicon();
    this.extractKeywords();
    return this.assemble();
  }

  private extractComparisons() {
    const num = '(\\d+(?:\\.\\d+)?)';
    this.scan(new RegExp(`\\bbetween ${num} and ${num}\\b`, 'g'), (m) => {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (isYear(a) && isYear(b)) return false;
      this.comparisons.push({ op: 'BETWEEN', values: [Math.min(a, b), Math.max(a, b)], ...this.charSpan(m) });
    });
    this.scan(new RegExp(`\\b(${COMP_WORDS}) (?:a |an |the )?(?:value of |total of |amount of |price of |of )?${num}(?: or more| or less| percent)?\\b`, 'g'), (m) => {
      let op = COMPARATORS.find(([re]) => re.test(m[1]!))![1];
      if (/or more$/.test(m[0])) op = '>=';
      if (/or less$/.test(m[0])) op = '<=';
      let value = Number(m[2]);
      if (/percent$/.test(m[0])) value /= 100;
      this.comparisons.push({ op, values: [value], ...this.charSpan(m) });
    });
    this.scan(new RegExp(`\\b${num} (or more|or less|plus)\\b`, 'g'), (m) => {
      this.comparisons.push({ op: m[2] === 'or less' ? '<=' : '>=', values: [Number(m[1])], ...this.charSpan(m) });
    });
  }

  private charSpan(m: RegExpExecArray) {
    const [start, end] = this.tokenRange(m.index, m.index + m[0].length);
    return { start, end };
  }

  private extractTime() {
    const t = extractTime(this.text, this.today, this.claimChars);
    this.ranges = t.ranges.map((r) => r.range);
    if (t.grain) this.grain = { grain: t.grain.grain, start: this.tokenRange(t.grain.span.start, t.grain.span.end)[0], explicit: t.grain.explicit };
  }

  /** Length of the longest multi-word lexicon phrase starting at token i (0 if none). */
  private phraseAt(i: number): number {
    for (let n = Math.min(this.ctx.lexicon.maxTokens, this.tokens.length - i); n >= 2; n--) {
      if (this.ctx.lexicon.lookup(this.tokens.slice(i, i + n).map(singular))) return n;
    }
    return 0;
  }

  private extractRankings() {
    // "top selling", "best selling": a measure phrase that also implies a descending ranking.
    for (let i = 0; i < this.tokens.length; i++) {
      if (!/^(top|best|most|highest|least|worst|bottom)$/.test(this.tokens[i]!) || this.claimed[i]) continue;
      const n = this.phraseAt(i);
      if (!n) continue;
      const prev = this.tokens[i - 1];
      const count = prev && /^\d+$/.test(prev) ? Number(prev) : undefined;
      this.topN = { n: count, dir: /least|worst|bottom/.test(this.tokens[i]!) ? 'asc' : 'desc', start: i, end: i + n, superlative: count === undefined };
      if (count !== undefined && prev) this.claimed[i - 1] = true;
      break;
    }
    // Ordering adjectives from the semantic model ("most expensive", "latest", "largest").
    const words = this.ctx.model.adjectives.flatMap((a) => a.words.map((w) => ({ w, a }))).sort((x, y) => y.w.length - x.w.length);
    for (const { w, a } of words) {
      this.scan(new RegExp(`\\b(?:(?:top|first|last) )?(?:the )?(?:(\\d+) )?(?:(?:most|least) )?${w}\\b`, 'g'), (m, s, e) => {
        if (this.adjective) return false;
        let dir = a.dir;
        if (/\bleast\b/.test(m[0]) && !/least (expensive|valuable)/.test(w)) dir = dir === 'asc' ? 'desc' : 'asc';
        this.adjective = { target: a.target, dir, end: e, words: m[0] };
        if (m[1]) this.topN = { n: Math.min(Number(m[1]), 1000), dir, start: s, end: e, superlative: false };
      });
    }
    this.scan(/\b(top|best|bottom|worst|highest|lowest|biggest|largest|smallest|first|last|leading) (\d+)\b/g, (m, s, e) => {
      const word = m[1]!;
      const dir = /bottom|worst|lowest|smallest/.test(word) ? 'asc' : 'desc';
      if (word === 'first' || word === 'last') {
        this.adjective ??= { target: '@date', dir: word === 'first' ? 'asc' : 'desc', end: e, words: m[0] };
      }
      if (this.topN) return false;
      this.topN = { n: Math.min(Number(m[2]), 1000), dir, start: s, end: e, superlative: false };
    });
    this.scan(/\b(?:the )?(top|bottom)\b(?! of)/g, (m, s, e) => {
      if (this.topN) return false;
      this.topN = { n: 10, dir: m[1] === 'bottom' ? 'asc' : 'desc', start: s, end: e, superlative: false };
    });
    this.scan(/\b(?:the )?(most|highest|largest|biggest|greatest|best|least|lowest|fewest|smallest|worst|leading|strongest|weakest|peak)\b/g, (m, s, e) => {
      if (this.topN) return false;
      const dir = ASC_SUPER.test(m[1]!) ? 'asc' : DESC_SUPER.test(m[1]!) ? 'desc' : 'desc';
      this.topN = { dir, start: s, end: e, superlative: true };
    });
  }

  private extractExplicitText() {
    // "named "Smith"", "containing qstr0", "city is springfield"
    this.scan(/\b(named|called|containing|contains|like|matching|eq|is|equals) (qstr\d+)\b/g, (m, s, e) => {
      const value = this.quoted[Number(m[2]!.slice(4))]!;
      this.explicitText.push({ op: /contain|like|match|named|called/.test(m[1]!) ? 'ILIKE' : '=', value, start: s, end: e });
    });
  }

  private matchLexicon() {
    const lex = this.ctx.lexicon;
    for (let i = 0; i < this.tokens.length; ) {
      if (this.claimed[i]) {
        i++;
        continue;
      }
      let matched = false;
      for (let n = Math.min(lex.maxTokens, this.tokens.length - i); n >= 1; n--) {
        const slice = this.tokens.slice(i, i + n);
        if (this.claimed.slice(i, i + n).some(Boolean)) continue;
        if (n === 1 && STOPWORDS.has(slice[0]!) && !lex.lookup([singular(slice[0]!)])) break;
        const entry = lex.lookup(slice.map(singular));
        if (!entry) continue;
        // single stopword-like hits ("us", "made") only count when they are not plain function words
        if (n === 1 && STOPWORDS.has(slice[0]!) && entry.targets[0]!.kind === 'value') continue;
        this.mentions.push({ start: i, end: i + n, target: entry.targets[0]!, alts: entry.targets, text: slice.join(' ') });
        for (let k = i; k < i + n; k++) this.claimed[k] = true;
        i += n;
        matched = true;
        break;
      }
      if (matched) continue;
      const tok = this.tokens[i]!;
      if (!STOPWORDS.has(tok)) {
        const fuzzy = lex.fuzzy(singular(tok));
        if (fuzzy) {
          this.mentions.push({ start: i, end: i + 1, target: fuzzy.targets[0]!, alts: fuzzy.targets, text: tok });
          this.claimed[i] = true;
          this.notes.push(`Interpreted "${tok}" as "${fuzzy.phrase}"`);
        }
      }
      i++;
    }
    // Disambiguate multi-target columns ("name") using the other tables in the question.
    const mentionedTables = new Set(this.mentions.flatMap((m) => ('table' in m.target ? [m.target.table] : [])));
    for (const m of this.mentions) {
      if (m.alts.length > 1) {
        const pick = m.alts.find((t) => 'table' in t && mentionedTables.has(t.table));
        if (pick) m.target = pick;
      }
    }
  }

  private extractKeywords() {
    for (const { re, agg, count } of AGG_WORDS) {
      this.scan(re, (_m, s, e) => {
        this.aggs.push({ agg, count, start: s, end: e });
      });
    }
    this.scan(GROUP_MARKERS, (m, s, e) => {
      this.groupMarkers.push({ start: s, end: e, word: m[1]! });
    });
    this.scan(/\b(\w+) wise\b/g, (_m, s, e) => {
      this.groupMarkers.push({ start: s, end: s, word: 'wise' });
      this.claimed[e - 1] = true;
      return false;
    });
    NEGATIONS.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = NEGATIONS.exec(this.text))) {
      const [a] = this.tokenRange(m.index, m.index + m[0].length);
      this.negations.push(a);
    }
    this.tokens.forEach((t, i) => {
      if (t === 'which' || t === 'what') this.whichAt.push(i);
    });
  }

  // ---- assembly ----------------------------------------------------------------------------

  private table(name: string): TableInfo {
    return this.ctx.catalog.tables.find((t) => t.name === name)!;
  }

  private column(ref: ColRef): ColumnInfo | undefined {
    return this.table(ref.table)?.columns.find((c) => c.name === ref.column);
  }

  private sem(table: string) {
    return this.ctx.model.tables[table] ?? {};
  }

  private pk(table: string): string {
    const t = this.table(table);
    return t.primaryKey[0] ?? t.columns[0]!.name;
  }

  private labelColumn(table: string): string {
    const s = this.sem(table);
    if (s.label && this.column({ table, column: s.label })) return s.label;
    const t = this.table(table);
    return t.columns.find((c) => c.name === 'name')?.name ?? t.columns.find((c) => c.kind === 'text')?.name ?? this.pk(table);
  }

  private singularName(table: string): string {
    return this.sem(table).singular ?? singular(table.replace(/_/g, ' '));
  }

  private dateColumnFor(table: string): ColRef | undefined {
    const d = this.sem(table).dateColumn;
    if (d && this.column({ table, column: d })) return { table, column: d };
    const c = this.table(table)?.columns.find((x) => x.kind === 'date');
    return c ? { table, column: c.name } : undefined;
  }

  private measureDef(key: string): MeasureDef | undefined {
    return this.ctx.model.measures.find((m) => m.key === key);
  }

  private countMeasure(table: string): MeasurePlan {
    const plural = table.replace(/_/g, ' ');
    return { alias: table === 'order_items' ? 'line_items' : table, label: `Number of ${plural}`, agg: 'count', countTable: table };
  }

  private defMeasure(def: MeasureDef, agg?: Agg): MeasurePlan {
    const a = agg ?? def.agg;
    const alias = a === def.agg ? def.alias : `${a}_${def.alias}`;
    const label = a === def.agg ? titleCase(def.alias.replace(/_/g, ' ')) : `${titleCase(a)} ${def.alias.replace(/_/g, ' ')}`;
    return { alias, label, agg: a, def, currency: def.format === 'currency' };
  }

  private columnMeasure(ref: ColRef, agg: Agg): MeasurePlan {
    const word = { sum: 'total', avg: 'avg', min: 'min', max: 'max', count: 'count' }[agg];
    return {
      alias: `${word}_${ref.column}`,
      label: `${titleCase(word)} ${ref.column.replace(/_/g, ' ')}`,
      agg,
      column: ref,
      currency: /price|amount|cost|revenue|value/.test(ref.column),
    };
  }

  /** Mentions starting right after token `i` (skipping filler words). */
  private nextMention(i: number, extra?: Set<string>): Mention | undefined {
    return this.mentionAt(this.skipFillers(i, extra));
  }

  private assemble(): Translation {
    const model = this.ctx.model;
    const measures: MeasurePlan[] = [];
    const dims: DimPlan[] = [];
    const filters: FilterPlan[] = [];
    const having: HavingPlan[] = [];
    const contextTables = new Set<string>();
    let rank: MeasurePlan | undefined;
    let entity: string | undefined;
    let countWithoutTarget = false;
    let nestedAvgOver: string | undefined;
    let countDistinctColumn: ColRef | undefined;

    const isNumericCol = (t: LexTarget) => t.kind === 'column' && this.column(t)?.kind === 'number';

    // 1. Group-by markers → dimensions (or ranking measure for "by revenue").
    for (const g of this.groupMarkers) {
      let m = g.word === 'wise' ? this.mentionAt(g.start) : this.nextMention(g.end);
      while (m && !m.role) {
        if (m.target.kind === 'measure') {
          m.role = 'rank';
          rank ??= this.defMeasure(this.measureDef(m.target.key)!);
        } else if (m.target.kind === 'table' || (m.target.kind === 'column' && !this.column(m.target)?.isPrimaryKey)) {
          m.role = 'dim';
          if (g.word === 'per' && m.target.kind === 'table') nestedAvgOver = m.target.table;
        } else break;
        // chain: "by region and channel"
        const after = this.skipFillers(m.end, new Set([',']));
        m = this.tokens[m.end] === 'and' || this.tokens[m.end] === 'or' ? this.mentionAt(after) : undefined;
      }
    }

    // 2. "which/what X" subjects and ranking subjects ("top 5 products").
    const subjectAt = (i: number) => {
      const m = this.nextMention(i, new Set(['are', 'were', 'is', 'the']));
      return m && (m.target.kind === 'table' || (m.target.kind === 'column' && this.column(m.target)?.kind === 'text')) ? m : undefined;
    };
    let subject: Mention | undefined;
    if (this.topN && !this.topN.superlative) subject = subjectAt(this.topN.end);
    if (!subject) for (const w of this.whichAt) subject ??= subjectAt(w + 1);
    if (!subject && this.topN?.superlative && this.adjective === undefined) {
      // "customers with the most orders" → the first table named before the superlative
      subject = this.mentions.find((m) => m.end <= this.topN!.start && m.target.kind === 'table');
      // "best selling products", "best performing region" → the table right after
      if (!subject) {
        let i = this.topN.end;
        while (i < this.tokens.length && (STOPWORDS.has(this.tokens[i]!) || FILLERS.has(this.tokens[i]!) || /^(selling|performing|rated|grossing|earning)$/.test(this.tokens[i]!)) && !this.mentionAt(i)) i++;
        const m = this.mentionAt(i);
        if (m && m.target.kind === 'table') subject = m;
      }
    }
    if (subject && !subject.role) subject.role = 'subject';

    // 3. Comparisons bind to the column/measure they qualify, or count a following table.
    for (const c of this.comparisons) {
      const after = this.nextMention(c.end);
      if (after && after.target.kind === 'table' && !after.role) {
        after.role = 'compare';
        having.push({ measure: this.countMeasure(after.target.table), op: c.op, values: c.values });
        continue;
      }
      let bound: Mention | undefined;
      for (let i = this.mentions.length - 1; i >= 0; i--) {
        const m = this.mentions[i]!;
        if (m.end > c.start || c.start - m.end > 6) continue;
        if (m.target.kind === 'measure' || isNumericCol(m.target) || m.target.kind === 'table') {
          bound = m;
          break;
        }
      }
      if (bound?.target.kind === 'measure') {
        bound.role = 'compare';
        having.push({ measure: this.defMeasure(this.measureDef(bound.target.key)!), op: c.op, values: c.values });
        continue;
      }
      let ref: ColRef | undefined;
      if (bound && bound.target.kind === 'column') {
        bound.role = 'compare';
        ref = { table: bound.target.table, column: bound.target.column };
      } else {
        const t = bound?.target.kind === 'table' ? bound.target.table : (subject?.target as { table?: string } | undefined)?.table ?? model.defaultEntity;
        const num = this.sem(t).defaultNumeric;
        if (num) ref = { table: t, column: num };
      }
      if (!ref) continue;
      filters.push({ ref, op: c.op === '=' ? '=' : c.op, values: c.values, label: `${ref.table}.${ref.column} ${c.op === 'BETWEEN' ? `between ${c.values[0]} and ${c.values[1]}` : `${c.op} ${c.values[0]}`}` });
    }

    // 4. Aggregate keywords take the mention that follows them.
    for (const a of this.aggs.sort((x, y) => x.start - y.start)) {
      const m = this.nextMention(a.end, new Set(['different', 'unique', 'distinct']));
      if (!m || (m.role && m.role !== 'subject' && m.role !== 'dim')) {
        if (a.count) countWithoutTarget = true;
        continue;
      }
      if (m.role === 'dim' && !(a.agg === 'count' && m.target.kind === 'table')) continue;
      const t = m.target;
      if (t.kind === 'measure') {
        const def = this.measureDef(t.key)!;
        if (a.agg === 'count') {
          // "number of sales" → count of the default entity
          measures.push(this.countMeasure(model.defaultEntity));
        } else measures.push(this.defMeasure(def, a.agg === 'sum' ? def.agg : a.agg));
        m.role = 'measure';
      } else if (t.kind === 'table') {
        if (m.role === 'dim') m.role = 'measure';
        else m.role = 'measure';
        measures.push(this.countMeasure(t.table));
      } else if (t.kind === 'column') {
        const info = this.column(t);
        if (a.agg === 'count' && info?.kind !== 'number') {
          countDistinctColumn = { table: t.table, column: t.column };
          measures.push({ alias: `${t.column}_count`, label: `Distinct ${t.column}`, agg: 'count', column: countDistinctColumn });
        } else measures.push(this.columnMeasure(t, a.agg === 'count' ? 'count' : a.agg));
        m.role = 'measure';
      } else if (a.count) countWithoutTarget = true;
    }

    // 5. Superlatives: "the most orders" (count), "highest revenue" (rank), "highest price" (max / order).
    let superColumn: ColRef | undefined;
    if (this.topN) {
      const m = this.nextMention(this.topN.end);
      if (m && !m.role) {
        if (m.target.kind === 'measure') {
          m.role = 'rank';
          rank ??= this.defMeasure(this.measureDef(m.target.key)!);
        } else if (m.target.kind === 'table' && this.topN.superlative && subject && subject !== m) {
          m.role = 'rank';
          rank ??= this.countMeasure(m.target.table);
        } else if (isNumericCol(m.target) && m.target.kind === 'column') {
          m.role = 'rank';
          superColumn = { table: m.target.table, column: m.target.column };
        }
      }
    }

    // 6. Remaining measure mentions use their default aggregate.
    for (const m of this.mentions) {
      if (m.role || m.target.kind !== 'measure') continue;
      m.role = 'measure';
      measures.push(this.defMeasure(this.measureDef(m.target.key)!));
    }
    if (rank && !measures.some((x) => x.alias === rank!.alias)) measures.unshift(rank);
    if (rank) rank = measures.find((x) => x.alias === rank!.alias);

    // "status returned", "channel is online": the column name only introduces the value.
    for (const m of this.mentions) {
      if (m.target.kind !== 'value') continue;
      const v = m.target;
      const prev = [...this.mentions].reverse().find((x) => x.end <= m.start && m.start - x.end <= 2);
      if (prev && prev.target.kind === 'column' && prev.target.table === v.table && prev.target.column === v.column && !prev.role) prev.role = 'filter';
    }
    // 7. Values → equality filters, grouped per column; negation flips them.
    const valueGroups = new Map<string, { ref: ColRef; values: string[]; negated: boolean }>();
    for (const m of this.mentions) {
      if (m.target.kind !== 'value' || m.role) continue;
      m.role = 'filter';
      const negated = this.negations.some((n) => n < m.start && m.start - n <= 3);
      const key = `${m.target.table}.${m.target.column}:${negated}`;
      const g = valueGroups.get(key) ?? { ref: { table: m.target.table, column: m.target.column }, values: [], negated };
      if (!g.values.includes(m.target.value)) g.values.push(m.target.value);
      valueGroups.set(key, g);
    }
    for (const g of valueGroups.values()) {
      const op = g.values.length > 1 ? (g.negated ? 'NOT IN' : 'IN') : g.negated ? '<>' : '=';
      filters.push({ ref: g.ref, op, values: g.values, label: `${g.ref.column} ${g.negated ? 'is not' : 'is'} ${g.values.join(' or ')}` });
    }
    // Explicit quoted text bound to the nearest text column before it (or the subject's label).
    for (const x of this.explicitText) {
      let ref: ColRef | undefined;
      for (const m of this.mentions) {
        if (m.end <= x.start && x.start - m.end <= 2 && m.target.kind === 'column' && this.column(m.target)?.kind === 'text') ref = m.target;
      }
      if (!ref) {
        const t = [...this.mentions].reverse().find((m) => m.end <= x.start && m.target.kind === 'table');
        const table = t && 'table' in t.target ? t.target.table : undefined;
        if (table) ref = { table, column: this.labelColumn(table) };
      }
      if (!ref) continue;
      for (const m of this.mentions) if (m.target.kind === 'column' && m.target.table === ref.table && m.target.column === ref.column && !m.role) m.role = 'filter';
      filters.push({
        ref,
        op: 'ILIKE',
        values: [x.op === 'ILIKE' ? `%${escapeLike(x.value)}%` : escapeLike(x.value)],
        label: `${ref.column} ${x.op === 'ILIKE' ? 'contains' : 'is'} "${x.value}"`,
      });
    }

    // "what percentage of orders were cancelled" → share of rows matching the value filters
    const shareAt = this.tokens.findIndex((t, i) => !this.claimed[i] && /^(percentage|percent|share|proportion|ratio|rate|pct|fraction)$/.test(t));
    if (shareAt >= 0 && !measures.length) {
      const valueFilters = filters.filter((f) => (f.op === '=' || f.op === 'IN') && this.mentions.some((m) => m.role === 'filter' && m.target.kind === 'value' && m.target.table === f.ref.table && m.target.column === f.ref.column));
      if (valueFilters.length) {
        const ent = this.mentions.find((m) => m.target.kind === 'table' && !m.role);
        const counted = ent && 'table' in ent.target ? ent.target.table : valueFilters[0]!.ref.table;
        if (ent) ent.role = 'measure';
        for (const f of valueFilters) filters.splice(filters.indexOf(f), 1);
        const what = valueFilters.map((f) => f.values.join('_or_')).join('_').toLowerCase().replace(/[^a-z0-9_]+/g, '_');
        measures.push({ alias: `pct_${what}`.slice(0, 50), label: `% of ${counted.replace(/_/g, ' ')} that are ${valueFilters.map((f) => f.values.join(' or ')).join(' and ')}`, agg: 'count', countTable: counted, share: valueFilters });
        this.claimed[shareAt] = true;
      }
    }

    // 8. Dimensions from marked mentions, subjects and time grain.
    const pushDim = (m: Mention) => {
      if (m.target.kind === 'table') {
        if (!dims.some((d) => d.kind === 'label' && d.table === (m.target as { table: string }).table)) {
          dims.push({ kind: 'label', table: m.target.table, alias: this.singularName(m.target.table).replace(/ /g, '_') });
        }
      } else if (m.target.kind === 'column') {
        const ref = { table: m.target.table, column: m.target.column };
        if (this.column(ref)?.kind === 'date') {
          dims.push({ kind: 'time', ref, grain: this.grain?.grain ?? 'month', alias: this.grain?.grain ?? 'month' });
        } else if (!dims.some((d) => d.kind === 'column' && d.ref.table === ref.table && d.ref.column === ref.column)) {
          dims.push({ kind: 'column', ref, alias: ref.column });
        }
      }
    };
    for (const m of this.mentions.filter((x) => x.role === 'dim')) pushDim(m);

    // Entity: first table mention with no other role.
    const entityMention = this.mentions.find((m) => m.target.kind === 'table' && (!m.role || m.role === 'subject'));
    entity = entityMention && 'table' in entityMention.target ? entityMention.target.table : undefined;
    const listColumns: ColRef[] = [];
    for (const m of this.mentions) {
      if (m.role || m.target.kind !== 'column') continue;
      const info = this.column(m.target);
      // A date column named with a time range is the column to filter on, not a column to show.
      if (info?.kind === 'date' && (this.ranges.length || this.grain)) {
        m.role = 'context';
        continue;
      }
      listColumns.push({ table: m.target.table, column: m.target.column });
    }
    const explicitDate = this.mentions.find((m) => m.target.kind === 'column' && this.column(m.target)?.kind === 'date' && m.role === 'context');

    // "what countries do we have customers in" → distinct values of the subject column
    const distinctSubject =
      subject?.role === 'subject' && subject.target.kind === 'column' && !measures.length && !having.length && !rank && !dims.length && !this.grain && !this.topN && !countWithoutTarget
        ? { table: subject.target.table, column: subject.target.column }
        : undefined;
    if (distinctSubject) {
      subject!.role = 'entity';
      listColumns.splice(0, listColumns.length, distinctSubject);
      for (const m of this.mentions) if (m.target.kind === 'table' && (!m.role || m.role === 'subject')) m.role = 'context';
      entity = undefined;
    }
    // "mobile vs online" → compare the values side by side as a dimension
    const vsAt = this.tokens.findIndex((t) => t === 'vs' || t === 'versus' || t === 'compared');
    if (vsAt >= 0) {
      const before = [...this.mentions].reverse().find((m) => m.end <= vsAt && m.target.kind === 'value');
      const after = this.mentions.find((m) => m.start > vsAt && m.target.kind === 'value');
      if (before && after && 'column' in before.target && 'column' in after.target && before.target.column === after.target.column && before.target.table === after.target.table) {
        const ref = { table: before.target.table, column: before.target.column };
        if (!dims.some((d) => d.kind === 'column' && d.ref.column === ref.column && d.ref.table === ref.table)) dims.push({ kind: 'column', ref, alias: ref.column });
      }
    }

    const aggregate =
      (!!superColumn && !entity && !distinctSubject) ||
      measures.length > 0 || having.length > 0 || !!rank || dims.length > 0 || !!this.grain || countWithoutTarget ||
      (!!this.topN && !this.adjective && !superColumn && !!subject && !listColumns.length);

    let kind: 'aggregate' | 'list' | 'distinct' = 'list';
    if (aggregate) kind = 'aggregate';
    else if (!entity && listColumns.length && !superColumn) kind = 'distinct';
    else if (!entity && !listColumns.length && filters.length && !superColumn) kind = 'aggregate';

    if (kind === 'aggregate') {
      // Subject of a ranking or "which" question becomes the dimension.
      if (subject && subject.role === 'subject' && (this.topN || measures.length || having.length || rank)) {
        // "how many customers …" — a counted subject is the measure, not a dimension
        const counted = subject.target.kind === 'table' && measures.some((x) => x.countTable && x.countTable === (subject!.target as { table: string }).table);
        if (!counted) {
          subject.role = 'dim';
          pushDim(subject);
        }
      }
      if (having.length && !dims.length && entity && !measures.some((x) => x.countTable === entity)) {
        // "customers who spent more than 5000" → group by customer
        dims.push({ kind: 'label', table: entity, alias: this.singularName(entity).replace(/ /g, '_') });
        if (entityMention) entityMention.role = 'dim';
      }
      // "average quantity per order item": the per-table is the grain of the average, not a group
      for (const ms of measures) {
        if (ms.column && ms.agg === 'avg') {
          const i = dims.findIndex((d) => d.kind === 'label' && d.table === ms.column!.table);
          if (i >= 0) dims.splice(i, 1);
        }
      }
      if (this.grain && !dims.some((d) => d.kind === 'time')) {
        dims.push({ kind: 'time', grain: this.grain.grain, alias: this.grain.grain });
      }
      if (!measures.length && having.length && having[0]!.measure.def) {
        // "customers who spent more than 5000" → show the measure being compared
        measures.push(having[0]!.measure);
        rank ??= having[0]!.measure;
      }
      if (superColumn && !measures.length && !rank) {
        // "which category has the highest price" → MAX(price); "what is the highest order value" → MAX
        const agg: Agg = this.topN!.dir === 'asc' ? 'min' : 'max';
        rank = this.columnMeasure(superColumn, dims.length ? 'avg' : agg);
        measures.push(rank);
      }
      if (!measures.length) {
        if (this.topN && !countWithoutTarget && !(entity && dims.every((d) => d.kind !== 'label' || d.table !== entity) && (this.topN.superlative || dims.length))) {
          const def = this.measureDef(model.defaultMeasure);
          if (def) measures.push(this.defMeasure(def));
        }
        if (!measures.length) {
          let counted = entity && !(dims.some((d) => d.kind === 'label' && d.table === entity)) ? entity : undefined;
          if (!counted && !entity && filters.length && !dims.length && !countWithoutTarget) {
            const def = this.measureDef(model.defaultMeasure);
            if (def) measures.push(this.defMeasure(def));
          }
          if (!measures.length) {
            counted ??= model.defaultEntity;
            measures.push(this.countMeasure(counted));
            if (entityMention && entity === counted) entityMention.role = 'measure';
          }
        }
      }
      if (this.topN?.superlative && !rank && measures.length) rank = measures[0];
      if (this.topN && !this.topN.superlative && !rank && measures.length) rank = measures[0];
    }

    // Context tables: other table mentions in count queries mean "that have …" (joins).
    for (const m of this.mentions) {
      if (m.target.kind === 'table' && !m.role) {
        m.role = 'context';
        contextTables.add(m.target.table);
      }
    }

    if (kind === 'list' && !entity && superColumn) entity = superColumn.table;
    if (kind === 'list' && !entity && listColumns.length) entity = listColumns[0]!.table;
    if (kind === 'list' && !entity) {
      if (this.adjective?.target.includes('.')) entity = this.adjective.target.split('.')[0];
    }
    if (kind === 'list' && !entity) throw this.notUnderstood();
    if (kind === 'distinct' && !listColumns.length) throw this.notUnderstood();

    // 9. Time filter column.
    const timeCol = (): ColRef | undefined => {
      if (explicitDate && explicitDate.target.kind === 'column') return { table: explicitDate.target.table, column: explicitDate.target.column };
      for (const t of contextTables) {
        const d = this.dateColumnFor(t);
        if (d) return d;
      }
      const grainTables: string[] = [];
      for (const ms of measures) {
        if (ms.def) grainTables.push(...ms.def.alternatives.map((a) => a.table));
        if (ms.countTable) grainTables.push(ms.countTable);
        if (ms.column) grainTables.push(ms.column.table);
      }
      if (kind !== 'aggregate' && entity) grainTables.unshift(entity);
      for (const t of grainTables) {
        const own = this.dateColumnFor(t);
        if (own) return own;
        // nearest ancestor with a date column (order_items → orders)
        for (const [anc] of this.graph.ancestorPaths(t)) {
          const d = this.dateColumnFor(anc);
          if (d && anc !== t) return d;
        }
      }
      const fallback = this.dateColumnFor(model.defaultEntity);
      return fallback;
    };
    let resolvedTime: ColRef | undefined;
    if (this.ranges.length || dims.some((d) => d.kind === 'time' && !d.ref)) {
      resolvedTime = timeCol();
      if (!resolvedTime) throw new NlParseError('This question mentions a time period, but no date column could be found', { unmatched: [], suggestions: this.suggestions() });
      for (const d of dims) if (d.kind === 'time' && !d.ref) d.ref = resolvedTime;
    }
    const timeFilters = this.ranges.map((r) => ({ range: r, ref: resolvedTime! }));

    // 10. Limit / ordering.
    let limit: number | undefined;
    if (this.topN?.n) limit = this.topN.n;
    else if (this.topN?.superlative) {
      const plural = subject && this.tokens[subject.start] !== singular(this.tokens[subject.start]!);
      limit = this.whichAt.length || !plural ? 1 : 10;
      if (kind === 'aggregate' && !dims.length) limit = undefined;
    }

    const sql = this.render({
      kind, measures, dims, filters, having, timeFilters, rank, limit, entity, listColumns, contextTables, superColumn, nestedAvgOver,
    });

    // Interpretation + confidence.
    const content = this.tokens.filter((t) => !STOPWORDS.has(t) && !FILLERS.has(t));
    const unmatched = this.tokens.filter((t, i) => !this.claimed[i] && !STOPWORDS.has(t) && !FILLERS.has(t) && !/^\d+$/.test(t));
    const confidence = content.length ? Math.max(0.2, Math.min(1, 1 - unmatched.length / content.length)) : 0.5;
    for (const n of this.notes) this.interp.push({ kind: 'note', text: n });
    return { sql: sql.sql, explanation: sql.explanation, interpretation: this.interp, confidence: Math.round(confidence * 100) / 100, unmatched };
  }

  private notUnderstood(): NlParseError {
    const unmatched = this.tokens.filter((t, i) => !this.claimed[i] && !STOPWORDS.has(t));
    return new NlParseError(
      "I couldn't map that question to the data. Try naming a measure (revenue, orders, customers) or a table.",
      { unmatched, suggestions: this.suggestions() },
    );
  }

  private suggestions(): string[] {
    return ['Total revenue by month in 2025', 'Top 5 products by revenue', 'How many customers are in India?', 'Orders by channel last 90 days'];
  }

  // ---- rendering ---------------------------------------------------------------------------

  private render(p: {
    kind: 'aggregate' | 'list' | 'distinct';
    measures: MeasurePlan[];
    dims: DimPlan[];
    filters: FilterPlan[];
    having: HavingPlan[];
    timeFilters: { range: TimeRange; ref: ColRef }[];
    rank?: MeasurePlan;
    limit?: number;
    entity?: string;
    listColumns: ColRef[];
    contextTables: Set<string>;
    superColumn?: ColRef;
    nestedAvgOver?: string;
  }): { sql: string; explanation: string[] } {
    const schema = this.ctx.catalog.schema;
    const aliases = new AliasMap();
    const explain: string[] = [];
    const interp = this.interp;

    // Tables each part needs.
    const filterTables = [...p.filters.map((f) => f.ref.table), ...p.timeFilters.map((t) => t.ref.table)];
    const dimTables = p.dims.map((d) => (d.kind === 'label' ? d.table : d.ref!.table));
    const exprTables = (m: MeasurePlan, alt?: { table: string; expr: string }): string[] => {
      if (m.share) return [m.countTable!, ...m.share.map((f) => f.ref.table)];
      if (m.countTable) return [m.countTable];
      if (m.column) return [m.column.table];
      const a = alt ?? m.def!.alternatives[0]!;
      return [a.table, ...[...a.expr.matchAll(/\{(\w+)\.\w+\}/g)].map((x) => x[1]!)];
    };

    let base: string;
    const altFor = new Map<MeasurePlan, { table: string; expr: string }>();
    const allMeasures = [...p.measures, ...p.having.map((h) => h.measure)];

    if (p.kind === 'aggregate') {
      const needed = new Set<string>([...filterTables, ...dimTables, ...p.contextTables]);
      for (const m of allMeasures) if (!m.def) exprTables(m).forEach((t) => needed.add(t));
      // Sum/avg measures must be evaluated at their own grain: try each alternative combination.
      const sumMeasures = allMeasures.filter((m) => m.def && (m.agg === 'sum' || m.agg === 'avg'));
      const otherDefMeasures = allMeasures.filter((m) => m.def && !(m.agg === 'sum' || m.agg === 'avg'));
      for (const m of otherDefMeasures) exprTables(m).forEach((t) => needed.add(t));
      const candidates = sumMeasures.length
        ? [...new Set(sumMeasures[0]!.def!.alternatives.map((a) => a.table))]
        : this.graph.grainsCovering(needed, [...allMeasures.flatMap((m) => (m.countTable ? [m.countTable] : [])), ...needed]);
      let chosen: string | undefined;
      for (const cand of candidates) {
        const anc = this.graph.ancestorPaths(cand);
        const ok = sumMeasures.every((m) => {
          const alt = m.def!.alternatives.find((a) => a.table === cand && exprTables(m, a).every((t) => anc.has(t)));
          if (alt) altFor.set(m, alt);
          return !!alt;
        });
        if (ok && [...needed].every((t) => anc.has(t))) {
          chosen = cand;
          break;
        }
      }
      if (!chosen) {
        chosen = candidates[0] ?? p.entity ?? this.ctx.model.defaultEntity;
        for (const m of sumMeasures) if (!altFor.has(m)) altFor.set(m, m.def!.alternatives[0]!);
        this.notes.push('Some tables can only be joined through one-to-many relationships; totals may count rows more than once');
      }
      base = chosen;
      for (const m of sumMeasures) for (const t of exprTables(m, altFor.get(m))) needed.add(t);
      return this.renderAggregate(p, base, needed, aliases, altFor, schema, explain, interp);
    }

    base = p.entity ?? p.listColumns[0]!.table;
    return this.renderList(p, base, aliases, schema, explain, interp);
  }

  private joinClause(base: string, needed: Set<string>, aliases: AliasMap, schema: string): { lines: string[]; edges: Edge[] } {
    const anc = this.graph.ancestorPaths(base);
    const edges: Edge[] = [];
    const seen = new Set<string>();
    for (const t of needed) {
      if (t === base) continue;
      const path = anc.get(t) ?? this.graph.anyPath(base, t);
      if (!path) throw new NlParseError(`No relationship connects ${base} and ${t}`, { unmatched: [], suggestions: this.suggestions() });
      for (const e of path) {
        const key = `${e.child}.${e.childColumn}->${e.parent}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push(e);
      }
    }
    const joined = new Set([base]);
    const lines: string[] = [];
    let pending = [...edges];
    while (pending.length) {
      const before = pending.length;
      pending = pending.filter((e) => {
        const [from, to] = joined.has(e.child) ? [e.child, e.parent] : joined.has(e.parent) ? [e.parent, e.child] : [];
        if (!from || !to) return true;
        if (!joined.has(to)) {
          lines.push(`JOIN ${schema}.${to} AS ${aliases.get(to)} ON ${aliases.get(e.parent)}.${e.parentColumn} = ${aliases.get(e.child)}.${e.childColumn}`);
          joined.add(to);
        }
        return false;
      });
      if (pending.length === before) break;
    }
    return { lines, edges };
  }

  private measureSql(m: MeasurePlan, aliases: AliasMap, alt?: { table: string; expr: string }): string {
    if (m.share) {
      const key = `${aliases.get(m.countTable!)}.${this.pk(m.countTable!)}`;
      const cond = m.share.map((f) => this.filterSql(f, aliases)).join(' AND ');
      return `ROUND(100.0 * COUNT(DISTINCT CASE WHEN ${cond} THEN ${key} END) / NULLIF(COUNT(DISTINCT ${key}), 0), 2)`;
    }
    if (m.countTable) return `COUNT(DISTINCT ${aliases.get(m.countTable)}.${this.pk(m.countTable)})`;
    if (m.column) {
      const col = `${aliases.get(m.column.table)}.${m.column.column}`;
      if (m.agg === 'count') return `COUNT(DISTINCT ${col})`;
      const inner = `${m.agg.toUpperCase()}(${col})`;
      return m.agg === 'avg' || m.agg === 'sum' ? `ROUND(${inner}, 2)` : inner;
    }
    const a = alt ?? m.def!.alternatives[0]!;
    const expr = a.expr.replace(/\{(\w+)\.(\w+)\}/g, (_x, t: string, c: string) => `${aliases.get(t)}.${c}`);
    return `ROUND(${m.agg.toUpperCase()}(${expr}), 2)`;
  }

  private measureLabel(m: MeasurePlan, alt?: { table: string; expr: string }): string {
    if (m.share) return m.label;
    if (m.countTable) return `${m.label} (count of distinct ${m.countTable}.${this.pk(m.countTable)})`;
    if (m.column) return `${m.label} (${m.agg.toUpperCase()} of ${m.column.table}.${m.column.column})`;
    const a = alt ?? m.def!.alternatives[0]!;
    return `${m.label} (${m.agg.toUpperCase()} of ${a.expr.replace(/[{}]/g, '')})`;
  }

  private filterSql(f: FilterPlan, aliases: AliasMap): string {
    const col = `${aliases.get(f.ref.table)}.${f.ref.column}`;
    const info = this.column(f.ref);
    const lit = (v: string | number) => (typeof v === 'number' && info?.kind === 'number' ? String(v) : quoteLiteral(String(v)));
    switch (f.op) {
      case 'IN':
      case 'NOT IN':
        return `${col} ${f.op} (${f.values.map(lit).join(', ')})`;
      case 'BETWEEN':
        return `${col} BETWEEN ${lit(f.values[0]!)} AND ${lit(f.values[1]!)}`;
      default:
        return `${col} ${f.op} ${lit(f.values[0]!)}`;
    }
  }

  private timeSql(t: { range: TimeRange; ref: ColRef }, aliases: AliasMap): string[] {
    const col = `${aliases.get(t.ref.table)}.${t.ref.column}`;
    const out: string[] = [];
    if (t.range.from) out.push(`${col} >= ${boundSql(t.range.from)}`);
    if (t.range.to) out.push(`${col} < ${boundSql(t.range.to)}`);
    return out;
  }

  private renderAggregate(
    p: Parameters<Parser['render']>[0],
    base: string,
    needed: Set<string>,
    aliases: AliasMap,
    altFor: Map<MeasurePlan, { table: string; expr: string }>,
    schema: string,
    explain: string[],
    interp: InterpretationItem[],
  ) {
    aliases.get(base);
    const join = this.joinClause(base, needed, aliases, schema);
    const selectDims: string[] = [];
    const groupBy: string[] = [];
    for (const d of p.dims) {
      if (d.kind === 'time') {
        const expr = `DATE_TRUNC('${d.grain}', ${aliases.get(d.ref!.table)}.${d.ref!.column})::date`;
        selectDims.push(`${expr} AS ${d.alias}`);
        groupBy.push(expr);
        interp.push({ kind: 'dimension', text: `By ${d.grain} of ${d.ref!.table}.${d.ref!.column}` });
      } else if (d.kind === 'label') {
        const label = this.labelColumn(d.table);
        const col = `${aliases.get(d.table)}.${label}`;
        selectDims.push(`${col} AS ${d.alias}`);
        if (this.sem(d.table).labelUnique === false) groupBy.push(`${aliases.get(d.table)}.${this.pk(d.table)}`);
        groupBy.push(col);
        interp.push({ kind: 'dimension', text: `By ${this.singularName(d.table)} (${d.table}.${label})` });
      } else {
        const col = `${aliases.get(d.ref.table)}.${d.ref.column}`;
        selectDims.push(d.alias === d.ref.column ? col : `${col} AS ${d.alias}`);
        groupBy.push(col);
        interp.push({ kind: 'dimension', text: `By ${d.ref.table}.${d.ref.column}` });
      }
    }
    const where = [...p.filters.map((f) => this.filterSql(f, aliases)), ...p.timeFilters.flatMap((t) => this.timeSql(t, aliases))];
    const measureSel = p.measures.map((m) => `${this.measureSql(m, aliases, altFor.get(m))} AS ${m.alias}`);
    for (const m of p.measures) interp.push({ kind: 'measure', text: this.measureLabel(m, altFor.get(m)) });
    for (const f of p.filters) interp.push({ kind: 'filter', text: f.label });
    for (const t of p.timeFilters) interp.push({ kind: 'time', text: `${t.ref.table}.${t.ref.column}: ${t.range.label}` });
    const havingSql = p.having.map((h) => {
      const expr = this.measureSql(h.measure, aliases, altFor.get(h.measure));
      interp.push({ kind: 'filter', text: `${h.measure.label} ${h.op === 'BETWEEN' ? `between ${h.values[0]} and ${h.values[1]}` : `${h.op} ${h.values[0]}`}` });
      return h.op === 'BETWEEN' ? `${expr} BETWEEN ${h.values[0]} AND ${h.values[1]}` : `${expr} ${h.op} ${h.values[0]}`;
    });

    // "how many customers spent more than 5000" → count the qualifying groups
    const countOfGroups = !p.dims.length && p.having.length && p.measures.length === 1 && p.measures[0]!.countTable;
    // "average number of orders per customer" → average of per-group values
    const nested = p.nestedAvgOver && /^avg/.test(p.measures[0]?.alias ?? '') === false && this.aggs.some((a) => a.agg === 'avg') && p.dims.length === 1 && p.dims[0]!.kind === 'label' && p.dims[0]!.table === p.nestedAvgOver && p.measures.length === 1;

    let sql: string;
    const fromLines = [`FROM ${schema}.${base} AS ${aliases.get(base)}`, ...join.lines];
    const whereSql = where.length ? [`WHERE ${where.join('\n  AND ')}`] : [];

    if (countOfGroups) {
      const counted = p.measures[0]!.countTable!;
      const inner = [
        `SELECT ${aliases.get(counted)}.${this.pk(counted)}`,
        ...fromLines,
        ...whereSql,
        `GROUP BY ${aliases.get(counted)}.${this.pk(counted)}`,
        `HAVING ${havingSql.join(' AND ')}`,
      ];
      sql = [`SELECT COUNT(*) AS ${p.measures[0]!.alias}`, 'FROM (', ...inner.map((l) => `  ${l}`), ') AS qualifying'].join('\n');
      explain.push(`Find each ${this.singularName(counted)} matching the condition, then count them.`);
    } else if (nested) {
      const m = p.measures[0]!;
      const d = p.dims[0] as Extract<DimPlan, { kind: 'label' }>;
      const inner = [
        `SELECT ${aliases.get(d.table)}.${this.pk(d.table)}, ${this.measureSql(m, aliases, altFor.get(m))} AS value`,
        ...fromLines,
        ...whereSql,
        `GROUP BY ${aliases.get(d.table)}.${this.pk(d.table)}`,
      ];
      const alias = `avg_${m.alias}_per_${d.alias}`;
      sql = [`SELECT ROUND(AVG(value), 2) AS ${alias}`, 'FROM (', ...inner.map((l) => `  ${l}`), `) AS per_${d.alias}`].join('\n');
      interp.splice(0, interp.length, ...interp.filter((x) => x.kind !== 'dimension'), { kind: 'measure', text: `Average per ${d.alias}` });
      explain.push(`Compute ${m.label.toLowerCase()} for every ${d.alias}, then average those values.`);
    } else {
      const orderBy: string[] = [];
      if (p.rank) {
        orderBy.push(`${p.rank.alias} ${p.limit !== undefined || this.topN ? (this.topN?.dir ?? 'desc').toUpperCase() : 'DESC'}`);
        interp.push({ kind: 'sort', text: `${p.rank.label} ${this.topN?.dir === 'asc' ? 'ascending' : 'descending'}` });
      } else if (p.dims.some((d) => d.kind === 'time')) {
        const t = p.dims.find((d) => d.kind === 'time')!;
        orderBy.push(`${t.alias}`);
      } else if (p.dims.length && p.measures.length) {
        orderBy.push(`${p.measures[0]!.alias} DESC`);
      }
      // stable order for ties
      if (orderBy.length && p.dims.length) {
        const firstDim = p.dims[0]!;
        if (!orderBy[0]!.startsWith(firstDim.alias)) orderBy.push(firstDim.alias);
      }
      sql = [
        `SELECT ${[...selectDims, ...measureSel].join(',\n  ')}`,
        ...fromLines,
        ...whereSql,
        ...(groupBy.length ? [`GROUP BY ${groupBy.join(', ')}`] : []),
        ...(havingSql.length ? [`HAVING ${havingSql.join('\n  AND ')}`] : []),
        ...(orderBy.length && p.dims.length ? [`ORDER BY ${orderBy.join(', ')}`] : []),
        ...(p.limit !== undefined && p.dims.length ? [`LIMIT ${p.limit}`] : []),
      ].join('\n');
      if (p.limit !== undefined && p.dims.length) interp.push({ kind: 'limit', text: `Keep the ${this.topN?.dir === 'asc' ? 'bottom' : 'top'} ${p.limit}` });
    }

    explain.unshift(
      `Start from ${schema}.${base}${p.measures.some((m) => m.def) ? ' (the grain at which the measure is defined, so nothing is double counted)' : ''}.`,
      ...join.edges.map((e) => `Join ${e.parent} on ${e.child}.${e.childColumn} = ${e.parent}.${e.parentColumn}.`),
    );
    if (p.filters.length || p.timeFilters.length) explain.push(`Keep only rows where ${[...p.filters.map((f) => f.label), ...p.timeFilters.map((t) => `${t.ref.column} is in ${t.range.label}`)].join(', ')}.`);
    if (p.dims.length && !countOfGroups && !nested) explain.push(`Group by ${p.dims.map((d) => d.alias).join(', ')} and compute ${p.measures.map((m) => m.alias).join(', ')}.`);
    else if (!countOfGroups && !nested) explain.push(`Compute ${p.measures.map((m) => m.alias).join(', ')} over all matching rows.`);
    return { sql, explanation: explain };
  }

  private renderList(p: Parameters<Parser['render']>[0], base: string, aliases: AliasMap, schema: string, explain: string[], interp: InterpretationItem[]) {
    aliases.get(base);
    const anc = this.graph.ancestorPaths(base);
    const filters = [...p.filters];
    const timeFilters = [...p.timeFilters];
    const direct = new Set<string>();
    const remote = new Map<string, { filters: FilterPlan[]; times: typeof timeFilters }>();
    const place = (table: string) => {
      if (anc.has(table)) direct.add(table);
      else if (!remote.has(table)) remote.set(table, { filters: [], times: [] });
    };
    filters.forEach((f) => place(f.ref.table));
    timeFilters.forEach((t) => place(t.ref.table));
    for (const t of p.contextTables) place(t);

    // Columns to show.
    let cols: ColRef[];
    if (p.kind === 'distinct') cols = p.listColumns;
    else {
      const explicit = p.listColumns.filter((c) => anc.has(c.table));
      const display = (this.sem(base).display ?? this.table(base).columns.map((c) => c.name)).filter((c) => this.column({ table: base, column: c }));
      cols = explicit.length ? [{ table: base, column: this.labelColumn(base) }, ...explicit] : display.map((c) => ({ table: base, column: c }));
    }
    // ordering
    let order: { ref: ColRef; dir: 'asc' | 'desc' } | undefined;
    if (p.superColumn) order = { ref: p.superColumn, dir: this.topN?.dir ?? 'desc' };
    else if (this.adjective) {
      const t = this.adjective.target;
      if (t === '@date') {
        const d = this.dateColumnFor(base);
        if (d) order = { ref: d, dir: this.adjective.dir };
      } else if (t === '@numeric') {
        const n = this.sem(base).defaultNumeric;
        if (n) order = { ref: { table: base, column: n }, dir: this.adjective.dir };
      } else {
        const [table, column] = t.split('.') as [string, string];
        if (anc.has(table)) order = { ref: { table, column }, dir: this.adjective.dir };
      }
    }
    if (order && !cols.some((c) => c.table === order!.ref.table && c.column === order!.ref.column)) cols.push(order.ref);
    for (const c of cols) if (c.table !== base) direct.add(c.table);
    if (p.kind === 'distinct') for (const c of cols) direct.add(c.table);
    const dedup = cols.filter((c, i) => cols.findIndex((x) => x.table === c.table && x.column === c.column) === i);
    const join = this.joinClause(base, direct, aliases, schema);

    const where: string[] = [];
    for (const f of filters) if (direct.has(f.ref.table) || f.ref.table === base) where.push(this.filterSql(f, aliases));
    for (const t of timeFilters) if (direct.has(t.ref.table) || t.ref.table === base) where.push(...this.timeSql(t, aliases));
    if (remote.size) {
      // Conditions on "child" tables become a semi-join: base.pk IN (SELECT … )
      const remoteTables = new Set(remote.keys());
      const sub = new AliasMap();
      const grains = this.graph.grainsCovering(new Set([base, ...remoteTables]));
      const grain = grains[0];
      if (!grain) throw this.notUnderstood();
      sub.get(grain);
      const subNeeded = new Set([base, ...remoteTables]);
      const subJoin = this.joinClause(grain, subNeeded, sub, schema);
      const subWhere = [
        ...filters.filter((f) => remoteTables.has(f.ref.table)).map((f) => this.filterSql(f, sub)),
        ...timeFilters.filter((t) => remoteTables.has(t.ref.table)).flatMap((t) => this.timeSql(t, sub)),
      ];
      const baseEdge = this.graph.ancestorPaths(grain).get(base)!;
      const fkCol = baseEdge.length === 1 && baseEdge[0]!.parent === base ? `${sub.get(grain)}.${baseEdge[0]!.childColumn}` : `${sub.get(base)}.${this.pk(base)}`;
      // When the base table is reached directly, it need not be joined inside the subquery.
      const subJoinLines = baseEdge.length === 1 ? subJoin.lines.filter((l) => !l.startsWith(`JOIN ${schema}.${base} `)) : subJoin.lines;
      where.push(
        [
          `${aliases.get(base)}.${this.pk(base)} IN (`,
          `    SELECT ${fkCol}`,
          `    FROM ${schema}.${grain} AS ${sub.get(grain)}`,
          ...subJoinLines.map((l) => `    ${l}`),
          ...(subWhere.length ? [`    WHERE ${subWhere.join('\n      AND ')}`] : []),
          '  )',
        ].join('\n'),
      );
      explain.push(`Keep ${base} that have matching ${[...remoteTables].join(', ')} (semi-join, so each ${this.singularName(base)} appears once).`);
    }
    const select = dedup.map((c) => `${aliases.get(c.table)}.${c.column}`);
    const limit = p.limit ?? this.ctx.listLimit ?? 100;
    let orderSql: string;
    if (order) orderSql = `${aliases.get(order.ref.table)}.${order.ref.column} ${order.dir.toUpperCase()}${p.kind === 'distinct' ? '' : `, ${aliases.get(base)}.${this.pk(base)}`}`;
    else orderSql = p.kind === 'distinct' ? select.map((_, i) => String(i + 1)).join(', ') : `${aliases.get(base)}.${this.pk(base)}`;
    const sql = [
      `SELECT ${p.kind === 'distinct' ? 'DISTINCT ' : ''}${select.join(',\n  ')}`,
      `FROM ${schema}.${base} AS ${aliases.get(base)}`,
      ...join.lines,
      ...(where.length ? [`WHERE ${where.join('\n  AND ')}`] : []),
      `ORDER BY ${orderSql}`,
      `LIMIT ${limit}`,
    ].join('\n');

    interp.push({ kind: 'entity', text: p.kind === 'distinct' ? `Distinct ${dedup.map((c) => `${c.table}.${c.column}`).join(', ')}` : `List ${base}` });
    for (const f of filters) interp.push({ kind: 'filter', text: f.label });
    for (const t of timeFilters) interp.push({ kind: 'time', text: `${t.ref.table}.${t.ref.column}: ${t.range.label}` });
    if (order) interp.push({ kind: 'sort', text: `${order.ref.table}.${order.ref.column} ${order.dir === 'asc' ? 'ascending' : 'descending'}` });
    interp.push({ kind: 'limit', text: `At most ${limit} rows` });
    explain.unshift(
      `Read rows from ${schema}.${base}.`,
      ...join.edges.map((e) => `Join ${e.parent} on ${e.child}.${e.childColumn} = ${e.parent}.${e.parentColumn}.`),
    );
    if (where.length && !remote.size) explain.push(`Keep only rows where ${[...filters.map((f) => f.label), ...timeFilters.map((t) => `${t.ref.column} is in ${t.range.label}`)].join(', ')}.`);
    explain.push(`Sort by ${order ? `${order.ref.column} ${order.dir === 'asc' ? 'ascending' : 'descending'}` : 'the primary key'} and return at most ${limit} rows.`);
    return { sql, explanation: explain };
  }
}

function isYear(n: number) {
  return Number.isInteger(n) && n >= 1990 && n <= 2100;
}

function titleCase(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
