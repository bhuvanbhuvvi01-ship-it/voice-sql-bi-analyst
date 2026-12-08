/**
 * Deterministic generator for the demo retail dataset: 5 regions, 24 countries, ~1.5k customers,
 * 48 products in 6 categories, ~16k orders with line items over the last 24 months (growth,
 * yearly seasonality, weekday effects, channel mix shifting to mobile) and monthly regional targets.
 * Dates are relative to "today" so "last 30 days" always has data.
 */
import type pg from 'pg';

const REGIONS: Record<string, Record<string, string[]>> = {
  'North America': {
    'United States': ['New York', 'San Francisco', 'Chicago', 'Austin', 'Seattle'],
    Canada: ['Toronto', 'Vancouver', 'Montreal'],
    Mexico: ['Mexico City', 'Guadalajara'],
  },
  Europe: {
    'United Kingdom': ['London', 'Manchester', 'Edinburgh'],
    Germany: ['Berlin', 'Munich', 'Hamburg'],
    France: ['Paris', 'Lyon'],
    Spain: ['Madrid', 'Barcelona'],
    Italy: ['Rome', 'Milan'],
    Netherlands: ['Amsterdam', 'Rotterdam'],
  },
  'Asia Pacific': {
    India: ['Mumbai', 'Bengaluru', 'Delhi', 'Hyderabad'],
    Japan: ['Tokyo', 'Osaka'],
    Australia: ['Sydney', 'Melbourne'],
    Singapore: ['Singapore'],
    'South Korea': ['Seoul', 'Busan'],
  },
  'Latin America': {
    Brazil: ['Sao Paulo', 'Rio de Janeiro'],
    Argentina: ['Buenos Aires', 'Cordoba'],
    Chile: ['Santiago'],
    Colombia: ['Bogota', 'Medellin'],
  },
  'Middle East & Africa': {
    'United Arab Emirates': ['Dubai', 'Abu Dhabi'],
    'South Africa': ['Cape Town', 'Johannesburg'],
    Nigeria: ['Lagos'],
    Egypt: ['Cairo'],
  },
};
/** Share of customers per region. */
const REGION_WEIGHT: Record<string, number> = {
  'North America': 0.34,
  Europe: 0.28,
  'Asia Pacific': 0.22,
  'Latin America': 0.09,
  'Middle East & Africa': 0.07,
};

const CATALOG: Record<string, [string, number][]> = {
  Electronics: [
    ['Wireless Earbuds Pro', 129], ['Noise Cancelling Headphones', 249], ['Smart Watch Series 5', 299], ['4K Action Camera', 189],
    ['Bluetooth Speaker Mini', 49], ['USB-C Charging Hub', 39], ['Mechanical Keyboard', 119], ['Portable SSD 1TB', 99],
  ],
  'Home & Kitchen': [
    ['Espresso Machine', 349], ['Air Fryer XL', 129], ['Chef Knife Set', 89], ['Cast Iron Skillet', 45],
    ['Robot Vacuum', 279], ['Ceramic Dinnerware Set', 75], ['Electric Kettle', 39], ['Smart LED Bulb Pack', 29],
  ],
  Clothing: [
    ['Merino Wool Sweater', 89], ['Waterproof Rain Jacket', 129], ['Organic Cotton Tee', 25], ['Slim Fit Chinos', 59],
    ['Running Shorts', 32], ['Leather Belt', 45], ['Wool Beanie', 22], ['Denim Jacket', 98],
  ],
  'Sports & Outdoors': [
    ['Yoga Mat Pro', 59], ['Adjustable Dumbbells', 199], ['Trail Running Shoes', 139], ['Camping Tent 2P', 179],
    ['Insulated Water Bottle', 29], ['Cycling Helmet', 79], ['Resistance Band Set', 24], ['Hiking Backpack 40L', 119],
  ],
  Books: [
    ['The Data Detective', 18], ['SQL Pocket Guide', 24], ['Designing Data Apps', 42], ['Statistics for Humans', 35],
    ['The Startup Playbook', 22], ['Cooking for Engineers', 29], ['Mindful Productivity', 16], ['History of Computing', 38],
  ],
  Beauty: [
    ['Vitamin C Serum', 34], ['Hydrating Face Cream', 28], ['Mineral Sunscreen SPF50', 19], ['Bamboo Hair Brush', 15],
    ['Aromatherapy Diffuser', 45], ['Natural Lip Balm Set', 12], ['Clay Face Mask', 22], ['Argan Hair Oil', 26],
  ],
};

