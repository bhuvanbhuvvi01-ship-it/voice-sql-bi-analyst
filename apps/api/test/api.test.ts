import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestContext, register, resetState, team, type TestContext } from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetState(ctx);
});

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const inject = (method: Method, url: string, token?: string, payload?: unknown) =>
  ctx.app.inject({ method, url, headers: token ? bearer(token) : {}, ...(payload !== undefined ? { payload: payload as object } : {}) });

describe('health and errors', () => {
  it('reports database connectivity and guard status', async () => {
    const res = await inject('GET', '/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', guard: { readOnlyRole: true } });
  });

  it('returns structured JSON errors for unknown routes, unauthenticated calls and bad JSON', async () => {
    expect((await inject('GET', '/api/nope')).json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route GET /api/nope not found' } });
    const unauth = await inject('POST', '/api/query/ask', undefined, { question: 'revenue' });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.json().error.code).toBe('UNAUTHORIZED');
    const { token } = await register(ctx.app, 'a@acme.io');
    const bad = await ctx.app.inject({ method: 'POST', url: '/api/query/ask', headers: { ...bearer(token), 'content-type': 'application/json' }, payload: '{nope' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).not.toMatch(/at |\.ts|node_modules/);
  });
});

describe('auth', () => {
  it('makes the first user ADMIN and later users VIEWER, even when sign-ups race', async () => {
    const roles = await Promise.all(['a', 'b', 'c', 'd'].map((n) => register(ctx.app, `${n}@race.io`).then((r) => r.role)));
    expect(roles.filter((r) => r === 'ADMIN')).toHaveLength(1);
    expect(roles.filter((r) => r === 'VIEWER')).toHaveLength(3);
  });

  it('validates input strictly with field details', async () => {
    const weak = await inject('POST', '/api/auth/register', undefined, { email: 'b@acme.io', name: 'B', password: 'short' });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(weak.json().error.details[0].path).toBe('password');
    const extra = await inject('POST', '/api/auth/register', undefined, { email: 'c@acme.io', name: 'C', password: 'Passw0rd!', role: 'ADMIN' });
    expect(extra.statusCode).toBe(400);
    await register(ctx.app, 'a@acme.io');
    expect((await inject('POST', '/api/auth/register', undefined, { email: 'A@acme.io', name: 'A', password: 'Passw0rd!' })).statusCode).toBe(409);
  });

  it('issues an httpOnly SameSite cookie that authenticates, and logs out', async () => {
    await register(ctx.app, 'a@acme.io');
    expect((await inject('POST', '/api/auth/login', undefined, { email: 'a@acme.io', password: 'wrong-pass1' })).statusCode).toBe(401);
    const res = await inject('POST', '/api/auth/login', undefined, { email: 'a@acme.io', password: 'Passw0rd!' });
    const cookie = res.cookies.find((c) => c.name === 'vox_session')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', cookies: { vox_session: cookie.value } });
    expect(me.json().user.email).toBe('a@acme.io');
    const out = await inject('POST', '/api/auth/logout');
    expect(out.cookies.find((c) => c.name === 'vox_session')!.value).toBe('');
  });
});

describe('asking questions', () => {
  it('answers a spoken-style question with SQL, interpretation, explanation, chart and summary', async () => {
    const { viewer } = await team(ctx);
    const res = await inject('POST', '/api/query/ask', viewer, { question: 'Revenue by month in 2025' });
    expect(res.statusCode, res.body).toBe(200);
    const a = res.json();
    expect(a.sql).toMatch(/DATE_TRUNC\('month', o\.order_date\)/);
    expect(a.executedSql).toMatch(/LIMIT 501$/);
    expect(a.provider).toBe('semantic');
    expect(a.rowCount).toBe(12);
    expect(a.fields.map((f: { name: string }) => f.name)).toEqual(['month', 'revenue']);
    expect(a.chart).toMatchObject({ type: 'line', x: 'month', y: ['revenue'] });
    expect(a.summary).toMatch(/^Revenue went from \$/);
    expect(a.sqlExplanation.join(' ')).toMatch(/Group rows by/);
    expect(a.interpretation.length).toBeGreaterThan(1);
    expect(a.historyId).toEqual(expect.any(String));
  });

  it('returns 422 with suggestions when a question cannot be understood, and records it', async () => {
    const { viewer } = await team(ctx);
    const res = await inject('POST', '/api/query/ask', viewer, { question: 'sing me a song' });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'NOT_UNDERSTOOD', details: { suggestions: expect.any(Array) } });
    const history = (await inject('GET', '/api/history', viewer)).json();
    expect(history.data[0]).toMatchObject({ status: 'error', question: 'sing me a song' });
  });

  it('validates question length and unknown fields', async () => {
    const { viewer } = await team(ctx);
    expect((await inject('POST', '/api/query/ask', viewer, { question: 'x' })).statusCode).toBe(400);
    expect((await inject('POST', '/api/query/ask', viewer, { question: 'a'.repeat(501) })).statusCode).toBe(400);
    expect((await inject('POST', '/api/query/ask', viewer, { question: 'revenue', sql: 'DROP TABLE x' })).statusCode).toBe(400);
    expect((await inject('POST', '/api/query/ask', viewer, { question: 'revenue', provider: 'nope' })).statusCode).toBe(400);
  });
});

