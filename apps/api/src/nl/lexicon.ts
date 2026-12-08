/**
 * Lexicon: every phrase the parser can recognise, built from the introspected schema (table and
 * column names, sampled values), the semantic model and admin-defined synonyms.
 */
import type { Catalog } from '../services/catalog.js';
import type { SemanticModel } from './semantic-model.js';
import { canonical, levenshtein, singular } from './text.js';

export type LexTarget =
  | { kind: 'measure'; key: string }
  | { kind: 'table'; table: string }
  | { kind: 'column'; table: string; column: string }
  | { kind: 'value'; table: string; column: string; value: string };

export interface LexEntry {
  phrase: string;
  tokens: string[];
  targets: LexTarget[];
  /** Higher wins on equal span length. */
  priority: number;
}

export interface UserSynonym {
  term: string;
  kind: 'table' | 'column' | 'value' | 'measure';
  target: string;
}

const PRIORITY = { measure: 4, column: 3, table: 2, value: 1 } as const;

export class Lexicon {
  private readonly byPhrase = new Map<string, LexEntry>();
  /** Single-token phrases, for fuzzy matching of misheard words. */
  private readonly singles: LexEntry[] = [];
  private readonly prios = new Map<LexEntry, number[]>();
  maxTokens = 1;

  add(phrase: string, target: LexTarget, boost = 0) {
    const key = canonical(phrase);
    if (!key) return;
    let entry = this.byPhrase.get(key);
    if (!entry) {
      entry = { phrase: key, tokens: key.split(' '), targets: [], priority: 0 };
      this.byPhrase.set(key, entry);
      if (entry.tokens.length === 1) this.singles.push(entry);
      this.maxTokens = Math.max(this.maxTokens, entry.tokens.length);
    }
    const kindPrio = PRIORITY[target.kind] + (boost >= 10 ? 10 : 0);
    const prio = PRIORITY[target.kind] + boost;
    // Keep only the highest-priority kind for a phrase (a measure synonym beats a same-named table);
    // within a kind keep every candidate, best first, so context can disambiguate ("name").
    if (kindPrio > Math.floor(entry.priority)) {
      entry.targets = [target];
      entry.priority = prio;
      this.prios.set(entry, [prio]);
    } else if (kindPrio === Math.floor(entry.priority) && !entry.targets.some((t) => JSON.stringify(t) === JSON.stringify(target))) {
      const prios = this.prios.get(entry) ?? [];
      let at = prios.findIndex((p) => p < prio);
      if (at < 0) at = prios.length;
      entry.targets.splice(at, 0, target);
      prios.splice(at, 0, prio);
      this.prios.set(entry, prios);
      entry.priority = Math.max(entry.priority, prio);
    }
  }

  lookup(tokens: string[]): LexEntry | undefined {
    return this.byPhrase.get(tokens.join(' '));
  }

  /** Closest single-token entry within an edit distance budget (for speech-recognition slips). */
  fuzzy(token: string): LexEntry | undefined {
    if (token.length < 5 || /\d/.test(token)) return undefined;
    const budget = token.length >= 8 ? 2 : 1;
    let best: { e: LexEntry; d: number } | undefined;
    for (const e of this.singles) {
      if (e.phrase.length < 4) continue;
      const d = levenshtein(token, e.phrase, budget);
      if (d <= budget && (!best || d < best.d || (d === best.d && e.priority > best.e.priority))) best = { e, d };
    }
    return best?.e;
  }

  entries(): LexEntry[] {
    return [...this.byPhrase.values()];
  }
}

const humanize = (name: string) => name.replace(/_/g, ' ');

export function buildLexicon(catalog: Catalog, model: SemanticModel, userSynonyms: UserSynonym[] = []): Lexicon {
  const lex = new Lexicon();
  const tables = new Set(catalog.tables.map((t) => t.name));

  for (const t of catalog.tables) {
    lex.add(humanize(t.name), { kind: 'table', table: t.name });
    lex.add(singular(humanize(t.name)), { kind: 'table', table: t.name });
    for (const s of model.tables[t.name]?.synonyms ?? []) lex.add(s, { kind: 'table', table: t.name });
    for (const c of t.columns) {
      const target: LexTarget = { kind: 'column', table: t.name, column: c.name };
      // "region_id" is better known as the region itself; skip raw FK names except their humanized forms.
      const human = humanize(c.name);
      if (!c.references) lex.add(human, target);
      if (!c.references && !c.isPrimaryKey) lex.add(`${singular(humanize(t.name))} ${human}`, target);
      for (const v of c.sampleValues) lex.add(v, { kind: 'value', table: t.name, column: c.name, value: v });
    }
  }
  for (const [key, syns] of Object.entries(model.columns)) {
    const [table, column] = key.split('.') as [string, string];
    if (!tables.has(table)) continue;
    const info = catalog.tables.find((t) => t.name === table)?.columns.find((c) => c.name === column);
    if (!info) continue;
    for (const s of syns) lex.add(s, { kind: 'column', table, column }, 0.5);
  }
  for (const m of model.measures) {
    if (!m.alternatives.some((a) => tables.has(a.table))) continue;
    for (const s of m.synonyms) lex.add(s, { kind: 'measure', key: m.key });
  }
  // Value synonyms apply to whichever sampled column holds the canonical value.
  const valueIndex = buildValueIndex(catalog);
  for (const [value, syns] of Object.entries(model.values)) {
    for (const target of valueIndex.get(value.toLowerCase()) ?? []) for (const s of syns) lex.add(s, target);
  }

  for (const s of userSynonyms) {
    const target = resolveUserSynonym(s, catalog, model, valueIndex);
    // Admin-defined synonyms win over built-in ones for the same phrase.
    if (target) lex.add(s.term, target, 10);
  }
  return lex;
}

export function resolveUserSynonym(
  s: UserSynonym,
  catalog: Catalog,
  model: SemanticModel,
  valueIndex?: Map<string, LexTarget[]>,
): LexTarget | undefined {
  switch (s.kind) {
    case 'table':
      return catalog.tables.some((t) => t.name === s.target) ? { kind: 'table', table: s.target } : undefined;
    case 'measure':
      return model.measures.some((m) => m.key === s.target) ? { kind: 'measure', key: s.target } : undefined;
    case 'column': {
      const [table, column] = s.target.split('.');
      const ok = catalog.tables.find((t) => t.name === table)?.columns.some((c) => c.name === column);
      return ok ? { kind: 'column', table: table!, column: column! } : undefined;
    }
    case 'value': {
      const m = s.target.match(/^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)=(.+)$/);
      if (m) {
        const ok = catalog.tables.find((t) => t.name === m[1])?.columns.some((c) => c.name === m[2]);
        return ok ? { kind: 'value', table: m[1]!, column: m[2]!, value: m[3]! } : undefined;
      }
      return valueIndex?.get(s.target.toLowerCase())?.[0];
    }
  }
}

/** lowercase sampled value → the columns that hold it. */
export function buildValueIndex(catalog: Catalog): Map<string, LexTarget[]> {
  const index = new Map<string, LexTarget[]>();
  for (const t of catalog.tables) {
    for (const c of t.columns) {
      for (const v of c.sampleValues) {
        const k = v.toLowerCase();
        index.set(k, [...(index.get(k) ?? []), { kind: 'value', table: t.name, column: c.name, value: v }]);
      }
    }
  }
  return index;
}
