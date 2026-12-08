import { describe, expect, it } from 'vitest';
import { chooseChart, validateChartAgainst, type ChartField } from '../src/services/chart.js';
import { maskedColumnsFor, maskValue } from '../src/services/masking.js';
import { formatNumber, summarize } from '../src/services/summary.js';
import { parseModelAnswer } from '../src/nl/providers.js';

const f = (name: string, kind: ChartField['kind']): ChartField => ({ name, kind });

describe('chart selection from result shape', () => {
  it('single value → KPI', () => {
    expect(chooseChart([f('revenue', 'number')], [[1200]])).toEqual({ type: 'kpi', y: ['revenue'] });
  });
  it('time series → line', () => {
    const c = chooseChart([f('month', 'date'), f('revenue', 'number')], [['2025-01-01', 1], ['2025-02-01', 2]]);
    expect(c).toEqual({ type: 'line', x: 'month', y: ['revenue'] });
  });
  it('time series with a category → line with one series per category', () => {
    const rows = [['online', '2025-01-01', 1], ['store', '2025-01-01', 2], ['online', '2025-02-01', 3]];
    expect(chooseChart([f('channel', 'text'), f('month', 'date'), f('revenue', 'number')], rows)).toEqual({ type: 'line', x: 'month', y: ['revenue'], series: 'channel' });
  });
  it('category + measure → bar', () => {
    expect(chooseChart([f('category', 'text'), f('revenue', 'number')], [['A', 1], ['B', 2]])).toEqual({ type: 'bar', x: 'category', y: ['revenue'] });
  });
  it('two measures → scatter', () => {
    expect(chooseChart([f('price', 'number'), f('units', 'number')], [[1, 2], [3, 4], [5, 6]])).toEqual({ type: 'scatter', x: 'price', y: ['units'] });
  });
  it('raw rows, ids and many categories → table', () => {
    const listing = [f('order_id', 'number'), f('order_date', 'date'), f('total_amount', 'number')];
    expect(chooseChart(listing, [[1, '2025-01-01', 5], [2, '2025-01-01', 6]]).type).toBe('table');
    const many = Array.from({ length: 80 }, (_, i) => [`c${i}`, i]);
    expect(chooseChart([f('city', 'text'), f('n', 'number')], many).type).toBe('table');
    expect(chooseChart([f('a', 'text'), f('b', 'text')], [['x', 'y']]).type).toBe('table');
    expect(chooseChart([f('revenue', 'number')], []).type).toBe('table');
  });
  it('validates edited chart configs against the result columns', () => {
    const fields = [f('category', 'text'), f('revenue', 'number')];
    expect(validateChartAgainst({ type: 'bar', x: 'category', y: ['revenue'] }, fields)).toBeUndefined();
    expect(validateChartAgainst({ type: 'bar', x: 'nope', y: ['revenue'] }, fields)).toMatch(/x-axis/);
    expect(validateChartAgainst({ type: 'line', x: 'category', y: ['ghost'] }, fields)).toMatch(/ghost/);
  });
});

describe('PII masking', () => {
  it('masks by strategy', () => {
    expect(maskValue('jane.doe@example.com', 'email')).toBe('j•••@example.com');
    expect(maskValue('+1-555-1234-56', 'partial')).toBe('••••••••4-56');
    expect(maskValue('secret', 'full')).toBe('••••••');
    expect(maskValue('abc', 'hash')).toMatch(/^h_[0-9a-f]{12}$/);
    expect(maskValue(null, 'email')).toBeNull();
  });
  it('applies policies per role', () => {
    const policies = [{ tableName: 'customers', columnName: 'email', strategy: 'email' as const, exemptRoles: ['ADMIN' as const] }];
    expect([...maskedColumnsFor(policies, 'VIEWER').keys()]).toEqual(['customers.email']);
    expect(maskedColumnsFor(policies, 'ADMIN').size).toBe(0);
  });
});

describe('spoken summaries', () => {
  it('formats numbers for speech', () => {
    expect(formatNumber(1_234_567, true)).toBe('$1.2 million');
    expect(formatNumber(45_300)).toBe('45.3 thousand');
    expect(formatNumber(12.5)).toBe('12.5');
  });
  it('describes KPIs, rankings and trends', () => {
    expect(summarize([f('revenue', 'number')], [[1_500_000]], { type: 'kpi', y: ['revenue'] })).toBe('Revenue is $1.5 million.');
    const bar = summarize([f('region', 'text'), f('revenue', 'number')], [['Europe', 300], ['Asia', 100]], { type: 'bar', x: 'region', y: ['revenue'] });
    expect(bar).toMatch(/^Europe leads revenue with \$300 \(75% of the total\), followed by Asia/);
    const line = summarize([f('month', 'date'), f('orders', 'number')], [['2025-01-01', 100], ['2025-02-01', 150]], { type: 'line', x: 'month', y: ['orders'] });
    expect(line).toMatch(/Orders went from 100 in January 2025 to 150 in February 2025, up 50%/);
    expect(summarize([f('x', 'text')], [], { type: 'table', y: [] })).toMatch(/No rows/);
  });
});

describe('LLM answer parsing', () => {
  it('accepts JSON, fenced SQL and raw SQL', () => {
    expect(parseModelAnswer('{"sql":"SELECT 1","explanation":["one"]}')).toEqual({ sql: 'SELECT 1', explanation: ['one'] });
    expect(parseModelAnswer('Here you go:\n```sql\nSELECT 2\n```')).toEqual({ sql: 'SELECT 2', explanation: [] });
    expect(parseModelAnswer('SELECT 3')).toEqual({ sql: 'SELECT 3', explanation: [] });
  });
});