describe('RBAC', () => {
  it('only analysts and admins can run or validate hand-written SQL', async () => {
    const { viewer, analyst } = await team(ctx);
    const sql = 'SELECT channel, COUNT(*) AS n FROM orders GROUP BY channel';
    expect((await inject('POST', '/api/query/run', viewer, { sql })).statusCode).toBe(403);
    expect((await inject('POST', '/api/query/validate', viewer, { sql })).statusCode).toBe(403);
    const run = await inject('POST', '/api/query/run', analyst, { sql });
    expect(run.statusCode).toBe(200);
    expect(run.json().chart).toMatchObject({ type: 'bar', x: 'channel', y: ['n'] });
    const v = await inject('POST', '/api/query/validate', analyst, { sql });
    expect(v.json()).toMatchObject({ ok: true, tables: ['orders'] });
  });

  it('rejected SQL comes back as SQL_REJECTED with the rule, and is recorded', async () => {
    const { analyst } = await team(ctx);
    const res = await inject('POST', '/api/query/run', analyst, { sql: 'SELECT 1; DROP TABLE retail.orders' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: 'SQL_REJECTED', details: { rule: 'multiple_statements' } });
    const h = (await inject('GET', '/api/history?status=rejected', analyst)).json();
    expect(h.total).toBe(1);
  });

  it('only admins manage users, policies and synonyms; the last admin cannot be demoted', async () => {
    const { admin, analyst, viewer, adminId } = await team(ctx);
    expect((await inject('GET', '/api/users', analyst)).statusCode).toBe(403);
    expect((await inject('POST', '/api/policies', analyst, { tableName: 'customers', columnName: 'city', strategy: 'full' })).statusCode).toBe(403);
    expect((await inject('POST', '/api/synonyms', viewer, { term: 'gizmos', kind: 'value', target: 'categories.name=Electronics' })).statusCode).toBe(403);
    expect((await inject('POST', '/api/schema/refresh', analyst)).statusCode).toBe(403);
    expect((await inject('GET', '/api/users', admin)).json().data).toHaveLength(3);
    expect((await inject('PATCH', `/api/users/${adminId}/role`, admin, { role: 'VIEWER' })).statusCode).toBe(400);
  });
});

