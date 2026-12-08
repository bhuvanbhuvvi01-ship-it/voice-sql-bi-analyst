import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider, ProviderError } from '../src/nl/providers.js';
import { bearer, createTestContext, register, resetState, type TestContext } from './helpers.js';

/** Minimal fake of the OpenAI chat-completions API on a local port. */
const PORT = 4751;
let server: Server;
let reply: (body: { messages: { role: string; content: string }[] }) => { status?: number; content?: string; delayMs?: number };
const seen: { auth?: string; model?: string; system?: string; user?: string }[] = [];

const readJson = (req: IncomingMessage) =>
  new Promise<Record<string, unknown>>((resolve) => {
    let data = '';
    req.on('data', (c: Buffer) => (data += c.toString()));
    req.on('end', () => resolve(JSON.parse(data || '{}') as Record<string, unknown>));
  });

let ctx: TestContext;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const body = (await readJson(req)) as { model: string; messages: { role: string; content: string }[] };
    seen.push({ auth: req.headers.authorization, model: body.model, system: body.messages[0]?.content, user: body.messages[1]?.content });
    const r = reply(body);
    if (r.delayMs) await new Promise((ok) => setTimeout(ok, r.delayMs));
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'chatcmpl-test', choices: [{ index: 0, message: { role: 'assistant', content: r.content ?? '' } }] }));
  });
  await new Promise<void>((ok) => server.listen(PORT, '127.0.0.1', ok));
  ctx = await createTestContext({ NL_PROVIDER: 'openai', LLM_BASE_URL: `http://127.0.0.1:${PORT}/v1`, LLM_API_KEY: 'test-key-not-secret', LLM_MODEL: 'fake-sql-1', LLM_TIMEOUT_MS: '500' });
});
afterAll(async () => {
  await ctx.close();
  await new Promise((ok) => server.close(ok));
});
beforeEach(async () => {
  await resetState(ctx);
  seen.length = 0;
});

describe('OpenAI-compatible provider', () => {
  it('sends the schema and question, and the guarded SQL runs', async () => {
    reply = () => ({ content: JSON.stringify({ sql: 'SELECT channel, COUNT(*) AS orders FROM retail.orders GROUP BY channel ORDER BY 2 DESC', explanation: ['Count orders per channel'] }) });
    const { token } = await register(ctx.app, 'admin@acme.io');
    const res = await ctx.app.inject({ method: 'POST', url: '/api/query/ask', headers: bearer(token), payload: { question: 'orders per channel?' } });
    expect(res.statusCode, res.body).toBe(200);
    const a = res.json();
    expect(a.provider).toBe('openai');
    expect(a.explanation).toEqual(['Count orders per channel']);
    expect(a.chart.type).toBe('bar');
    expect(seen[0]).toMatchObject({ auth: 'Bearer test-key-not-secret', model: 'fake-sql-1', user: 'orders per channel?' });
    expect(seen[0]!.system).toContain('retail.orders');
    expect(seen[0]!.system).toContain("'India'");
    // masked columns never have sample values sent to the model
    expect(seen[0]!.system).not.toMatch(/@example\.com/);
  });

  it('the semantic parser stays available as an explicit provider', async () => {
    const { token } = await register(ctx.app, 'admin@acme.io');
    const res = await ctx.app.inject({ method: 'POST', url: '/api/query/ask', headers: bearer(token), payload: { question: 'total revenue', provider: 'semantic' } });
    expect(res.json().provider).toBe('semantic');
    expect(seen).toHaveLength(0);
  });

  it('malicious model output is stopped by the guard', async () => {
    const { token } = await register(ctx.app, 'admin@acme.io');
    for (const sql of ['SELECT 1; DROP TABLE retail.orders', 'WITH x AS (DELETE FROM retail.orders RETURNING 1) SELECT * FROM x', "SELECT set_config('role','postgres',true)", 'SELECT * FROM public.users']) {
      reply = () => ({ content: '```sql\n' + sql + '\n```' });
      const res = await ctx.app.inject({ method: 'POST', url: '/api/query/ask', headers: bearer(token), payload: { question: 'do something bad' } });
      expect(res.statusCode, sql).toBe(400);
      expect(res.json().error.code).toBe('SQL_REJECTED');
    }
  });

  it('maps upstream failures and timeouts to PROVIDER_ERROR', async () => {
    const { token } = await register(ctx.app, 'admin@acme.io');
    reply = () => ({ status: 500 });
    const err = await ctx.app.inject({ method: 'POST', url: '/api/query/ask', headers: bearer(token), payload: { question: 'revenue' } });
    expect(err.statusCode).toBe(502);
    expect(err.json().error).toMatchObject({ code: 'PROVIDER_ERROR', message: 'The language model returned HTTP 500' });
    reply = () => ({ delayMs: 1500, content: '{"sql":"SELECT 1"}' });
    const slow = await ctx.app.inject({ method: 'POST', url: '/api/query/ask', headers: bearer(token), payload: { question: 'revenue' } });
    expect(slow.json().error.message).toMatch(/did not answer in time/);
  });

  it('rejects empty answers', async () => {
    const p = new OpenAICompatibleProvider({ baseUrl: `http://127.0.0.1:${PORT}/v1`, model: 'm', timeoutMs: 1000 });
    reply = () => ({ content: '' });
    const catalog = { schema: 'retail', tables: [], foreignKeys: [], origins: {}, loadedAt: '' };
    await expect(p.translate({ question: 'q', catalog, model: { tables: {}, columns: {}, measures: [], values: {}, defaultEntity: 'x', defaultMeasure: 'y', adjectives: [] }, lexicon: undefined as never, maskedColumns: new Set(), maxRows: 10 })).rejects.toBeInstanceOf(ProviderError);
  });
});
