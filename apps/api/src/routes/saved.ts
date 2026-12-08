import { desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { savedQuestions, users, type SavedQuestion } from '../db/schema.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { IdParams, question, sqlText } from '../lib/validation.js';
import { ChartConfigSchema } from '../services/chart.js';

const title = z.string().trim().min(1, 'Title is required').max(120);
const CreateBody = z.object({ title, question: question.optional(), sql: sqlText, chart: ChartConfigSchema }).strict();
// Separate update schema: no defaults, every field optional, at least one present.
const UpdateBody = z
  .object({ title: title.optional(), sql: sqlText.optional(), chart: ChartConfigSchema.optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

export function canEdit(req: FastifyRequest, ownerId: string) {
  return req.user.role === 'ADMIN' || req.user.sub === ownerId;
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, analyst, config } = app.ctx;
  const queryLimit = { rateLimit: { max: config.QUERY_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `query:${app.sessionKey(req)}` } };

  const load = async (id: string): Promise<SavedQuestion> => {
    const row = await db.query.savedQuestions.findFirst({ where: eq(savedQuestions.id, id) });
    if (!row) throw notFound('Saved question');
    return row;
  };

  app.get('/', { preHandler: app.authenticate }, async () => {
    const rows = await db
      .select({ q: savedQuestions, ownerName: users.name })
      .from(savedQuestions)
      .innerJoin(users, eq(users.id, savedQuestions.ownerId))
      .orderBy(desc(savedQuestions.updatedAt));
    return { data: rows.map((r) => ({ ...r.q, ownerName: r.ownerName })) };
  });

  app.get('/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = IdParams.parse(req.params);
    return { saved: await load(id) };
  });

  app.post('/', { preHandler: app.requireRole('ANALYST') }, async (req, reply) => {
    const body = CreateBody.parse(req.body);
    // Never store SQL that the guard would refuse.
    await analyst.validate(req.user, body.sql);
    const [row] = await db
      .insert(savedQuestions)
      .values({ ownerId: req.user.sub, title: body.title, question: body.question ?? null, sql: body.sql, chart: body.chart })
      .returning();
    return reply.status(201).send({ saved: row });
  });

  app.patch('/:id', { preHandler: app.requireRole('ANALYST') }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = UpdateBody.parse(req.body);
    const existing = await load(id);
    if (!canEdit(req, existing.ownerId)) throw forbidden('Only the owner or an admin can edit this question');
    if (body.sql) await analyst.validate(req.user, body.sql);
    const [row] = await db
      .update(savedQuestions)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(savedQuestions.id, id))
      .returning();
    return { saved: row };
  });

  app.delete('/:id', { preHandler: app.requireRole('ANALYST') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const existing = await load(id);
    if (!canEdit(req, existing.ownerId)) throw forbidden('Only the owner or an admin can delete this question');
    await db.delete(savedQuestions).where(eq(savedQuestions.id, id));
    return reply.status(204).send();
  });

  app.post('/:id/run', { preHandler: app.authenticate, config: queryLimit }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const saved = await load(id);
    const chart = ChartConfigSchema.safeParse(saved.chart);
    if (!chart.success) throw badRequest('Saved chart configuration is invalid');
    // Runs as the viewer: masking follows the caller's role, not the author's.
    const answer = await analyst.runSql(req.user, saved.sql, { question: saved.question, chart: chart.data, record: false });
    return { saved: { id: saved.id, title: saved.title }, answer };
  });
};

export default routes;
