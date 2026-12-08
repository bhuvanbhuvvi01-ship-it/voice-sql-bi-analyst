import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { SYNONYM_KINDS, synonyms } from '../db/schema.js';
import { badRequest, conflict, isUniqueViolation, notFound } from '../lib/errors.js';
import { IdParams } from '../lib/validation.js';
import { buildValueIndex, resolveUserSynonym } from '../nl/lexicon.js';
import { canonical } from '../nl/text.js';

const CreateBody = z
  .object({
    term: z.string().trim().toLowerCase().min(2).max(60).regex(/^[a-z0-9][a-z0-9 &'-]*$/, 'Use letters, digits, spaces, & \' -'),
    kind: z.enum(SYNONYM_KINDS),
    target: z.string().trim().min(1).max(200),
  })
  .strict();

const routes: FastifyPluginAsync = async (app) => {
  const { db, analyst } = app.ctx;

  app.get('/', { preHandler: app.authenticate }, async () => ({
    data: await db.select().from(synonyms).orderBy(asc(synonyms.term)),
  }));

  app.post('/', { preHandler: app.requireRole('ADMIN') }, async (req, reply) => {
    const body = CreateBody.parse(req.body);
    if (!canonical(body.term)) throw badRequest('Term must contain words');
    const catalog = await analyst.deps.catalog.get();
    if (!resolveUserSynonym(body, catalog, analyst.model, buildValueIndex(catalog))) {
      throw badRequest(`Target "${body.target}" does not match any ${body.kind} (use table, table.column, table.column=value or a measure key)`);
    }
    try {
      const [row] = await db.insert(synonyms).values(body).returning();
      analyst.invalidateLexicon();
      return reply.status(201).send({ synonym: row });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('That term is already defined');
      throw err;
    }
  });

  app.delete('/:id', { preHandler: app.requireRole('ADMIN') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const res = await db.delete(synonyms).where(eq(synonyms.id, id)).returning({ id: synonyms.id });
    if (!res.length) throw notFound('Synonym');
    analyst.invalidateLexicon();
    return reply.status(204).send();
  });
};

export default routes;
