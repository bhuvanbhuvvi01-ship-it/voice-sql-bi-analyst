import type { AnswerField } from './api';

const CURRENCY = /(revenue|amount|sales|price|cost|profit|value|target|spend|aov)/i;

export const isCurrency = (name: string) => CURRENCY.test(name) && !/^pct_|percent/.test(name);

export function compact(n: number): string {
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function formatCell(field: AnswerField | undefined, v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (field?.kind === 'number' && typeof v === 'number') {
    if (/_id$|^id$/.test(field.name)) return String(v);
    if (/^pct_/.test(field.name)) return `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
    return isCurrency(field.name)
      ? v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
      : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  if (field?.kind === 'date') return formatDate(String(v));
  return String(v);
}

export function formatAxis(name: string, v: unknown): string {
  if (typeof v !== 'number') return String(v);
  if (/^pct_/.test(name)) return `${v}%`;
  return `${isCurrency(name) ? '$' : ''}${compact(v)}`;
}

export function formatDate(v: string): string {
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: v.endsWith('-01') && v.length === 10 ? undefined : 'numeric', timeZone: 'UTC' });
}

export function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const humanize = (s: string) => s.replace(/^pct_/, '% ').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
