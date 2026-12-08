/** Extraction of time filters ("in 2025", "last 30 days", "since March") and time grains ("by month"). */

export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** A date bound: an ISO literal or a relative SQL expression evaluated by PostgreSQL. */
export type DateBound = { kind: 'literal'; date: string } | { kind: 'sql'; sql: string };

export interface TimeRange {
  from?: DateBound;
  /** Exclusive upper bound. */
  to?: DateBound;
  label: string;
}

export interface TimeMatch {
  start: number;
  end: number;
}

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7,
  august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const MONTH_NAMES = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const QUARTER_WORDS: Record<string, number> = { q1: 1, q2: 2, q3: 3, q4: 4, first: 1, second: 2, third: 3, fourth: 4, last: 4 };

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d = 1) => `${y}-${pad(m)}-${pad(d)}`;
const lit = (date: string): DateBound => ({ kind: 'literal', date });
const rel = (sql: string): DateBound => ({ kind: 'sql', sql });

function addMonths(y: number, m: number, n: number): [number, number] {
  const idx = y * 12 + (m - 1) + n;
  return [Math.floor(idx / 12), (idx % 12) + 1];
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

interface Period {
  start: string;
  end: string;
  label: string;
}

/** Parses "2025", "march 2025", "march", "2025-03", "2025-03-15", "q1 2025" into a calendar period. */
export function parsePeriod(text: string, today: Date): Period | undefined {
  const t = text.trim();
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    const start = iso(+m[1]!, +m[2]!, +m[3]!);
    return { start, end: addDays(start, 1), label: start };
  }
  if ((m = t.match(/^(\d{4})-(\d{1,2})$/))) {
    const [ey, em] = addMonths(+m[1]!, +m[2]!, 1);
    return { start: iso(+m[1]!, +m[2]!), end: iso(ey, em), label: `${MONTH_NAMES[+m[2]!]} ${m[1]}` };
  }
  if ((m = t.match(/^(\d{4})$/)) && +m[1]! >= 1990 && +m[1]! <= 2100) {
    return { start: iso(+m[1]!, 1), end: iso(+m[1]! + 1, 1), label: m[1]! };
  }
  if ((m = t.match(new RegExp(`^(${MONTH_RE})(?: of)?(?: (\\d{4}))?$`)))) {
    const month = MONTHS[m[1]!]!;
    let year = m[2] ? +m[2] : today.getUTCFullYear();
    if (!m[2] && month > today.getUTCMonth() + 1) year -= 1; // "in March" = the most recent March
    const [ey, em] = addMonths(year, month, 1);
    return { start: iso(year, month), end: iso(ey, em), label: `${MONTH_NAMES[month]} ${year}` };
  }
  if ((m = t.match(/^(q[1-4]|first|second|third|fourth|last)(?: quarter)?(?: of)?(?: (\d{4}))?$/))) {
    if (!m[2] && !m[1]!.startsWith('q')) return undefined;
    const q = QUARTER_WORDS[m[1]!]!;
    const year = m[2] ? +m[2] : today.getUTCFullYear();
    const [ey, em] = addMonths(year, (q - 1) * 3 + 1, 3);
    return { start: iso(year, (q - 1) * 3 + 1), end: iso(ey, em), label: `Q${q} ${year}` };
  }
  return undefined;
}

const PERIOD = `(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{4}-\\d{1,2}|(?:${MONTH_RE})(?: of)?(?: \\d{4})?|(?:q[1-4]|first|second|third|fourth)(?: quarter)?(?: of)?(?: \\d{4})?|\\d{4})`;
const UNIT = '(day|week|month|quarter|year)s?';

interface Rule {
  re: RegExp;
  build: (m: RegExpExecArray, today: Date) => TimeRange | undefined;
}

const unitInterval = (n: number, unit: string) => (unit === 'quarter' ? `${n * 3} months` : `${n} ${unit}${n === 1 ? '' : 's'}`);