const FIRST = ['Aarav', 'Olivia', 'Liam', 'Emma', 'Noah', 'Ava', 'Mateo', 'Sofia', 'Lucas', 'Mia', 'Hiro', 'Yuki', 'Priya', 'Arjun', 'Chloe', 'Ethan',
  'Isabella', 'Diego', 'Fatima', 'Omar', 'Zara', 'Leon', 'Hannah', 'Felix', 'Amara', 'Kwame', 'Elena', 'Marco', 'Ananya', 'Ravi', 'Grace', 'Jack',
  'Lea', 'Tom', 'Nina', 'Samuel', 'Aisha', 'Ben', 'Carmen', 'David', 'Ines', 'Jonas', 'Kenji', 'Laura', 'Min-jun', 'Nora', 'Pablo', 'Sara'];
const LAST = ['Smith', 'Garcia', 'Mueller', 'Rossi', 'Tanaka', 'Sharma', 'Patel', 'Silva', 'Kim', 'Nguyen', 'Martin', 'Brown', 'Lopez', 'Dubois',
  'Jansen', 'Okafor', 'Haddad', 'Khan', 'Wilson', 'Costa', 'Novak', 'Ivanova', 'Fischer', 'Moreau', 'Suzuki', 'Reddy', 'Mensah', 'Torres', 'Berg', 'Ali'];
const SEGMENTS: [string, number][] = [['Consumer', 0.62], ['Small Business', 0.24], ['Corporate', 0.14]];
const DISCOUNTS: [number, number][] = [[0, 0.68], [0.05, 0.12], [0.1, 0.1], [0.15, 0.06], [0.2, 0.04]];

export interface RetailCounts {
  regions: number;
  customers: number;
  categories: number;
  products: number;
  orders: number;
  orderItems: number;
  salesTargets: number;
}

