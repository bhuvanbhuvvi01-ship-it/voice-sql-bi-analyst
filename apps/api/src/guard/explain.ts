/** Plain-English, clause-by-clause explanation of any (already guarded) SELECT statement. */
import { toSql, type Expr, type SelectStatement } from 'pgsql-ast-parser';

const fmt = (e: Expr) =>
  toSql
    .expr(e)
    .replace(/\s+/g, ' ')
    .replace(/\(\s*([^()]*?)\s*\)/g, (m, inner: string) => (/^[\w.'"]+$/.test(inner.trim()) ? inner.trim() : m))
    .replace(/ \./g, '.')
    .trim();

function conjuncts(e: Expr): Expr[] {
  return e.type === 'binary' && e.op === 'AND' ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];
}

export function explainAst(ast: SelectStatement, depth = 0): string[] {
  const out: string[] = [];
  const pad = depth ? '↳ ' : '';
  switch (ast.type) {
    case 'with':
      for (const b of ast.bind) {
        out.push(`${pad}Define the temporary result "${b.alias.name}":`);
        out.push(...explainAst(b.statement as SelectStatement, depth + 1));
      }
      out.push(...explainAst(ast.in as SelectStatement, depth));
      return out;
    case 'union':
    case 'union all':
      out.push(`${pad}Combine two queries (${ast.type === 'union' ? 'removing duplicates' : 'keeping duplicates'}):`);
      out.push(...explainAst(ast.left, depth + 1), ...explainAst(ast.right, depth + 1));
      return out;
    case 'select': {
      const from = ast.from ?? [];
      from.forEach((f, i) => {
        const name = f.type === 'table' ? `${f.name.schema ? `${f.name.schema}.` : ''}${f.name.name}` : f.type === 'statement' ? 'a subquery' : 'a function';
        const alias = f.type === 'table' ? f.name.alias : f.type === 'statement' ? f.alias : undefined;
        const label = `${name}${alias ? ` (as ${alias})` : ''}`;
        if (i === 0 || !f.join) out.push(`${pad}Read rows from ${label}.`);
        else {
          const how = f.join.type.replace(' JOIN', '').toLowerCase();
          const on = f.join.on ? ` where ${fmt(f.join.on)}` : f.join.using ? ` using ${f.join.using.map((u) => u.name).join(', ')}` : '';
          out.push(`${pad}${how === 'inner' ? 'Join' : `${how[0]!.toUpperCase()}${how.slice(1)} join`} ${label}${on}.`);
        }
        if (f.type === 'statement') out.push(...explainAst(f.statement, depth + 1));
      });
      if (ast.where) out.push(`${pad}Keep rows where ${conjuncts(ast.where).map(fmt).join(' and ')}.`);
      if (ast.groupBy?.length) out.push(`${pad}Group rows by ${ast.groupBy.map(fmt).join(', ')}.`);
      if (ast.having) out.push(`${pad}Keep only groups where ${fmt(ast.having)}.`);
      const cols = (ast.columns ?? []).map((c) => (c.alias ? `${fmt(c.expr)} as "${c.alias.name}"` : fmt(c.expr)));
      if (cols.length) out.push(`${pad}Return ${ast.distinct === 'distinct' ? 'distinct ' : ''}${cols.join(', ')}.`);
      if (ast.orderBy?.length) out.push(`${pad}Sort by ${ast.orderBy.map((o) => `${fmt(o.by)} ${o.order === 'DESC' ? 'descending' : 'ascending'}`).join(', then ')}.`);
      if (ast.limit?.limit) out.push(`${pad}Return at most ${fmt(ast.limit.limit)} rows${ast.limit.offset ? `, skipping the first ${fmt(ast.limit.offset)}` : ''}.`);
      return out;
    }
    default:
      return out;
  }
}
