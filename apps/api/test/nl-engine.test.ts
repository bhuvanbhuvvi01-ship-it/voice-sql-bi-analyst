import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NlParseError, translate } from '../src/nl/engine.js';
import { buildLexicon, type Lexicon } from '../src/nl/lexicon.js';
import { RETAIL_MODEL } from '../src/nl/semantic-model.js';
import { canonical, levenshtein, normalize, singular } from '../src/nl/text.js';
import { parsePeriod } from '../src/nl/time.js';
import { introspect, type Catalog } from '../src/services/catalog.js';
import { TEST_DATABASE_URL } from './global-setup.js';

let pool: pg.Pool;
let catalog: Catalog;
let lexicon: Lexicon;
const today = new Date('2026-06-15T12:00:00Z');

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
  catalog = await introspect(pool, 'retail');
  lexicon = buildLexicon(catalog, RETAIL_MODEL);
});
afterAll(async () => {
  await pool.end();
});

const t = (q: string, lex = lexicon) => translate(q, { catalog, model: RETAIL_MODEL, lexicon: lex, today });

describe('text normalisation', () => {
  it('expands numbers, currency, k/m suffixes and keeps ISO dates', () => {
    expect(normalize('Top five products over $1,500 since 2025-03-01')).toEqual(['top', '5', 'products', 'over', '1500', 'since', '2025-03-01']);
    expect(normalize('orders above 2.5k')).toEqual(['orders', 'above', '2500']);
    expect(normalize('twenty five best-selling items')).toEqual(['25', 'best', 'selling', 'items']);
    expect(normalize("customer's e-commerce orders")).toEqual(['customer', 'e', 'commerce', 'orders']);
  });

  it('singularises schema nouns and tolerates transpositions', () => {
    expect(singular('categories')).toBe('category');
    expect(singular('sales')).toBe('sales');
    expect(singular('orders')).toBe('order');
    expect(canonical('Order Items')).toBe('order item');
    expect(levenshtein('reveneu', 'revenue', 1)).toBe(1);
    expect(levenshtein('catagory', 'category', 2)).toBe(1);
  });

  it('parses calendar periods relative to today', () => {
    expect(parsePeriod('march', today)).toMatchObject({ start: '2026-03-01', end: '2026-04-01' });
    expect(parsePeriod('september', today)).toMatchObject({ start: '2025-09-01', end: '2025-10-01' }); // most recent September
    expect(parsePeriod('q4 2025', today)).toMatchObject({ start: '2025-10-01', end: '2026-01-01' });
    expect(parsePeriod('2025', today)).toMatchObject({ start: '2025-01-01', end: '2026-01-01' });
    expect(parsePeriod('2025-02-28', today)).toMatchObject({ start: '2025-02-28', end: '2025-03-01' });
  });
});

describe('semantic parser', () => {
  it('maps measures, grains and time filters', () => {
    const r = t('monthly revenue in 2025');
    expect(r.sql).toContain("DATE_TRUNC('month', o.order_date)::date AS month");
    expect(r.sql).toContain('SUM(o.total_amount)');
    expect(r.sql).toContain("o.order_date >= DATE '2025-01-01'");
    expect(r.interpretation.map((i) => i.kind)).toEqual(expect.arrayContaining(['measure', 'dimension', 'time']));
    expect(r.confidence).toBe(1);
  });

  it('chooses a fan-out safe grain: category revenue is summed from line items, not orders', () => {
    const r = t('revenue by category');
    expect(r.sql).toMatch(/FROM retail\.order_items AS oi/);
    expect(r.sql).not.toContain('o.total_amount');
    expect(r.explanation[0]).toMatch(/double counted/);
  });

  it('joins through the FK graph (orders → customers → regions)', () => {
    const r = t('revenue by region');
    expect(r.sql).toContain('JOIN retail.customers AS c ON c.customer_id = o.customer_id');
    expect(r.sql).toContain('JOIN retail.regions AS r ON r.region_id = c.region_id');
  });

  it('handles comparisons, negation, between and top-N', () => {
    expect(t('orders over 500').sql).toContain('o.total_amount > 500');
    expect(t('orders of at least 250').sql).toContain('o.total_amount >= 250');
    expect(t('revenue excluding cancelled orders').sql).toContain("o.status <> 'cancelled'");
    expect(t('products not in electronics').sql).toContain("<> 'Electronics'");
    expect(t('orders between 100 and 200').sql).toContain('BETWEEN 100 AND 200');
    const top = t('bottom 3 countries by revenue');
    expect(top.sql).toMatch(/ORDER BY revenue ASC/);
    expect(top.sql).toMatch(/LIMIT 3$/);
  });

  it('understands relative dates', () => {
    expect(t('orders in the last 30 days').sql).toContain("CURRENT_DATE - INTERVAL '30 days'");
    expect(t('revenue last month').sql).toContain("date_trunc('month', CURRENT_DATE) - INTERVAL '1 month'");
    expect(t('revenue this quarter').sql).toContain("date_trunc('quarter', CURRENT_DATE)");
    expect(t('revenue year to date').sql).toContain("date_trunc('year', CURRENT_DATE)");
    expect(t('revenue between january 2025 and march 2025').sql).toMatch(/>= DATE '2025-01-01'[\s\S]*< DATE '2025-04-01'/);
  });

  it('uses synonyms from the model and from admins', () => {
    expect(t('turnover by sales channel').sql).toContain('o.channel');
    const custom = buildLexicon(catalog, RETAIL_MODEL, [{ term: 'gizmos', kind: 'value', target: 'categories.name=Electronics' }]);
    expect(t('units sold of gizmos', custom).sql).toContain("= 'Electronics'");
  });

  it('maps value synonyms (UK → United Kingdom, canceled → cancelled)', () => {
    expect(t('customers in the uk').sql).toContain("'United Kingdom'");
    expect(t('canceled orders last week').sql).toContain("'cancelled'");
  });

  it('corrects misheard words and flags them', () => {
    const r = t('revenue buy regoin');
    expect(r.sql).toContain('r.name AS region');
    expect(r.interpretation.some((i) => i.kind === 'note' && /regoin/.test(i.text))).toBe(true);
  });

  it('reports unknown words and lowers confidence', () => {
    const r = t('revenue by month for the flux capacitor');
    expect(r.unmatched).toEqual(expect.arrayContaining(['flux', 'capacitor']));
    expect(r.confidence).toBeLessThan(1);
  });

  it('refuses questions it cannot map, with suggestions', () => {
    expect(() => t('what is the meaning of life')).toThrow(NlParseError);
    try {
      t('tell me a joke');
    } catch (err) {
      expect((err as NlParseError).statusCode).toBe(422);
      expect((err as NlParseError).details).toMatchObject({ suggestions: expect.any(Array) });
    }
  });

  it('escapes quoted user text', () => {
    const r = t(`customers named "O'Brien%"`);
    expect(r.sql).toContain("ILIKE '%O''Brien\\%%'");
  });
});
