import type { ChartConfig, ChartField } from './chart.js';

const CURRENCY = /(revenue|amount|sales|price|cost|profit|value|target|spend|aov)/i;

export function formatNumber(n: number, currency = false): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? 'minus ' : '';
  let body: string;
  if (abs >= 1e9) body = `${trim(abs / 1e9)} billion`;
  else if (abs >= 1e6) body = `${trim(abs / 1e6)} million`;
  else if (abs >= 1e4) body = `${trim(abs / 1e3)} thousand`;
  else body = Number.isInteger(abs) ? abs.toLocaleString('en-US') : abs.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return currency ? `${sign}$${body}` : `${sign}${body}`;
}

function trim(n: number) {
  return n >= 100 ? n.toFixed(0) : n.toFixed(1).replace(/\.0$/, '');
}

const human = (name: string) => name.replace(/^pct_/, 'percent ').replace(/_/g, ' ');

function fmtValue(field: ChartField, v: unknown): string {
  if (v === null || v === undefined) return 'nothing';
  if (field.kind === 'number' && typeof v === 'number') {
    if (/^pct_/.test(field.name)) return `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
    return formatNumber(v, CURRENCY.test(field.name));
  }
  if (field.kind === 'date') {
    const d = new Date(String(v).length === 10 ? `${String(v)}T00:00:00Z` : String(v));
    if (!Number.isNaN(d.getTime())) return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', day: String(v).endsWith('-01') ? undefined : 'numeric', timeZone: 'UTC' });
  }
  return String(v);
}

/** One or two plain sentences describing the result, suitable for speech synthesis. */
export function summarize(fields: ChartField[], rows: unknown[][], chart: ChartConfig, truncated = false): string {
  if (!rows.length) return 'No rows matched that question.';
  const idx = (name?: string) => fields.findIndex((f) => f.name === name);
  const at = (r: unknown[], name?: string) => r[idx(name)];
  const field = (name?: string) => fields[idx(name)]!;

  switch (chart.type) {
    case 'kpi': {
      const parts = chart.y.map((y) => `${human(y)} is ${fmtValue(field(y), at(rows[0]!, y))}`);
      return `${capitalize(parts.join(', and '))}.`;
    }
    case 'bar':
    case 'pie': {
      const y = chart.y[0]!;
      const x = chart.x!;
      const sorted = [...rows].sort((a, b) => Number(at(b, y)) - Number(at(a, y)));
      const top = sorted[0]!;
      if (rows.length === 1) return `${String(at(top, x))} has ${human(y)} of ${fmtValue(field(y), at(top, y))}.`;
      const second = sorted[1]!;
      const total = rows.reduce((s, r) => s + (Number(at(r, y)) || 0), 0);
      const share = total > 0 && !/^avg|^max|^min|^pct/.test(y) ? ` (${Math.round((Number(at(top, y)) / total) * 100)}% of the total)` : '';
      return `${String(at(top, x))} leads ${human(y)} with ${fmtValue(field(y), at(top, y))}${share}, followed by ${String(at(second, x))} at ${fmtValue(field(y), at(second, y))}. ${rows.length} ${human(x)} values in total.`;
    }
    case 'line':
    case 'area': {
      const y = chart.y[0]!;
      const x = chart.x!;
      if (chart.series) {
        const totals = new Map<string, number>();
        for (const r of rows) totals.set(String(at(r, chart.series)), (totals.get(String(at(r, chart.series))) ?? 0) + (Number(at(r, y)) || 0));
        const [best] = [...totals.entries()].sort((a, b) => b[1] - a[1]);
        return `Showing ${human(y)} over time for ${totals.size} ${human(chart.series)} values; ${best![0]} is highest overall with ${fmtValue(field(y), best![1])}.`;
      }
      const first = rows[0]!;
      const last = rows[rows.length - 1]!;
      const peak = rows.reduce((a, b) => (Number(at(b, y)) > Number(at(a, y)) ? b : a));
      const a = Number(at(first, y));
      const b = Number(at(last, y));
      const change = a ? Math.round(((b - a) / Math.abs(a)) * 100) : 0;
      const dir = change > 0 ? `up ${change}%` : change < 0 ? `down ${Math.abs(change)}%` : 'flat';
      return `${capitalize(human(y))} went from ${fmtValue(field(y), a)} in ${fmtValue(field(x), at(first, x))} to ${fmtValue(field(y), b)} in ${fmtValue(field(x), at(last, x))}, ${dir}. The peak was ${fmtValue(field(y), at(peak, y))} in ${fmtValue(field(x), at(peak, x))}.`;
    }
    case 'scatter':
      return `Plotted ${rows.length} points of ${human(chart.y[0]!)} against ${human(chart.x!)}.`;
    default: {
      const n = truncated ? `more than ${rows.length}` : String(rows.length);
      if (rows.length === 1 && fields.length <= 4) {
        return `Found one row: ${fields.map((f, i) => `${human(f.name)} ${fmtValue(f, rows[0]![i])}`).join(', ')}.`;
      }
      return `Found ${n} ${rows.length === 1 ? 'row' : 'rows'}.`;
    }
  }
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
