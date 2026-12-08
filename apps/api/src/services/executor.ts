import pg from 'pg';
import { AppError } from '../lib/errors.js';
import { quoteIdent } from '../lib/sql.js';

export type FieldKind = 'number' | 'date' | 'text' | 'boolean' | 'other';

export interface ResultField {
  name: string;
  kind: FieldKind;
  /** Origin table OID / column number reported by PostgreSQL (0 for computed values). */
  tableID: number;
  columnID: number;
}

export interface ExecResult {
  fields: ResultField[];
  rows: unknown[][];
  durationMs: number;
}

const NUMBER_OIDS = new Set([20, 21, 23, 700, 701, 1700]);
const DATE_OIDS = new Set([1082, 1114, 1184]);
const TEXT_OIDS = new Set([25, 1042, 1043, 19, 2950]);

function fieldKind(oid: number): FieldKind {
  if (NUMBER_OIDS.has(oid)) return 'number';
  if (DATE_OIDS.has(oid)) return 'date';
  if (TEXT_OIDS.has(oid)) return 'text';
  if (oid === 16) return 'boolean';
  return 'other';
}

/** Result parsers for the analytics pool: JSON-friendly numbers and ISO-ish date strings. */
const types = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === 20 || oid === 1700 || oid === 700 || oid === 701) return (v: string) => (v === null ? null : Number(v));
    if (oid === 1082) return (v: string) => v; // date -> 'YYYY-MM-DD'
    if (oid === 1114) return (v: string) => v.replace(' ', 'T');
    if (oid === 1184) return (v: string) => new Date(v).toISOString();
    return pg.types.getTypeParser(oid, format ?? 'text');
  },
} as unknown as pg.CustomTypesConfig;

export interface ExecutorOptions {
  schema: string;
  role: string;
  statementTimeoutMs: number;
}

/**
 * Runs guarded SQL inside `BEGIN READ ONLY`, with a statement timeout, as the read-only role and
 * with search_path pinned to the analytics schema. Always rolls back.
 */
export class QueryExecutor {
  private roleUsable: Promise<boolean> | undefined;

  constructor(
    readonly pool: pg.Pool,
    private readonly opts: ExecutorOptions,
  ) {}

  /** Whether SET ROLE to the read-only role works for the connected user. */
  readOnlyRoleActive(): Promise<boolean> {
    if (!this.opts.role) return Promise.resolve(false);
    this.roleUsable ??= (async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        await client.query(`SET LOCAL ROLE ${quoteIdent(this.opts.role)}`);
        await client.query('ROLLBACK');
        return true;
      } catch {
        await client.query('ROLLBACK').catch(() => undefined);
        return false;
      } finally {
        client.release();
      }
    })();
    return this.roleUsable;
  }

  async run(sql: string): Promise<ExecResult> {
    const useRole = await this.readOnlyRoleActive();
    const client = await this.pool.connect();
    let broken = false;
    const started = performance.now();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(this.opts.statementTimeoutMs)}`);
      await client.query('SET LOCAL lock_timeout = 1000');
      await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${Math.floor(this.opts.statementTimeoutMs) + 5000}`);
      await client.query(`SET LOCAL search_path = ${quoteIdent(this.opts.schema)}`);
      if (useRole) await client.query(`SET LOCAL ROLE ${quoteIdent(this.opts.role)}`);
      // Extended protocol: the server itself refuses more than one statement.
      const res = await client.query({ text: sql, rowMode: 'array', types, queryMode: 'extended' } as pg.QueryConfig & { queryMode: 'extended' });
      const durationMs = Math.round(performance.now() - started);
      await client.query('ROLLBACK');
      return {
        fields: res.fields.map((f) => ({ name: f.name, kind: fieldKind(f.dataTypeID), tableID: f.tableID, columnID: f.columnID })),
        rows: res.rows as unknown[][],
        durationMs,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {
        broken = true;
      });
      throw mapPgError(err);
    } finally {
      client.release(broken);
    }
  }
}

export function mapPgError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const e = err as { code?: string; message?: string };
  switch (e.code) {
    case '57014':
      return new AppError(422, 'QUERY_TIMEOUT', 'The query exceeded the statement timeout and was cancelled');
    case '25006':
      return new AppError(400, 'SQL_REJECTED', 'The database refused a write inside the read-only transaction', { rule: 'read_only' });
    case '42501':
      return new AppError(400, 'SQL_REJECTED', 'The read-only role is not permitted to read that object', { rule: 'permission' });
    default:
      if (e.code && /^(22|42)/.test(e.code)) {
        // Data / syntax errors describe the user's own query; safe to echo.
        return new AppError(400, 'QUERY_FAILED', `The database rejected the query: ${(e.message ?? '').slice(0, 300)}`);
      }
      return new AppError(500, 'QUERY_FAILED', 'The query failed to execute');
  }
}
