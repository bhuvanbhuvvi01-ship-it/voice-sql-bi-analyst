import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { explainAst } from '../src/guard/explain.js';
import { GuardError, guardSql } from '../src/guard/sql-guard.js';
import { introspect, type Catalog } from '../src/services/catalog.js';
import { QueryExecutor } from '../src/services/executor.js';
import { TEST_DATABASE_URL } from './global-setup.js';

let pool: pg.Pool;
let catalog: Catalog;
let executor: QueryExecutor;
const masked = new Set(['customers.email', 'customers.phone']);

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 3 });
  catalog = await introspect(pool, 'retail');
  executor = new QueryExecutor(pool, { schema: 'retail', role: 'voicebi_reader', statementTimeoutMs: 1000 });
});
afterAll(async () => {
  await pool.end();
});

const guard = (sql: string, maskedColumns = masked) => guardSql(sql, { catalog, maxRows: 50, maskedColumns });
const ruleOf = (sql: string, maskedColumns = masked): string => {
  try {
    guard(sql, maskedColumns);
  } catch (err) {
    expect(err).toBeInstanceOf(GuardError);
    return (err as GuardError).rule;
  }
  throw new Error(`expected rejection: ${sql}`);
};

describe('SQL guard: rejections', () => {
  it.each([
    ['stacked statement', 'SELECT 1; DROP TABLE retail.orders', 'multiple_statements'],
    ['stacked after comment', "SELECT * FROM orders /* hi */ ; DELETE FROM orders", 'multiple_statements'],
    ['nested comment hiding a statement', 'SELECT 1 /* nested /* comment */ still */ ; DROP TABLE x', 'multiple_statements'],
    ['plain DML', "UPDATE orders SET status = 'x'", 'not_select'],
    ['INSERT', 'INSERT INTO orders (order_id) VALUES (1)', 'not_select'],
    ['DDL', 'DROP TABLE orders', 'not_select'],
    ['TRUNCATE', 'TRUNCATE orders', 'not_select'],
    ['ALTER ROLE (unparseable for a SELECT grammar)', 'ALTER ROLE voicebi_reader SUPERUSER', 'parse_error'],
    ['CREATE TABLE', 'CREATE TABLE stolen (id int)', 'not_select'],
    ['DELETE in a CTE', 'WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d', 'cte_dml'],
    ['UPDATE in a CTE', "WITH u AS (UPDATE orders SET status = 'x' RETURNING 1) SELECT * FROM u", 'cte_dml'],
    ['INSERT in a CTE', 'WITH i AS (INSERT INTO regions (name) VALUES ($$x$$) RETURNING 1) SELECT 1', 'parse_error'],
    ['SELECT INTO', 'SELECT * INTO stolen FROM orders', 'parse_error'],
    ['pg_sleep', 'SELECT pg_sleep(10)', 'function'],
    ['pg_sleep hidden in WHERE', 'SELECT count(*) FROM orders WHERE pg_sleep(1) IS NOT NULL', 'function'],
    ['set_config escalation', "SELECT set_config('role', 'postgres', true)", 'function'],
    ['schema-qualified function', 'SELECT pg_catalog.pg_sleep(1)', 'function'],
    ['nextval side effect', "SELECT nextval('retail.orders_order_id_seq')", 'function'],
    ['file read', "SELECT pg_read_file('/etc/passwd')", 'function'],
    ['dblink', "SELECT dblink('host=evil', 'select 1')", 'function'],
    ['set-returning function in FROM', 'SELECT * FROM generate_series(1, 1000000000)', 'function'],
    ['cross-schema: public app tables', 'SELECT * FROM public.users', 'schema'],
    ['cross-schema: catalog', 'SELECT * FROM pg_catalog.pg_authid', 'schema'],
    ['cross-schema: information_schema', 'SELECT * FROM information_schema.tables', 'schema'],
    ['unqualified non-allow-listed table', 'SELECT * FROM users', 'table'],
    ['system view without schema', 'SELECT usename FROM pg_shadow', 'table'],
    ['schema-qualified column reference', 'SELECT public.users.email FROM orders', 'schema'],
    ['row locks', 'SELECT * FROM orders FOR UPDATE', 'locking'],
    ['reg* cast leaks catalog', "SELECT 'pg_authid'::regclass", 'cast'],
    ['session keyword', 'SELECT current_user', 'keyword'],
    ['bind parameter', 'SELECT * FROM orders WHERE order_id = $1', 'unsupported'],
    ['unknown column', 'SELECT secret FROM orders', 'column'],
    ['ambiguous column', 'SELECT customer_id FROM orders o JOIN customers c ON c.customer_id = o.customer_id', 'ambiguous'],
    ['dollar-quoted string', 'SELECT $$x$$', 'parse_error'],
    ['NUL byte', 'SELECT\u0000 1', 'control_chars'],
    ['empty', '   ', 'empty'],
    ['LATERAL', 'SELECT * FROM orders o, LATERAL (SELECT 1) l', 'unsupported'],
    ['recursive CTE', 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT * FROM r', 'not_select'],
  ])('%s', (_name, sql, rule) => {
    expect(ruleOf(sql)).toBe(rule);
  });

  it('rejects oversized queries', () => {
    expect(ruleOf(`SELECT ${'1 + '.repeat(3000)}1`)).toBe('too_long');
  });

  it('keeps masked columns out of filters, expressions, subqueries and unions', () => {
    expect(ruleOf("SELECT full_name FROM customers WHERE email LIKE 'a%'")).toBe('masked_column');
    expect(ruleOf('SELECT lower(email) FROM customers')).toBe('masked_column');
    expect(ruleOf('SELECT x FROM (SELECT email AS x FROM customers) s')).toBe('masked_column');
    expect(ruleOf("SELECT email FROM customers UNION SELECT 'a'")).toBe('masked_column');
    expect(ruleOf('SELECT count(DISTINCT phone) FROM customers')).toBe('masked_column');
    expect(ruleOf('SELECT full_name FROM customers ORDER BY email')).toBe('masked_column');
    expect(ruleOf('WITH c AS (SELECT * FROM customers) SELECT * FROM c')).toBe('masked_column');
    // The same queries are fine for a role the policy exempts.
    expect(() => guard("SELECT full_name FROM customers WHERE email LIKE 'a%'", new Set())).not.toThrow();
  });
});

describe('SQL guard: accepted queries', () => {
  it('pins tables to the analytics schema and wraps an outer LIMIT', () => {
    const g = guard('SELECT status, count(*) AS n FROM orders GROUP BY status ORDER BY n DESC');
    expect(g.canonicalSql).toContain('retail.orders');
    expect(g.executableSql).toMatch(/^SELECT \* FROM \(.*\) AS vox_result LIMIT 51$/);
    expect(g.tables).toEqual(['orders']);
    expect(g.columns).toEqual(['orders.status']);
  });

  it('accepts CTEs, subqueries, EXISTS, window functions and CASE', () => {
    for (const sql of [
      'WITH t AS (SELECT customer_id, SUM(total_amount) AS s FROM orders GROUP BY 1) SELECT c.full_name, t.s FROM t JOIN customers c ON c.customer_id = t.customer_id ORDER BY t.s DESC LIMIT 3',
      'SELECT full_name FROM customers WHERE customer_id IN (SELECT customer_id FROM orders WHERE total_amount > 1500)',
      'SELECT o.order_id FROM orders o WHERE EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.order_id AND oi.quantity > 4)',
      'SELECT order_id, rank() OVER (PARTITION BY channel ORDER BY total_amount DESC) AS r FROM orders',
      "SELECT CASE WHEN total_amount > 100 THEN 'big' ELSE 'small' END AS size, COUNT(*) FROM orders GROUP BY 1",
      "SELECT DATE_TRUNC('month', order_date)::date AS m FROM orders WHERE order_date >= CURRENT_DATE - INTERVAL '30 days'",
      'SELECT email, full_name FROM customers',
      'SELECT * FROM customers',
    ]) {
      expect(() => guard(sql), sql).not.toThrow();
    }
  });

  it('comments cannot smuggle statements: canonical SQL is what runs', () => {
    const g = guard('SELECT count(*) FROM orders -- ; DROP TABLE orders');
    expect(g.canonicalSql).not.toMatch(/drop/i);
    expect(g.canonicalSql).not.toContain('--');
  });

  it('explains SQL clause by clause', () => {
    const g = guard("SELECT c.country, COUNT(*) AS n FROM orders o JOIN customers c ON c.customer_id = o.customer_id WHERE o.status = 'completed' GROUP BY c.country HAVING COUNT(*) > 10 ORDER BY n DESC LIMIT 5");
    const steps = explainAst(g.ast);
    expect(steps[0]).toMatch(/Read rows from retail\.orders/);
    expect(steps.join(' ')).toMatch(/Join retail\.customers/);
    expect(steps.join(' ')).toMatch(/Keep rows where/);
    expect(steps.join(' ')).toMatch(/Group rows by/);
    expect(steps.join(' ')).toMatch(/at most 5 rows/);
  });
});

describe('read-only execution (defence in depth)', () => {
  it('runs as the read-only role inside a READ ONLY transaction', async () => {
    expect(await executor.readOnlyRoleActive()).toBe(true);
    const r = await executor.run('SELECT current_user::text AS u, current_setting(\'transaction_read_only\') AS ro');
    expect(r.rows[0]).toEqual(['voicebi_reader', 'on']);
  });

  it('the database refuses writes even if the guard were bypassed', async () => {
    await expect(executor.run("UPDATE retail.orders SET status = 'x' WHERE order_id = 1")).rejects.toMatchObject({ code: 'SQL_REJECTED' });
    await expect(executor.run('SELECT * FROM public.users')).rejects.toMatchObject({ code: 'SQL_REJECTED' });
  });

  it('the server refuses stacked statements (extended protocol)', async () => {
    await expect(executor.run('SELECT 1; SELECT 2')).rejects.toBeTruthy();
  });

  it('cancels runaway queries with statement_timeout', async () => {
    const g = guard('SELECT count(*) FROM orders o, orders o2, order_items oi');
    await expect(executor.run(g.executableSql)).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
  });

  it('reports result provenance for masking, through the LIMIT wrapper', async () => {
    const g = guard('SELECT email, full_name FROM customers ORDER BY customer_id LIMIT 2');
    const r = await executor.run(g.executableSql);
    expect(catalog.origins[`${r.fields[0]!.tableID}:${r.fields[0]!.columnID}`]).toBe('customers.email');
    expect(catalog.origins[`${r.fields[1]!.tableID}:${r.fields[1]!.columnID}`]).toBe('customers.full_name');
  });
});
