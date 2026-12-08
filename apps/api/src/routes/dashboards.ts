import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { dashboardItems, dashboards, ITEM_WIDTHS, savedQuestions, users, type Dashboard } from '../db/schema.js';
import { conflict, forbidden, isUniqueViolation, notFound } from '../lib/errors.js';
import { IdParams } from '../lib/validation.js';
import { canEdit } from './saved.js';

const name = z.string().trim().min(1, 'Name is required').max(120);
const description = z.string().trim().max(500);
const CreateBody = z.object({ name, description: description.default('') }).strict();
const UpdateBody = z
  .object({ name: name.optional(), description: description.optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
const AddItemBody = z.object({ savedQuestionId: z.string().uuid(), width: z.enum(ITEM_WIDTHS).default('half') }).strict();
const UpdateItemBody = z
  .object({ width: z.enum(ITEM_WIDTHS).optional(), position: z.number().int().min(0).max(1000).optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
const ItemParams = z.object({ id: z.string().uuid(), itemId: z.string().uuid() });

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app.ctx;

  const load = async (id: string): Promise<Dashboard> => {
    const row = await db.query.dashboards.findFirst({ where: eq(dashboards.id, id) });
    if (!row) throw notFound('Dashboard');
    return row;
  };

  app.get('/', { preHandler: app.authenticate }, async () => {
    const rows = await db
      .select({ d: dashboards, ownerName: users.name, items: count(dashboardItems.id) })
      .from(dashboards)
      .innerJoin(users, eq(users.id, dashboards.ownerId))
      .leftJoin(dashboardItems, eq(dashboardItems.dashboardId, dashboards.id))
      .groupBy(dashboards.id, users.name)
      .orderBy(desc(dashboards.updatedAt));
    return { data: rows.map((r) => ({ ...r.d, ownerName: r.ownerName, itemCount: Number(r.items) })) };
  });

  app.get('/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const dashboard = await load(id);
    const items = await db
      .select({
        id: dashboardItems.id,
        position: dashboardItems.position,
        width: dashboardItems.width,
        saved: { id: savedQuestions.id, title: savedQuestions.title, question: savedQuestions.question, sql: savedQuestions.sql, chart: savedQuestions.chart },
      })
      .from(dashboardItems)
      .innerJoin(savedQuestions, eq(savedQuestions.id, dashboardItems.savedQuestionId))
      .where(eq(dashboardItems.dashboardId, id))
      .orderBy(asc(dashboardItems.position), asc(savedQuestions.title));
    return { dashboard, items };
  });

  app.post('/', { preHandler: app.requireRole('ANALYST') }, async (req, reply) => {
    const body = CreateBody.parse(req.body);
    const [row] = await db.insert(dashboards).values({ ownerId: req.user.sub, ...body }).returning();
    return reply.status(201).send({ dashboard: row });
  });

  app.patch('/:id', { preHandler: app.requireRole('ANALYST') }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = UpdateBody.parse(req.body);
    const d = await load(id);
    if (!canEdit(req, d.ownerId)) throw forbidden('Only the owner or an admin can edit this dashboard');
    const [row] = await db.update(dashboards).set({ ...body, updatedAt: new Date() }).where(eq(dashboards.id, id)).returning();
    return { dashboard: row };
  });

  app.delete('/:id', { preHandler: app.requireRole('ANALYST') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const d = await load(id);
    if (!canEdit(req, d.ownerId)) throw forbidden('Only the owner or an admin can delete this dashboard');
    await db.delete(dashboards).where(eq(dashboards.id, id));
    return reply.status(204).send();
  });

  app.post('/:id/items', { preHandler: app.requireRole('ANALYST') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const body = AddItemBody.parse(req.body);
    const d = await load(id);
    if (!canEdit(req, d.ownerId)) throw forbidden('Only the owner or an admin can change this dashboard');
    const saved = await db.query.savedQuestions.findFirst({ where: eq(savedQuestions.id, body.savedQuestionId) });
    if (!saved) throw notFound('Saved question');
    try {
      const [row] = await db
        .insert(dashboardItems)
        .values({
          dashboardId: id,
          savedQuestionId: body.savedQuestionId,
          width: body.width,
          position: sql`(SELECT COALESCE(MAX(${sql.raw('position')}) + 1, 0) FROM ${dashboardItems} WHERE ${sql.raw('dashboard_id')} = ${id})`,
        })
        .returning();
      await db.update(dashboards).set({ updatedAt: new Date() }).where(eq(dashboards.id, id));
      return reply.status(201).send({ item: row });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('That question is already on this dashboard');
      throw err;
    }
  });

  app.patch('/:id/items/:itemId', { preHandler: app.requireRole('ANALYST') }, async (req) => {
    const { id, itemId } = ItemParams.parse(req.params);
    const body = UpdateItemBody.parse(req.body);
    const d = await load(id);
    if (!canEdit(req, d.ownerId)) throw forbidden('Only the owner or an admin can change this dashboard');
    const [row] = await db
      .update(dashboardItems)
      .set(body)
      .where(and(eq(dashboardItems.id, itemId), eq(dashboardItems.dashboardId, id)))
      .returning();
    if (!row) throw notFound('Dashboard item');
    return { item: row };
  });

  app.delete('/:id/items/:itemId', { preHandler: app.requireRole('ANALYST') }, async (req, reply) => {
    const { id, itemId } = ItemParams.parse(req.params);
    const d = await load(id);
    if (!canEdit(req, d.ownerId)) throw forbidden('Only the owner or an admin can change this dashboard');
    const res = await db
      .delete(dashboardItems)
      .where(and(eq(dashboardItems.id, itemId), eq(dashboardItems.dashboardId, id)))
      .returning({ id: dashboardItems.id });
    if (!res.length) throw notFound('Dashboard item');
    return reply.status(204).send();
  });
};

export default routes;
