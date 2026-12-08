import { z } from 'zod';

export const CHART_TYPES = ['kpi', 'line', 'area', 'bar', 'scatter', 'pie', 'table'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export interface ChartField {
  name: string;
  kind: 'number' | 'date' | 'text' | 'boolean' | 'other';
}

export const ChartConfigSchema = z
  .object({
    type: z.enum(CHART_TYPES),
    x: z.string().max(128).optional(),
    y: z.array(z.string().max(128)).max(8).default([]),
    series: z.string().max(128).optional(),
    title: z.string().trim().max(200).optional(),
  })
  .strict();
export type ChartConfig = z.infer<typeof ChartConfigSchema>;

/** Identifier-like numeric columns are labels, not measures. */
const isIdLike = (name: string) => /(^id$|_id$|^id_)/i.test(name);
const MAX_BAR_CATEGORIES = 50;

/**
 * Picks a visualisation from the result shape:
 *  - one row of 1–3 measures            → KPI
 *  - a date column + measure(s)          → line (one series per category if a text column is present)
 *  - a category + measure(s)             → bar (≤ 50 categories)
 *  - two or more measures, no dimension  → scatter
 *  - anything else                        → table
 */
export function chooseChart(fields: ChartField[], rows: unknown[][]): ChartConfig {
  const measures = fields.filter((f) => f.kind === 'number' && !isIdLike(f.name));
  const dates = fields.filter((f) => f.kind === 'date');
  const texts = fields.filter((f) => f.kind === 'text' || f.kind === 'boolean' || (f.kind === 'number' && isIdLike(f.name)));
  const table: ChartConfig = { type: 'table', y: [] };
  if (rows.length === 0 || fields.length === 0) return table;

  if (rows.length === 1 && measures.length >= 1 && measures.length <= 3 && dates.length === 0 && texts.length === 0) {
    return { type: 'kpi', y: measures.map((m) => m.name) };
  }

  const hasIds = fields.some((f) => isIdLike(f.name));
  if (dates.length === 1 && measures.length >= 1 && texts.length <= 1 && !hasIds && rows.length >= 2) {
    const di = fields.indexOf(dates[0]!);
    const ti = texts[0] ? fields.indexOf(texts[0]) : -1;
    const keys = rows.map((r) => `${String(r[di])}|${ti >= 0 ? String(r[ti]) : ''}`);
    // Time series only when each (date, series) pair appears once, i.e. the data is aggregated.
    if (new Set(keys).size === keys.length) {
      if (texts[0]) {
        const seriesCount = new Set(rows.map((r) => r[ti])).size;
        if (seriesCount > 12) return table;
        return { type: 'line', x: dates[0]!.name, y: [measures[0]!.name], series: texts[0].name };
      }
      return { type: 'line', x: dates[0]!.name, y: measures.slice(0, 4).map((m) => m.name) };
    }
    return table;
  }

  if (dates.length === 0 && texts.length === 1 && measures.length >= 1 && rows.length <= MAX_BAR_CATEGORIES) {
    return { type: 'bar', x: texts[0]!.name, y: measures.slice(0, 3).map((m) => m.name) };
  }

  if (dates.length === 0 && texts.length === 0 && measures.length >= 2 && rows.length >= 3) {
    return { type: 'scatter', x: measures[0]!.name, y: [measures[1]!.name] };
  }

  return table;
}

/** Verifies an edited chart config only references result columns. */
export function validateChartAgainst(config: ChartConfig, fields: ChartField[]): string | undefined {
  const names = new Set(fields.map((f) => f.name));
  if (config.type === 'table') return undefined;
  if (config.type !== 'kpi' && (!config.x || !names.has(config.x))) return 'Choose an x-axis column from the result';
  if (!config.y.length) return 'Choose at least one value column';
  const bad = config.y.find((y) => !names.has(y));
  if (bad) return `Column "${bad}" is not in the result`;
  if (config.series && !names.has(config.series)) return `Column "${config.series}" is not in the result`;
  return undefined;
}