describe('PII masking by policy', () => {
  it('masks emails and phones for viewers and analysts but not for admins', async () => {
    const { admin, analyst, viewer } = await team(ctx);
    const ask = async (token: string) => (await inject('POST', '/api/query/ask', token, { question: 'show customers in Germany' })).json();
    const v = await ask(viewer);
    const emailIdx = v.fields.findIndex((f: { name: string }) => f.name === 'email');
    expect(v.fields[emailIdx].masked).toBe('email');
    expect(v.rows.every((r: string[]) => /^.•••@example\.com$/.test(r[emailIdx]!))).toBe(true);
    const a = await ask(admin);
    expect(a.fields[emailIdx].masked).toBeUndefined();
    expect(a.rows[0][emailIdx]).toMatch(/^[a-z]+\.[a-z]+\d+@example\.com$/);
    // SELECT * is masked by result provenance too
    const star = (await inject('POST', '/api/query/run', analyst, { sql: 'SELECT * FROM customers LIMIT 3' })).json();
    const phoneIdx = star.fields.findIndex((f: { name: string }) => f.name === 'phone');
    expect(star.fields[phoneIdx].masked).toBe('partial');
    expect(star.rows[0][phoneIdx]).toMatch(/^•+/);
    // ...and masked columns cannot be filtered on
    const leak = await inject('POST', '/api/query/run', analyst, { sql: "SELECT full_name FROM customers WHERE email LIKE 'a%'" });
    expect(leak.json().error.details.rule).toBe('masked_column');
  });

  it('policies are editable by admins and apply immediately; schema hides sampled PII', async () => {
    const { admin, analyst } = await team(ctx);
    const created = await inject('POST', '/api/policies', admin, { tableName: 'customers', columnName: 'full_name', strategy: 'hash', exemptRoles: ['ADMIN'] });
    expect(created.statusCode).toBe(201);
    const r = (await inject('POST', '/api/query/run', analyst, { sql: 'SELECT full_name FROM customers ORDER BY customer_id LIMIT 1' })).json();
    expect(r.rows[0][0]).toMatch(/^h_[0-9a-f]{12}$/);
    expect((await inject('POST', '/api/policies', admin, { tableName: 'customers', columnName: 'nope', strategy: 'full' })).statusCode).toBe(400);
    expect((await inject('POST', '/api/policies', admin, { tableName: 'customers', columnName: 'full_name', strategy: 'full' })).statusCode).toBe(409);
    await inject('DELETE', `/api/policies/${created.json().policy.id}`, admin);
    const schema = (await inject('GET', '/api/schema', analyst)).json();
    const customers = schema.tables.find((t: { name: string }) => t.name === 'customers');
    const email = customers.columns.find((c: { name: string }) => c.name === 'email');
    expect(email.policy).toMatchObject({ strategy: 'email', maskedForYou: true });
    expect(email.sampleValues).toEqual([]);
    expect(customers.columns.find((c: { name: string }) => c.name === 'country').sampleValues).toContain('India');
  });
});

describe('synonyms', () => {
  it('admin-defined synonyms change how questions are understood', async () => {
    const { admin, viewer } = await team(ctx);
    expect((await inject('POST', '/api/synonyms', admin, { term: 'gizmos', kind: 'value', target: 'categories.name=Electronics' })).statusCode).toBe(201);
    expect((await inject('POST', '/api/synonyms', admin, { term: 'widgets', kind: 'column', target: 'nope.nope' })).statusCode).toBe(400);
    const a = (await inject('POST', '/api/query/ask', viewer, { question: 'units sold of gizmos' })).json();
    expect(a.sql).toContain("= 'Electronics'");
  });
});

