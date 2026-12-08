import type pg from 'pg';
import { quoteIdent } from '../lib/sql.js';

export type ColumnKind = 'number' | 'text' | 'date' | 'boolean' | 'other';

export interface ColumnInfo {
  name: string;
  dataType: string;
  kind: ColumnKind;
  nullable: boolean;
  isPrimaryKey: boolean;
  references?: { table: string; column: string };
  /** Distinct values for low-cardinality text columns (never sampled for sensitive columns). */
  sampleValues: string[];
}

export interface ForeignKey {
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
}

export interface TableInfo {
  name: string;
  columns: ColumnInfo[];
  primaryKey: string[];
  rowCount: number;
}

export interface Catalog {
  schema: string;
  tables: TableInfo[];
  foreignKeys: ForeignKey[];
  /** `${tableOid}:${attnum}` → `table.column`, to attribute result columns to their origin (masking). */
  origins: Record<string, string>;
  loadedAt: string;
}

/** Text columns with at most this many distinct values have their values sampled for NL value matching. */
export const SAMPLE_CARDINALITY = 100;
const SENSITIVE_NAME = /(email|phone|password|secret|token|ssn|card|iban|address)/i;

export function columnKind(dataType: string): ColumnKind {
  const t = dataType.toLowerCase();
  if (/^(smallint|integer|bigint|numeric|decimal|real|double precision)/.test(t)) return 'number';
  if (/^(date|timestamp)/.test(t)) return 'date';
  if (/^(text|character|varchar|char|citext|uuid)/.test(t)) return 'text';
  if (t === 'boolean') return 'boolean';
  return 'other';
}

export async function introspect(
  pool: pg.Pool,
  schema: string,
  sensitive: (table: string, column: string) => boolean = () => false,
): Promise<Catalog> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL statement_timeout = 15000');
    const cols = await client.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
      `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = $1 AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name, c.ordinal_position`,
      [schema],
    );
    const cons = await client.query<{ kind: string; table_name: string; column_name: string; ref_table: string | null; ref_column: string | null }>(
      `SELECT con.contype AS kind, rel.relname AS table_name, att.attname AS column_name,
              frel.relname AS ref_table, fatt.attname AS ref_column
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = rel.relnamespace
         CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
         LEFT JOIN pg_class frel ON frel.oid = con.confrelid
         LEFT JOIN pg_attribute fatt ON fatt.attrelid = con.confrelid AND fatt.attnum = con.confkey[k.ord]
        WHERE ns.nspname = $1 AND con.contype IN ('p', 'f')
        ORDER BY rel.relname, k.ord`,
      [schema],
    );

    const attrs = await client.query<{ oid: number; attnum: number; relname: string; attname: string }>(
      `SELECT c.oid::int AS oid, a.attnum::int AS attnum, c.relname, a.attname
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`,
      [schema],
    );
    const origins: Record<string, string> = {};
    for (const a of attrs.rows) origins[`${a.oid}:${a.attnum}`] = `${a.relname}.${a.attname}`;

    const tables = new Map<string, TableInfo>();
    for (const r of cols.rows) {
      let t = tables.get(r.table_name);
      if (!t) {
        t = { name: r.table_name, columns: [], primaryKey: [], rowCount: 0 };
        tables.set(r.table_name, t);
      }
      t.columns.push({
        name: r.column_name,
        dataType: r.data_type,
        kind: columnKind(r.data_type),
        nullable: r.is_nullable === 'YES',
        isPrimaryKey: false,
        sampleValues: [],
      });
    }
    const foreignKeys: ForeignKey[] = [];
    for (const c of cons.rows) {
      const t = tables.get(c.table_name);
      const col = t?.columns.find((x) => x.name === c.column_name);
      if (!t || !col) continue;
      if (c.kind === 'p') {
        t.primaryKey.push(c.column_name);
        col.isPrimaryKey = true;
      } else if (c.ref_table && c.ref_column && tables.has(c.ref_table)) {
        col.references = { table: c.ref_table, column: c.ref_column };
        foreignKeys.push({ table: c.table_name, column: c.column_name, refTable: c.ref_table, refColumn: c.ref_column });
      }
    }

    for (const t of tables.values()) {
      const q = `${quoteIdent(schema)}.${quoteIdent(t.name)}`;
      const count = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${q}`);
      t.rowCount = Number(count.rows[0]?.n ?? 0);
      for (const col of t.columns) {
        if (col.kind !== 'text' || col.isPrimaryKey || SENSITIVE_NAME.test(col.name) || sensitive(t.name, col.name)) continue;
        const res = await client.query<{ v: string }>(
          `SELECT ${quoteIdent(col.name)}::text AS v FROM ${q} WHERE ${quoteIdent(col.name)} IS NOT NULL
            GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT ${SAMPLE_CARDINALITY + 1}`,
        );
        if (res.rows.length <= SAMPLE_CARDINALITY) col.sampleValues = res.rows.map((r) => r.v).sort((a, b) => a.localeCompare(b));
      }
    }
    await client.query('ROLLBACK');
    return {
      schema,
      tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)),
      foreignKeys,
      origins,
      loadedAt: new Date().toISOString(),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Caches the introspected catalog; refreshed on demand by admins. */
export class CatalogService {
  private current?: Promise<Catalog>;

  constructor(
    private readonly pool: pg.Pool,
    private readonly schema: string,
    private readonly sensitive: () => Promise<(table: string, column: string) => boolean>,
  ) {}

  get(): Promise<Catalog> {
    if (!this.current) {
      this.current = this.sensitive().then((s) => introspect(this.pool, this.schema, s));
      this.current.catch(() => {
        this.current = undefined;
      });
    }
    return this.current;
  }

  async refresh(): Promise<Catalog> {
    this.current = undefined;
    return this.get();
  }
}

export function findTable(catalog: Catalog, name: string): TableInfo | undefined {
  return catalog.tables.find((t) => t.name === name);
}
