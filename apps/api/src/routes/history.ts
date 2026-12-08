import { and, count, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { QUERY_STATUSES, queryHistory } from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { IdParams, pagination } from '../lib/validation.js';

const ListQuery = pagination.extend({ status: z.enum(QUERY_STATUSES).optional() }).strict();

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app.ctx;

  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const q = ListQuery.parse(req.query);
    const where = and(eq(queryHistory.userId, req.user.sub), q.status ? eq(queryHistory.status, q.status) : undefined);
    const [rows, totals] = await Promise.all([
      db
        .select()
        .from(queryHistory)
        .where(where)
        .orderBy(desc(queryHistory.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db.select({ total: count() }).from(queryHistory).where(where),
    ]);
    const total = totals[0]?.total ?? 0;
    return { data: rows.map(({ userId: _u, ...r }) => r), page: q.page, pageSize: q.pageSize, total };
  });

  app.delete('/:id', { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const res = await db
      .delete(queryHistory)
      .where(and(eq(queryHistory.id, id), eq(queryHistory.userId, req.user.sub)))
      .returning({ id: queryHistory.id });
    if (!res.length) throw notFound('History entry');
    return reply.status(204).send();
  });

  app.delete('/', { preHandler: app.authenticate }, async (req) => {
    const res = await db.delete(queryHistory).where(eq(queryHistory.userId, req.user.sub)).returning({ id: queryHistory.id });
    return { deleted: res.length };
  });
};

export default routes;
