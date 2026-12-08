/**
 * Semantic layer for the offline NL→SQL parser. Everything here is optional: tables and columns
 * that are not described are still understood from their introspected names. Admins can add more
 * synonyms at runtime (stored in the `synonyms` table) which are merged on top of this model.
 */

export type Agg = 'count' | 'sum' | 'avg' | 'min' | 'max';

export interface MeasureAlternative {
  /** Grain table: the expression is evaluated once per row of this table. */
  table: string;
  /** SQL template referencing columns as {table.column}; referenced tables are joined automatically. */
  expr: string;
}

export interface MeasureDef {
  key: string;
  /** Output column alias. */
  alias: string;
  synonyms: string[];
  agg: Agg;
  format: 'currency' | 'number';
  /** Tried in order; the planner picks the first grain that reaches every needed table without fan-out. */
  alternatives: MeasureAlternative[];
}

export interface TableSemantics {
  synonyms?: string[];
  /** Human-readable label column used when the table is a dimension ("by product"). */
  label?: string;
  /** False when the label is not unique, so grouping also uses the primary key. */
  labelUnique?: boolean;
  /** Default date column for time filters and time grain. */
  dateColumn?: string;
  /** Numeric column used for bare comparisons ("orders over 500") and size adjectives. */
  defaultNumeric?: string;
  /** Columns shown when listing rows. */
  display?: string[];
  /** Singular noun used in aliases and explanations. */
  singular?: string;
}

export interface OrderAdjective {
  words: string[];
  /** `table.column`, or `@date` for the entity's date column, or `@numeric` for its default numeric column. */
  target: string;
  dir: 'asc' | 'desc';
}

export interface SemanticModel {
  tables: Record<string, TableSemantics>;
  /** `table.column` → synonyms. */
  columns: Record<string, string[]>;
  measures: MeasureDef[];
  /** canonical value → synonyms (applies to whichever column holds the value). */
  values: Record<string, string[]>;
  /** Entity counted when a question names no table ("breakdown by channel"). */
  defaultEntity: string;
  /** Measure used for rankings that name none ("top 5 customers"). */
  defaultMeasure: string;
  adjectives: OrderAdjective[];
}

