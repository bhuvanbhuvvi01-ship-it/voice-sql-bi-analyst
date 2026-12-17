import type { Answer, ChartConfig, ChartType } from './api';

export const CHART_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'];

/** Converts array rows into objects keyed by column name. */
export function toRecords(answer: Pick<Answer, 'fields' | 'rows'>): Record<string, unknown>[] {
  return answer.rows.map((r) => Object.fromEntries(answer.fields.map((f, i) => [f.name, r[i]])));
}

/** Pivots long data (x, series, y) into wide records with one key per series value. */
export function pivot(records: Record<string, unknown>[], x: string, series: string, y: string): { data: Record<string, unknown>[]; keys: string[] } {
  const keys: string[] = [];
  const byX = new Map<string, Record<string, unknown>>();
  for (const r of records) {
    const xv = String(r[x]);
    const s = String(r[series]);
    if (!keys.includes(s)) keys.push(s);
    const row = byX.get(xv) ?? { [x]: r[x] };
    row[s] = r[y];
    byX.set(xv, row);
  }
  const data = [...byX.values()].sort((a, b) => String(a[x]).localeCompare(String(b[x])));
  return { data, keys };
}

/** Which chart types make sense for this result, used by the chart editor. */
export function compatibleTypes(answer: Pick<Answer, 'fields' | 'rows'>): ChartType[] {
  const nums = answer.fields.filter((f) => f.kind === 'number').length;
  const types: ChartType[] = ['table'];
  if (!answer.rows.length) return types;
  if (nums >= 1) types.unshift('bar', 'line', 'area');
  if (nums >= 1 && answer.rows.length <= 12) types.push('pie');
  if (nums >= 2) types.push('scatter');
  if (answer.rows.length === 1 && nums >= 1) types.unshift('kpi');
  return [...new Set(types)];
}

/** Fills in sensible axes when the user switches chart type. */
export function adaptConfig(config: ChartConfig, type: ChartType, answer: Pick<Answer, 'fields'>): ChartConfig {
  const nums = answer.fields.filter((f) => f.kind === 'number' && !/_id$/.test(f.name)).map((f) => f.name);
  const dims = answer.fields.filter((f) => f.kind !== 'number' || /_id$/.test(f.name)).map((f) => f.name);
  const next: ChartConfig = { ...config, type };
  if (type === 'kpi') return { type, y: config.y.length ? config.y : nums.slice(0, 3), title: config.title };
  if (type === 'table') return { type, y: [], title: config.title };
  if (type === 'scatter') return { type, x: nums[0], y: nums.slice(1, 2), title: config.title };
  next.x = config.x && answer.fields.some((f) => f.name === config.x) ? config.x : (dims[0] ?? answer.fields[0]?.name);
  next.y = config.y.filter((y) => nums.includes(y));
  if (!next.y.length) next.y = nums.slice(0, 1);
  if (type === 'pie') {
    next.y = next.y.slice(0, 1);
    delete next.series;
  }
  return next;
}