const RULES: Rule[] = [
  {
    re: new RegExp(`\\b(?:between|from) (${PERIOD}) (?:and|to|through|until|till) (${PERIOD})\\b`, 'g'),
    build: (m, today) => {
      const a = parsePeriod(m[1]!, today);
      const b = parsePeriod(m[2]!, today);
      if (!a || !b) return undefined;
      return { from: lit(a.start), to: lit(b.end), label: `${a.label} – ${b.label}` };
    },
  },
  {
    re: new RegExp(`\\b(?:in |during |over |for |within )?(?:the )?(?:last|past|previous|prior|trailing) (\\d+) ${UNIT}\\b`, 'g'),
    build: (m) => {
      const n = Math.max(1, Math.min(+m[1]!, 3650));
      return { from: rel(`CURRENT_DATE - INTERVAL '${unitInterval(n, m[2]!)}'`), label: `last ${n} ${m[2]}${n === 1 ? '' : 's'}` };
    },
  },
  {
    re: /\b(?:in |during |for )?(?:the )?(?:last|previous|prior) (week|month|quarter|year)\b/g,
    build: (m) => {
      const u = m[1]!;
      return {
        from: rel(`(date_trunc('${u}', CURRENT_DATE) - INTERVAL '${unitInterval(1, u)}')::date`),
        to: rel(`date_trunc('${u}', CURRENT_DATE)::date`),
        label: `last ${u}`,
      };
    },
  },
  {
    re: /\b(?:in |during |for )?(?:this|the current|current) (week|month|quarter|year)\b|\b(year|month|quarter) to date\b|\b(ytd|mtd|qtd)\b/g,
    build: (m) => {
      const u = m[1] ?? m[2] ?? ({ ytd: 'year', mtd: 'month', qtd: 'quarter' } as Record<string, string>)[m[3]!]!;
      return { from: rel(`date_trunc('${u}', CURRENT_DATE)::date`), label: `this ${u}` };
    },
  },
  { re: /\btoday\b/g, build: () => ({ from: rel('CURRENT_DATE'), to: rel("CURRENT_DATE + INTERVAL '1 day'"), label: 'today' }) },
  {
    re: /\byesterday\b/g,
    build: () => ({ from: rel("CURRENT_DATE - INTERVAL '1 day'"), to: rel('CURRENT_DATE'), label: 'yesterday' }),
  },
  {
    re: new RegExp(`\\b(since|after|from|starting) (${PERIOD})\\b`, 'g'),
    build: (m, today) => {
      const p = parsePeriod(m[2]!, today);
      if (!p) return undefined;
      return m[1] === 'after' ? { from: lit(p.end), label: `after ${p.label}` } : { from: lit(p.start), label: `since ${p.label}` };
    },
  },
  {
    re: new RegExp(`\\b(before|until|till|prior to) (${PERIOD})\\b`, 'g'),
    build: (m, today) => {
      const p = parsePeriod(m[2]!, today);
      return p ? { to: lit(p.start), label: `before ${p.label}` } : undefined;
    },
  },
  {
    // Explicit period with a preposition ("in march", "during q1 2025", "for 2025", "on 2025-03-01")
    re: new RegExp(`\\b(?:in|during|for|of|on|within) (?:the year )?(?:the )?(${PERIOD})\\b`, 'g'),
    build: (m, today) => {
      const p = parsePeriod(m[1]!, today);
      return p ? { from: lit(p.start), to: lit(p.end), label: p.label } : undefined;
    },
  },
  {
    // Bare years / ISO dates / "march 2025" without a preposition ("2025 revenue")
    re: new RegExp(`\\b(\\d{4}-\\d{1,2}-\\d{1,2}|\\d{4}-\\d{1,2}|(?:${MONTH_RE}) \\d{4}|q[1-4] \\d{4}|(?:19|20)\\d{2})\\b`, 'g'),
    build: (m, today) => {
      const p = parsePeriod(m[1]!, today);
      return p ? { from: lit(p.start), to: lit(p.end), label: p.label } : undefined;
    },
  },
];

const GRAIN_RULES: { re: RegExp; grain: (m: RegExpExecArray) => Grain }[] = [
  { re: /\b(?:month over month|month by month|mom)\b/g, grain: () => 'month' },
  { re: /\b(?:year over year|year by year|yoy)\b/g, grain: () => 'year' },
  { re: /\b(?:week over week|wow)\b/g, grain: () => 'week' },
  {
    re: /\b(?:by|per|each|every|which|what|for each|in each|for every|across|in which|on which) (?:the )?(?:calendar )?(day|week|month|quarter|year)s?\b/g,
    grain: (m) => m[1] as Grain,
  },
  {
    re: /\b(daily|weekly|monthly|quarterly|yearly|annually|annual)\b/g,
    grain: (m) => (({ daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year', annually: 'year', annual: 'year' }) as Record<string, Grain>)[m[1]!]!,
  },
  { re: /\b(?:over time|trend|trends|trending|timeline|time series|history|historically|seasonality)\b/g, grain: () => 'month' },
];

export interface TimeExtraction {
  ranges: { range: TimeRange; span: TimeMatch }[];
  grain?: { grain: Grain; span: TimeMatch; explicit: boolean };
}

/**
 * Finds time expressions in normalised text. `claim(start, end)` marks a character span as consumed
 * and returns false when it overlaps an earlier claim.
 */
export function extractTime(text: string, today: Date, claim: (start: number, end: number) => boolean): TimeExtraction {
  const out: TimeExtraction = { ranges: [] };
  for (const rule of GRAIN_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text))) {
      if (out.grain) break;
      if (!claim(m.index, m.index + m[0].length)) continue;
      const explicit = !/over time|trend|timeline|time series|history|historically|seasonality/.test(m[0]);
      out.grain = { grain: rule.grain(m), span: { start: m.index, end: m.index + m[0].length }, explicit };
    }
  }
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text))) {
      const range = rule.build(m, today);
      if (!range) continue;
      if (!claim(m.index, m.index + m[0].length)) continue;
      out.ranges.push({ range, span: { start: m.index, end: m.index + m[0].length } });
    }
  }
  return out;
}

export function boundSql(b: DateBound): string {
  return b.kind === 'literal' ? `DATE '${b.date}'` : b.sql;
}
