import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { MASK_STRATEGIES, maskingPolicies, ROLES } from '../db/schema.js';
import { badRequest, conflict, isUniqueViolation, notFound } from '../lib/errors.js';
import { IdParams } from '../lib/validation.js';

const ident = z.string().trim().regex(/^[a-z_][a-z0-9_]{0,62}$/, 'Use a lowercase SQL identifier');
const exemptRoles = z.array(z.enum(ROLES)).max(3).transform((r) => [...new Set(r)]);
const CreateBody = z.object({ tableName: ident, columnName: ident, strategy: z.enum(MASK_STRATEGIES), exemptRoles: exemptRoles.default([]) }).strict();
const UpdateBody = z
  .object({ strategy: z.enum(MASK_STRATEGIES).optional(), exemptRoles: exemptRoles.optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

const routes: FastifyPluginAsync = async (app) => {
  const { db, analyst } = app.ctx;
  const adminOnly = { preHandler: app.requireRole('ADMIN') };

  app.get('/', { preHandler: app.authenticate }, async () => ({
    data: await db.select().from(maskingPolicies).orderBy(asc(maskingPolicies.tableName), asc(maskingPolicies.columnName)),
  }));

  app.post('/', adminOnly, async (req, reply) => {
    const body = CreateBody.parse(req.body);
    const catalog = await analyst.deps.catalog.get();
    const exists = catalog.tables.find((t) => t.name === body.tableName)?.columns.some((c) => c.name === body.columnName);
    if (!exists) throw badRequest(`Column ${body.tableName}.${body.columnName} does not exist in schema ${catalog.schema}`);
    try {
      const [row] = await db.insert(maskingPolicies).values(body).returning();
      analyst.invalidatePolicies();
      return reply.status(201).send({ policy: row });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('That column already has a masking policy');
      throw err;
    }
  });

  app.patch('/:id', adminOnly, async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = UpdateBody.parse(req.body);
    const [row] = await db.update(maskingPolicies).set(body).where(eq(maskingPolicies.id, id)).returning();
    if (!row) throw notFound('Masking policy');
    analyst.invalidatePolicies();
    return { policy: row };
  });

  app.delete('/:id', adminOnly, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const res = await db.delete(maskingPolicies).where(eq(maskingPolicies.id, id)).returning({ id: maskingPolicies.id });
    if (!res.length) throw notFound('Masking policy');
    analyst.invalidatePolicies();
    return reply.status(204).send();
  });
};

export default routes;
