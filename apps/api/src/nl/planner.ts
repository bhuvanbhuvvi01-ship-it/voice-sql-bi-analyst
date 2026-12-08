/** Join planning over the foreign-key graph of the introspected schema. */
import type { Catalog, ForeignKey } from '../services/catalog.js';

export interface Edge {
  /** Child table (holds the FK). */
  child: string;
  childColumn: string;
  parent: string;
  parentColumn: string;
}

export class JoinGraph {
  private readonly parentsOf = new Map<string, Edge[]>();
  private readonly childrenOf = new Map<string, Edge[]>();
  readonly tables: string[];

  constructor(catalog: Catalog) {
    this.tables = catalog.tables.map((t) => t.name);
    for (const fk of catalog.foreignKeys) this.addFk(fk);
  }

  private addFk(fk: ForeignKey) {
    const e: Edge = { child: fk.table, childColumn: fk.column, parent: fk.refTable, parentColumn: fk.refColumn };
    if (e.child === e.parent) return;
    this.parentsOf.set(e.child, [...(this.parentsOf.get(e.child) ?? []), e]);
    this.childrenOf.set(e.parent, [...(this.childrenOf.get(e.parent) ?? []), e]);
  }

  /**
   * Shortest many-to-one paths from `base` to every ancestor. Joining along these never multiplies
   * rows of `base`, so sums at the grain of `base` stay correct.
   */
  ancestorPaths(base: string): Map<string, Edge[]> {
    const paths = new Map<string, Edge[]>([[base, []]]);
    const queue = [base];
    while (queue.length) {
      const t = queue.shift()!;
      for (const e of this.parentsOf.get(t) ?? []) {
        if (paths.has(e.parent)) continue;
        paths.set(e.parent, [...paths.get(t)!, e]);
        queue.push(e.parent);
      }
    }
    return paths;
  }

  /** Shortest path ignoring direction (may fan out). */
  anyPath(from: string, to: string): Edge[] | undefined {
    const prev = new Map<string, { t: string; e: Edge } | null>([[from, null]]);
    const queue = [from];
    while (queue.length) {
      const t = queue.shift()!;
      if (t === to) break;
      const edges = [
        ...(this.parentsOf.get(t) ?? []).map((e) => ({ e, next: e.parent })),
        ...(this.childrenOf.get(t) ?? []).map((e) => ({ e, next: e.child })),
      ];
      for (const { e, next } of edges) {
        if (prev.has(next)) continue;
        prev.set(next, { t, e });
        queue.push(next);
      }
    }
    if (!prev.has(to)) return undefined;
    const path: Edge[] = [];
    for (let cur = to; prev.get(cur); cur = prev.get(cur)!.t) path.unshift(prev.get(cur)!.e);
    return path;
  }

  /** Tables from which every table in `needed` is reachable without fan-out, nearest first. */
  grainsCovering(needed: Set<string>, prefer: string[] = []): string[] {
    const ok = this.tables.filter((t) => {
      const anc = this.ancestorPaths(t);
      return [...needed].every((n) => anc.has(n));
    });
    const score = (t: string) => {
      const p = prefer.indexOf(t);
      const anc = this.ancestorPaths(t);
      const len = [...needed].reduce((s, n) => s + (anc.get(n)?.length ?? 0), 0);
      return (p >= 0 ? p : 100) * 1000 + len;
    };
    return ok.sort((a, b) => score(a) - score(b));
  }
}

/** Assigns short, readable, unique aliases (orders → o, order_items → oi, categories → cat). */
export class AliasMap {
  private readonly map = new Map<string, string>();
  private readonly used = new Set<string>();

  get(table: string): string {
    const existing = this.map.get(table);
    if (existing) return existing;
    const parts = table.split('_');
    const candidates = [parts.map((p) => p[0]).join(''), table.slice(0, 3), table.slice(0, 4), table];
    let alias = candidates.find((c) => !this.used.has(c) && !RESERVED.has(c));
    for (let i = 2; !alias; i++) if (!this.used.has(`${candidates[0]}${i}`)) alias = `${candidates[0]}${i}`;
    this.used.add(alias);
    this.map.set(table, alias);
    return alias;
  }
}

const RESERVED = new Set(['as', 'at', 'by', 'do', 'if', 'in', 'is', 'of', 'on', 'or', 'to', 'all', 'and', 'any', 'asc', 'end', 'for', 'not', 'off', 'old', 'new', 'top', 'use', 'cat_']);