function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function seedRetail(client: pg.PoolClient | pg.Client, opts: { today?: Date; scale?: number; seed?: number } = {}): Promise<RetailCounts> {
  const rand = prng(opts.seed ?? 20251207);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const weighted = <T>(xs: readonly [T, number][]): T => {
    let r = rand();
    for (const [x, w] of xs) if ((r -= w) <= 0) return x;
    return xs[xs.length - 1]![0];
  };
  const scale = opts.scale ?? 1;
  const today = opts.today ?? new Date();
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 24, 1));
  const DAY = 86_400_000;
  const days = Math.round((end.getTime() - start.getTime()) / DAY) + 1;

  // ---- regions, categories, products ----
  const regionNames = Object.keys(REGIONS);
  await insert(client, 'regions', ['region_id', 'name'], regionNames.map((n, i) => [i + 1, n]));
  const categoryNames = Object.keys(CATALOG);
  await insert(client, 'categories', ['category_id', 'name'], categoryNames.map((n, i) => [i + 1, n]));
  const products: { id: number; price: number; popularity: number; category: number }[] = [];
  const productRows: unknown[][] = [];
  categoryNames.forEach((cat, ci) => {
    CATALOG[cat]!.forEach(([name, price], pi) => {
      const id = products.length + 1;
      const unit = price - 0.01;
      const cost = Math.round(unit * (0.45 + rand() * 0.25) * 100) / 100;
      products.push({ id, price: unit, popularity: 0.4 + rand() * 1.6 + (price < 50 ? 0.8 : 0), category: ci + 1 });
      productRows.push([id, `${cat.slice(0, 3).toUpperCase().replace(/[^A-Z]/g, 'X')}-${String(pi + 1).padStart(3, '0')}`, name, ci + 1, unit.toFixed(2), cost.toFixed(2)]);
    });
  });
  await insert(client, 'products', ['product_id', 'sku', 'name', 'category_id', 'unit_price', 'cost'], productRows);
  const popTotal = products.reduce((s, p) => s + p.popularity, 0);
  const productWeights = products.map((p) => [p, p.popularity / popTotal] as [typeof p, number]);

  // ---- customers ----
  const nCustomers = Math.round(1500 * scale);
  const customers: { id: number; signup: number; region: number; activity: number }[] = [];
  const customerRows: unknown[][] = [];
  const regionPairs = regionNames.map((r, i) => [i, REGION_WEIGHT[r]!] as [number, number]);
  for (let i = 1; i <= nCustomers; i++) {
    const ri = weighted(regionPairs);
    const countries = Object.entries(REGIONS[regionNames[ri]!]!);
    const [country, cities] = countries[Math.min(countries.length - 1, Math.floor(rand() ** 1.6 * countries.length))]!;
    const first = pick(FIRST);
    const last = pick(LAST);
    // A third of customers predate the dataset; the rest sign up steadily (accelerating).
    const signupDay = rand() < 0.3 ? -Math.floor(rand() * 365) : Math.floor(Math.sqrt(rand()) * (days - 1));
    const signup = start.getTime() + signupDay * DAY;
    customers.push({ id: i, signup, region: ri + 1, activity: 0.3 + rand() ** 2 * 3 });
    customerRows.push([
      i,
      `${first} ${last}`,
      `${first.toLowerCase().replace(/[^a-z]/g, '')}.${last.toLowerCase()}${i}@example.com`,
      `+1-555-${String(1000 + ((i * 7919) % 9000)).padStart(4, '0')}-${String((i * 31) % 100).padStart(2, '0')}`,
      pick(cities),
      country,
      ri + 1,
      weighted(SEGMENTS),
      iso(new Date(signup)),
    ]);
  }
  await insert(client, 'customers', ['customer_id', 'full_name', 'email', 'phone', 'city', 'country', 'region_id', 'segment', 'signup_date'], customerRows);
  customers.sort((a, b) => a.signup - b.signup);

  // ---- orders & items ----
  const orderRows: unknown[][] = [];
  const itemRows: unknown[][] = [];
  const regionMonthRevenue = new Map<string, number>();
  let orderId = 0;
  let itemId = 0;
  for (let d = 0; d < days; d++) {
    const date = new Date(start.getTime() + d * DAY);
    const month = date.getUTCMonth();
    const growth = 1 + d / days; // doubles over two years
    const season = 1 + 0.55 * Math.exp(-((month - 10.6) ** 2) / 1.2) + 0.12 * Math.sin(((month + 2) / 12) * 2 * Math.PI);
    const weekday = [1.25, 0.85, 0.9, 0.92, 0.98, 1.1, 1.3][date.getUTCDay()]!;
    const expected = 13 * scale * growth * season * weekday;
    const n = Math.max(0, Math.round(expected + (rand() - 0.5) * Math.sqrt(expected) * 2));
    // customers signed up by this date
    let hi = customers.length;
    while (hi > 0 && customers[hi - 1]!.signup > date.getTime()) hi--;
    if (hi === 0) continue;
    const ageDays = days - 1 - d;
    for (let k = 0; k < n; k++) {
      // activity-weighted customer choice (a few loyal heavy buyers)
      let c = customers[Math.floor(rand() * hi)]!;
      const alt = customers[Math.floor(rand() * hi)]!;
      if (alt.activity > c.activity) c = alt;
      orderId++;
      const mobileShare = 0.15 + 0.2 * (d / days);
      const channel = weighted([['online', 0.62 - mobileShare / 2], ['mobile', mobileShare], ['store', 0.38 - mobileShare / 2]]);
      const r = rand();
      const status = ageDays < 10 && r < 0.6 ? 'shipped' : r < 0.06 ? 'cancelled' : r < 0.1 ? 'returned' : 'completed';
      const lines = 1 + Math.floor(rand() ** 1.8 * 4);
      let total = 0;
      const used = new Set<number>();
      for (let l = 0; l < lines; l++) {
        const p = weighted(productWeights);
        if (used.has(p.id)) continue;
        used.add(p.id);
        const qty = 1 + Math.floor(rand() ** 2.5 * (p.price < 40 ? 5 : 3));
        const discount = weighted(DISCOUNTS);
        const line = Math.round(qty * p.price * (1 - discount) * 100) / 100;
        total += line;
        itemId++;
        itemRows.push([itemId, orderId, p.id, qty, p.price.toFixed(2), discount.toFixed(2)]);
      }
      total = Math.round(total * 100) / 100;
      orderRows.push([orderId, c.id, iso(date), status, channel, total.toFixed(2)]);
      const key = `${c.region}|${iso(date).slice(0, 7)}`;
      regionMonthRevenue.set(key, (regionMonthRevenue.get(key) ?? 0) + total);
    }
  }
  await insert(client, 'orders', ['order_id', 'customer_id', 'order_date', 'status', 'channel', 'total_amount'], orderRows);
  await insert(client, 'order_items', ['order_item_id', 'order_id', 'product_id', 'quantity', 'unit_price', 'discount'], itemRows);

  // ---- monthly targets per region (set a little above/below what was achieved) ----
  const targetRows: unknown[][] = [];
  let targetId = 0;
  for (let m = 0; m < 25; m++) {
    const monthStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + m, 1));
    if (monthStart > end) break;
    for (let r = 1; r <= regionNames.length; r++) {
      const actual = regionMonthRevenue.get(`${r}|${iso(monthStart).slice(0, 7)}`) ?? 0;
      const target = Math.max(1000, Math.round((actual * (0.9 + rand() * 0.25)) / 1000) * 1000);
      targetRows.push([++targetId, r, iso(monthStart), target.toFixed(2)]);
    }
  }
  await insert(client, 'sales_targets', ['target_id', 'region_id', 'month', 'target_amount'], targetRows);

  // keep serial sequences in step with explicit ids
  for (const [table, col] of [['regions', 'region_id'], ['categories', 'category_id'], ['products', 'product_id'], ['customers', 'customer_id'], ['orders', 'order_id'], ['order_items', 'order_item_id'], ['sales_targets', 'target_id']] as const) {
    await client.query(`SELECT setval(pg_get_serial_sequence('retail.${table}', '${col}'), (SELECT COALESCE(MAX(${col}), 1) FROM retail.${table}))`);
  }
  await client.query('ANALYZE retail.orders, retail.order_items, retail.customers, retail.products');
  return {
    regions: regionNames.length,
    customers: nCustomers,
    categories: categoryNames.length,
    products: products.length,
    orders: orderRows.length,
    orderItems: itemRows.length,
    salesTargets: targetRows.length,
  };
}

async function insert(client: pg.PoolClient | pg.Client, table: string, columns: string[], rows: unknown[][]) {
  const batch = Math.max(1, Math.floor(60_000 / columns.length));
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => `$${params.push(v)}`).join(', ')})`);
    await client.query(`INSERT INTO retail.${table} (${columns.join(', ')}) VALUES ${values.join(', ')}`, params);
  }
}

export const RETAIL_TABLES = ['order_items', 'orders', 'sales_targets', 'customers', 'products', 'categories', 'regions'];

export async function retailHasData(client: pg.PoolClient | pg.Client): Promise<boolean> {
  const res = await client.query<{ n: string }>('SELECT count(*)::text AS n FROM retail.orders');
  return Number(res.rows[0]?.n ?? 0) > 0;
}

export async function resetRetail(client: pg.PoolClient | pg.Client): Promise<void> {
  await client.query(`TRUNCATE ${RETAIL_TABLES.map((t) => `retail.${t}`).join(', ')} RESTART IDENTITY CASCADE`);
}