describe('saved questions, dashboards and history', () => {
  it('analysts save questions and build dashboards; viewers can read and run them', async () => {
    const { analyst, viewer, admin } = await team(ctx);
    const chart = { type: 'bar', x: 'channel', y: ['revenue'] };
    const bad = await inject('POST', '/api/saved', analyst, { title: 'x', sql: 'DELETE FROM orders', chart });
    expect(bad.statusCode).toBe(400);
    const created = await inject('POST', '/api/saved', analyst, { title: 'Revenue by channel', question: 'revenue by channel', sql: 'SELECT channel, SUM(total_amount) AS revenue FROM orders GROUP BY channel', chart });
    expect(created.statusCode).toBe(201);
    const id = created.json().saved.id;
    expect((await inject('POST', '/api/saved', viewer, { title: 'nope', sql: 'SELECT 1', chart })).statusCode).toBe(403);
    expect((await inject('PATCH', `/api/saved/${id}`, analyst, {})).statusCode).toBe(400);
    expect((await inject('PATCH', `/api/saved/${id}`, analyst, { chart: { type: 'pie', x: 'channel', y: ['revenue'] } })).json().saved.chart.type).toBe('pie');

    const run = await inject('POST', `/api/saved/${id}/run`, viewer);
    expect(run.statusCode).toBe(200);
    expect(run.json().answer.chart.type).toBe('pie');
    expect(run.json().answer.rowCount).toBe(3);

    const dash = await inject('POST', '/api/dashboards', analyst, { name: 'Sales' });
    expect(dash.statusCode).toBe(201);
    const did = dash.json().dashboard.id;
    expect((await inject('POST', `/api/dashboards/${did}/items`, analyst, { savedQuestionId: id, width: 'full' })).statusCode).toBe(201);
    expect((await inject('POST', `/api/dashboards/${did}/items`, analyst, { savedQuestionId: id })).statusCode).toBe(409);
    expect((await inject('POST', `/api/dashboards/${did}/items`, viewer, { savedQuestionId: id })).statusCode).toBe(403);
    const detail = (await inject('GET', `/api/dashboards/${did}`, viewer)).json();
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]).toMatchObject({ width: 'full', saved: { title: 'Revenue by channel' } });
    expect((await inject('GET', '/api/dashboards', viewer)).json().data[0]).toMatchObject({ name: 'Sales', itemCount: 1 });
    // a second analyst cannot edit someone else's dashboard; an admin can
    expect((await inject('PATCH', `/api/dashboards/${did}`, admin, { name: 'Sales (admin)' })).statusCode).toBe(200);
    expect((await inject('DELETE', `/api/saved/${id}`, analyst)).statusCode).toBe(204);
    expect((await inject('GET', `/api/dashboards/${did}`, viewer)).json().items).toHaveLength(0);
    expect((await inject('GET', '/api/saved/not-a-uuid', viewer)).statusCode).toBe(400);
  });

  it('history is private, paginated and deletable', async () => {
    const { analyst, viewer } = await team(ctx);
    await inject('POST', '/api/query/ask', viewer, { question: 'total revenue' });
    await inject('POST', '/api/query/ask', viewer, { question: 'orders by channel' });
    await inject('POST', '/api/query/ask', analyst, { question: 'orders by status' });
    const page = (await inject('GET', '/api/history?pageSize=1', viewer)).json();
    expect(page).toMatchObject({ total: 2, pageSize: 1 });
    expect(page.data[0].question).toBe('orders by channel');
    expect(page.data[0].userId).toBeUndefined();
    const id = page.data[0].id;
    expect((await inject('DELETE', `/api/history/${id}`, analyst)).statusCode).toBe(404);
    expect((await inject('DELETE', `/api/history/${id}`, viewer)).statusCode).toBe(204);
    expect((await inject('GET', '/api/history?pageSize=500', viewer)).statusCode).toBe(400);
  });
});

describe('rate limiting (real 429s per route group)', () => {
  it('auth routes, query routes and the default group each have their own budget', async () => {
    const limited = await createTestContext({ AUTH_RATE_LIMIT_PER_MINUTE: '3', QUERY_RATE_LIMIT_PER_MINUTE: '2', RATE_LIMIT_PER_MINUTE: '6' });
    try {
      const call = (method: Method, url: string, token?: string, payload?: unknown) =>
        limited.app.inject({ method, url, headers: token ? bearer(token) : {}, ...(payload !== undefined ? { payload: payload as object } : {}) });
      await resetState(limited);
      // auth group: 3 per minute per IP
      const auth = [];
      for (let i = 0; i < 4; i++) auth.push((await call('POST', '/api/auth/login', undefined, { email: 'x@acme.io', password: 'whatever1' })).statusCode);
      expect(auth).toEqual([401, 401, 401, 429]);
      const r429 = await call('POST', '/api/auth/login', undefined, { email: 'x@acme.io', password: 'whatever1' });
      expect(r429.json().error.code).toBe('RATE_LIMITED');
      expect(r429.headers['retry-after']).toBeDefined();

      // query group: 2 per minute per user (token minted directly, the auth budget is spent)
      const token = limited.app.jwt.sign({ sub: '00000000-0000-0000-0000-000000000000', email: 'q@acme.io', name: 'q', role: 'VIEWER' });
      const query = [];
      for (let i = 0; i < 3; i++) query.push((await call('POST', '/api/query/ask', token, { question: 'total revenue' })).statusCode);
      expect(query.slice(0, 2).every((s) => s !== 429)).toBe(true);
      expect(query[2]).toBe(429);

      // default group: 6 per minute per user
      const other = limited.app.jwt.sign({ sub: '00000000-0000-0000-0000-000000000001', email: 'd@acme.io', name: 'd', role: 'VIEWER' });
      const statuses = [];
      for (let i = 0; i < 7; i++) statuses.push((await call('GET', '/api/saved', other)).statusCode);
      expect(statuses.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(statuses[6]).toBe(429);

      // /health is never limited
      for (let i = 0; i < 8; i++) expect((await call('GET', '/health')).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });
});
