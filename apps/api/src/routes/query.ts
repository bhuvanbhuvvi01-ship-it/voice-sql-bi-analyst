import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { question, sqlText } from '../lib/validation.js';
import { ChartConfigSchema } from '../services/chart.js';

const AskBody = z.object({ question, provider: z.string().max(32).optional() }).strict();
const RunBody = z.object({ sql: sqlText, question: question.optional(), chart: ChartConfigSchema.optional() }).strict();
const ValidateBody = z.object({ sql: sqlText }).strict();

export const SUGGESTIONS = [
  'Total revenue by month in 2025',
  'Top 5 products by revenue',
  'Revenue by category last 90 days',
  'How many customers are in India?',
  'Which region has the highest revenue this year?',
  'Average order value by channel',
  'What percentage of orders were cancelled?',
  'Customers with more than 20 orders',
  'Weekly orders in the last 8 weeks',
  'Revenue on mobile vs online by month',
  'Show customers in Germany',
  'Profit by category in 2025',
];

const routes: FastifyPluginAsync = async (app) => {
  const { analyst, config } = app.ctx;
  // Query execution is the expensive path: a per-user budget on top of the global limit.
  const queryLimit = { group: 'query' as const, rateLimit: { max: config.QUERY_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute', keyGenerator: (req: Parameters<typeof app.sessionKey>[0]) => `query:${app.sessionKey(req)}` } };

  app.post('/ask', { preHandler: app.authenticate, config: queryLimit }, async (req) => {
    const body = AskBody.parse(req.body);
    return analyst.ask(req.user, body.question, body.provider);
  });

  app.post('/run', { preHandler: app.requireRole('ANALYST'), config: queryLimit }, async (req) => {
    const body = RunBody.parse(req.body);
    return analyst.runSql(req.user, body.sql, { question: body.question ?? null, chart: body.chart });
  });

  app.post('/validate', { preHandler: app.requireRole('ANALYST'), config: queryLimit }, async (req) => {
    const body = ValidateBody.parse(req.body);
    return { ok: true, ...(await analyst.validate(req.user, body.sql)) };
  });

  app.get('/suggestions', { preHandler: app.authenticate }, async () => ({
    suggestions: SUGGESTIONS,
    providers: analyst.providerNames(),
    defaultProvider: analyst.defaultProvider,
    maxRows: config.MAX_RESULT_ROWS,
    statementTimeoutMs: config.STATEMENT_TIMEOUT_MS,
  }));
};

export default routes;
