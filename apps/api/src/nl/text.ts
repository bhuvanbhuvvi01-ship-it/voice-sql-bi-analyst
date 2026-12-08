/** Text normalisation shared by the lexicon and the parser. */

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, dozen: 12,
};

const IRREGULAR: Record<string, string> = {
  people: 'people', sales: 'sales', series: 'series', status: 'status', analysis: 'analysis', business: 'business',
  categories: 'category', countries: 'country', cities: 'city', quantities: 'quantity', territories: 'territory',
  geographies: 'geography', news: 'news', gmv: 'gmv', aov: 'aov', plus: 'plus', bonus: 'bonus', canvas: 'canvas',
  this: 'this', is: 'is', was: 'was', has: 'has', does: 'does', us: 'us', uas: 'uas', its: 'its', less: 'less',
  units: 'unit', goods: 'goods', always: 'always', across: 'across', analytics: 'analytics', ytd: 'ytd',
};

/** Very small English singulariser, good enough for schema nouns. */
export function singular(word: string): string {
  if (IRREGULAR[word]) return IRREGULAR[word];
  if (word.length <= 3 || /\d/.test(word)) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is|os)$/.test(word)) return word;
  if (/(ches|shes|xes|sses|zes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s')) return word.slice(0, -1);
  return word;
}

/**
 * Lowercases, strips punctuation (keeping ISO dates, decimals and comparison operators), expands
 * number words / 5k / 1.2m and possessives. Returns space-separated tokens.
 */
export function normalize(input: string): string[] {
  let s = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’‛`]/g, "'")
    .replace(/'s\b/g, '')
    .replace(/'/g, '')
    .replace(/&/g, ' and ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/[$€£₹]\s*/g, ' ')
    .replace(/(\d+(?:\.\d+)?)\s*(k|thousand)\b/g, (_, n: string) => String(Math.round(Number(n) * 1000)))
    .replace(/(\d+(?:\.\d+)?)\s*(m|mn|million)\b/g, (_, n: string) => String(Math.round(Number(n) * 1_000_000)))
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
    // keep 2025-03-01 intact, split other hyphenated words ("best-selling", "e-commerce")
    .replace(/(\d{4})-(\d{1,2})-(\d{1,2})/g, '$1_$2_$3')
    .replace(/(\d{4})-(\d{1,2})\b/g, '$1_$2')
    .replace(/-/g, ' ')
    .replace(/>=/g, ' gte ')
    .replace(/<=/g, ' lte ')
    .replace(/>/g, ' gt ')
    .replace(/</g, ' lt ')
    .replace(/=/g, ' eq ')
    .replace(/[^a-z0-9_.\s]/g, ' ')
    .replace(/\.(?!\d)/g, ' ');
  s = s.replace(/(\d{4})_(\d{1,2})_(\d{1,2})/g, '$1-$2-$3').replace(/(\d{4})_(\d{1,2})\b/g, '$1-$2');
  const raw = s.split(/\s+/).filter(Boolean);
  // number words: "twenty five" -> 25, "a dozen" -> 12
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i]!;
    if (w in NUMBER_WORDS && !(w === 'one' && out.at(-1) === 'which')) {
      let n = NUMBER_WORDS[w]!;
      const nextWord = raw[i + 1];
      if (n >= 20 && n < 100 && nextWord && nextWord in NUMBER_WORDS && NUMBER_WORDS[nextWord]! < 10) {
        n += NUMBER_WORDS[nextWord]!;
        i++;
      }
      if (out.at(-1) === 'a' && (w === 'dozen' || w === 'hundred')) out.pop();
      out.push(String(n));
      continue;
    }
    out.push(w);
  }
  return out;
}

/** Canonical form of a phrase for lexicon lookups: normalised + singular tokens. */
export function canonical(phrase: string): string {
  return normalize(phrase).map(singular).join(' ');
}

/** Optimal-string-alignment distance (Levenshtein + adjacent transpositions), capped at max + 1. */
export function levenshtein(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

export const STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'in', 'on', 'at', 'to', 'from', 'with', 'and', 'or', 'is', 'are', 'was', 'were', 'be', 'been',
  'do', 'does', 'did', 'we', 'our', 'us', 'i', 'me', 'my', 'you', 'your', 'show', 'give', 'get', 'tell', 'list', 'display',
  'what', 'which', 'who', 'whose', 'how', 'much', 'many', 'please', 'can', 'could', 'would', 'there', 'that', 'this', 'these', 'those',
  'it', 'its', 'have', 'has', 'had', 'all', 'every', 'each', 'per', 'by', 'as', 'than', 'about', 'some', 'any', 'into', 'over',
  'where', 'when', 'whom', 'they', 'their', 'them', 'so', 'far', 'up', 'out', 'did', 'make', 'made', 'kind', 'type', 'number',
  'total', 'count', 'find', 'let', 'see', 'know', 'want', 'need', 'like', 'just', 'currently', 'overall', 'value', 'values',
  'data', 'breakdown', 'broken', 'down', 'split', 'grouped', 'group', 'across', 'compare', 'comparison', 'versus', 'vs',
  'whats', 'hey', 'ok', 'okay', 'now', 'then', 'also', 'only', 'ever', 'most', 'least', 'top', 'bottom', 'highest', 'lowest',
  'distribution', 'trend', 'over', 'time', 'happen', 'happened', 'come', 'came', 'between', 'during', 'since', 'record', 'records',
  'row', 'rows', 'detail', 'details', 'information', 'info', 'everything', 'placed', 'place', 'generated', 'generate', 'brought',
  'bring', 'contribute', 'contributed', 'stand', 'stands', 'look', 'looks', 'doing', 'perform', 'performed', 'performing', 'performance',
]);
