import type { FastifyPluginAsync } from 'fastify';

const routes: FastifyPluginAsync = async (app) => {
  const { analyst } = app.ctx;

  const describe = async (role: Parameters<typeof analyst.maskedFor>[0]) => {
    const catalog = await analyst.deps.catalog.get();
    const masked = await analyst.maskedFor(role);
    const policies = await analyst.getPolicies();
    const policyFor = (t: string, c: string) => policies.find((p) => p.tableName === t && p.columnName === c);
    return {
      schema: catalog.schema,
      loadedAt: catalog.loadedAt,
      foreignKeys: catalog.foreignKeys,
      tables: catalog.tables.map((t) => ({
        name: t.name,
        rowCount: t.rowCount,
        synonyms: analyst.model.tables[t.name]?.synonyms ?? [],
        columns: t.columns.map((c) => {
          const policy = policyFor(t.name, c.name);
          return {
            name: c.name,
            dataType: c.dataType,
            kind: c.kind,
            isPrimaryKey: c.isPrimaryKey,
            references: c.references ?? null,
            sampleValues: policy ? [] : c.sampleValues.slice(0, 30),
            sampleCount: policy ? 0 : c.sampleValues.length,
            policy: policy ? { strategy: policy.strategy, maskedForYou: masked.has(`${t.name}.${c.name}`) } : null,
            synonyms: analyst.model.columns[`${t.name}.${c.name}`] ?? [],
          };
        }),
      })),
      measures: analyst.model.measures.map((m) => ({ key: m.key, alias: m.alias, agg: m.agg, synonyms: m.synonyms, grains: m.alternatives.map((a) => a.table) })),
    };
  };

  app.get('/', { preHandler: app.authenticate }, async (req) => describe(req.user.role));

  app.post('/refresh', { preHandler: app.requireRole('ADMIN') }, async (req) => {
    await analyst.refreshCatalog();
    return describe(req.user.role);
  });
};

export default routes;