export const RETAIL_MODEL: SemanticModel = {
  tables: {
    customers: {
      synonyms: ['customer', 'client', 'buyer', 'shopper', 'account', 'people'],
      label: 'full_name',
      labelUnique: false,
      dateColumn: 'signup_date',
      display: ['customer_id', 'full_name', 'email', 'city', 'country', 'segment', 'signup_date'],
      singular: 'customer',
    },
    orders: {
      synonyms: ['order', 'purchase', 'transaction', 'ordered', 'purchased', 'bought', 'checkout'],
      label: 'order_id',
      dateColumn: 'order_date',
      defaultNumeric: 'total_amount',
      display: ['order_id', 'order_date', 'customer_id', 'status', 'channel', 'total_amount'],
      singular: 'order',
    },
    order_items: {
      synonyms: ['order item', 'line item', 'order line', 'basket item'],
      label: 'order_item_id',
      defaultNumeric: 'quantity',
      display: ['order_item_id', 'order_id', 'product_id', 'quantity', 'unit_price', 'discount'],
      singular: 'line item',
    },
    products: {
      synonyms: ['product', 'item', 'sku', 'article', 'merchandise'],
      label: 'name',
      defaultNumeric: 'unit_price',
      display: ['product_id', 'sku', 'name', 'unit_price', 'cost'],
      singular: 'product',
    },
    categories: {
      synonyms: ['category', 'product category', 'product line', 'department'],
      label: 'name',
      singular: 'category',
    },
    regions: {
      synonyms: ['region', 'territory', 'market', 'geography', 'area'],
      label: 'name',
      singular: 'region',
    },
    sales_targets: {
      synonyms: ['sales target', 'target', 'quota', 'goal'],
      label: 'target_id',
      dateColumn: 'month',
      defaultNumeric: 'target_amount',
      display: ['region_id', 'month', 'target_amount'],
      singular: 'target',
    },
  },
  columns: {
    'customers.full_name': ['customer name', 'name', 'full name'],
    'customers.country': ['country', 'nation', 'countries'],
    'customers.city': ['city', 'town', 'cities'],
    'customers.segment': ['segment', 'customer segment', 'customer type', 'customer tier'],
    'customers.signup_date': ['signup date', 'sign up date', 'signed up', 'signup', 'joined', 'registered', 'registration date', 'join date'],
    'customers.email': ['email', 'email address', 'e mail'],
    'customers.phone': ['phone', 'phone number', 'telephone'],
    'orders.total_amount': ['order value', 'order amount', 'order total', 'order size', 'total amount', 'amount', 'basket size', 'ticket size'],
    'orders.status': ['status', 'order status', 'state'],
    'orders.channel': ['channel', 'sales channel', 'source'],
    'orders.order_date': ['order date', 'date ordered', 'purchase date'],
    'products.unit_price': ['price', 'unit price', 'list price', 'priced', 'costs'],
    'products.cost': ['unit cost', 'product cost', 'cost price'],
    'products.name': ['product name'],
    'order_items.quantity': ['quantity', 'qty'],
    'order_items.discount': ['discount', 'discount rate'],
    'sales_targets.target_amount': ['target amount', 'quota amount'],
    'sales_targets.month': ['target month'],
  },
  measures: [
    {
      key: 'revenue',
      alias: 'revenue',
      synonyms: ['revenue', 'sales', 'gmv', 'turnover', 'income', 'total sales', 'sales amount', 'spent', 'spend', 'spending', 'earned', 'earnings', 'made', 'sold for'],
      agg: 'sum',
      format: 'currency',
      alternatives: [
        { table: 'orders', expr: '{orders.total_amount}' },
        { table: 'order_items', expr: '{order_items.quantity} * {order_items.unit_price} * (1 - {order_items.discount})' },
      ],
    },
    {
      key: 'units',
      alias: 'units_sold',
      synonyms: ['units sold', 'units', 'quantity sold', 'items sold', 'volume', 'best selling', 'top selling', 'most sold', 'popular', 'popularity', 'sold'],
      agg: 'sum',
      format: 'number',
      alternatives: [{ table: 'order_items', expr: '{order_items.quantity}' }],
    },
    {
      key: 'profit',
      alias: 'profit',
      synonyms: ['profit', 'gross profit', 'margin', 'gross margin', 'profitable', 'profitability'],
      agg: 'sum',
      format: 'currency',
      alternatives: [
        { table: 'order_items', expr: '{order_items.quantity} * ({order_items.unit_price} * (1 - {order_items.discount}) - {products.cost})' },
      ],
    },
    {
      key: 'aov',
      alias: 'avg_order_value',
      synonyms: ['average order value', 'aov', 'avg order value', 'average order size', 'average basket', 'average ticket'],
      agg: 'avg',
      format: 'currency',
      alternatives: [{ table: 'orders', expr: '{orders.total_amount}' }],
    },
    {
      key: 'target',
      alias: 'target',
      synonyms: ['sales target', 'target', 'quota', 'targets', 'goal'],
      agg: 'sum',
      format: 'currency',
      alternatives: [{ table: 'sales_targets', expr: '{sales_targets.target_amount}' }],
    },
  ],
  values: {
    'United States': ['us', 'usa', 'u s', 'u s a', 'america', 'united states of america', 'the states', 'american'],
    'United Kingdom': ['uk', 'u k', 'britain', 'great britain', 'england', 'british'],
    'United Arab Emirates': ['uae', 'emirates'],
    Germany: ['german'],
    France: ['french'],
    India: ['indian'],
    Japan: ['japanese'],
    Brazil: ['brazilian'],
    Canada: ['canadian'],
    Australia: ['australian'],
    cancelled: ['canceled', 'cancellations', 'cancelled orders'],
    returned: ['returns', 'refunded'],
    completed: ['complete', 'fulfilled', 'delivered'],
    online: ['web', 'website', 'ecommerce', 'e commerce', 'internet'],
    store: ['in store', 'retail store', 'shop', 'physical store', 'offline'],
    mobile: ['app', 'mobile app'],
    'Asia Pacific': ['apac', 'asia'],
    'North America': ['na', 'north american'],
    'Middle East & Africa': ['mea', 'emea', 'middle east', 'africa'],
    'Latin America': ['latam', 'south america'],
  },
  defaultEntity: 'orders',
  defaultMeasure: 'revenue',
  adjectives: [
    { words: ['expensive', 'priciest', 'pricey', 'costliest'], target: 'products.unit_price', dir: 'desc' },
    { words: ['cheapest', 'cheap', 'affordable', 'inexpensive', 'least expensive'], target: 'products.unit_price', dir: 'asc' },
    { words: ['recent', 'latest', 'newest', 'last'], target: '@date', dir: 'desc' },
    { words: ['oldest', 'earliest', 'first'], target: '@date', dir: 'asc' },
    { words: ['largest', 'biggest', 'highest value', 'most valuable'], target: '@numeric', dir: 'desc' },
    { words: ['smallest', 'lowest value', 'least valuable'], target: '@numeric', dir: 'asc' },
  ],
};
