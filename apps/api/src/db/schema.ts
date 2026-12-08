import { sql } from 'drizzle-orm';
import {
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSchema,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Application schema (public): users, history, saved questions, dashboards,
// masking policies and semantic synonyms.
// ---------------------------------------------------------------------------

export const ROLES = ['ADMIN', 'ANALYST', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];
export const roleEnum = pgEnum('role', ROLES);

export const MASK_STRATEGIES = ['email', 'partial', 'full', 'hash'] as const;
export type MaskStrategy = (typeof MASK_STRATEGIES)[number];
export const maskStrategyEnum = pgEnum('mask_strategy', MASK_STRATEGIES);

export const QUERY_SOURCES = ['nl', 'sql'] as const;
export const querySourceEnum = pgEnum('query_source', QUERY_SOURCES);

export const QUERY_STATUSES = ['ok', 'rejected', 'error'] as const;
export type QueryStatus = (typeof QUERY_STATUSES)[number];
export const queryStatusEnum = pgEnum('query_status', QUERY_STATUSES);

export const SYNONYM_KINDS = ['table', 'column', 'value', 'measure'] as const;
export type SynonymKind = (typeof SYNONYM_KINDS)[number];
export const synonymKindEnum = pgEnum('synonym_kind', SYNONYM_KINDS);

export const ITEM_WIDTHS = ['half', 'full'] as const;
export const itemWidthEnum = pgEnum('item_width', ITEM_WIDTHS);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull().default('VIEWER'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export type User = typeof users.$inferSelect;

export const queryHistory = pgTable(
  'query_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: querySourceEnum('source').notNull(),
    question: text('question'),
    sql: text('sql'),
    provider: text('provider'),
    status: queryStatusEnum('status').notNull(),
    error: text('error'),
    rowCount: integer('row_count'),
    durationMs: integer('duration_ms'),
    chartType: text('chart_type'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('query_history_user_created_idx').on(t.userId, t.createdAt)],
);
export type QueryHistoryRow = typeof queryHistory.$inferSelect;

export const savedQuestions = pgTable(
  'saved_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    question: text('question'),
    sql: text('sql').notNull(),
    chart: jsonb('chart').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('saved_questions_created_idx').on(t.createdAt)],
);
export type SavedQuestion = typeof savedQuestions.$inferSelect;

export const dashboards = pgTable('dashboards', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export type Dashboard = typeof dashboards.$inferSelect;

export const dashboardItems = pgTable(
  'dashboard_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dashboardId: uuid('dashboard_id')
      .notNull()
      .references(() => dashboards.id, { onDelete: 'cascade' }),
    savedQuestionId: uuid('saved_question_id')
      .notNull()
      .references(() => savedQuestions.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    width: itemWidthEnum('width').notNull().default('half'),
  },
  (t) => [
    index('dashboard_items_dashboard_idx').on(t.dashboardId, t.position),
    uniqueIndex('dashboard_items_unique_idx').on(t.dashboardId, t.savedQuestionId),
  ],
);

export const maskingPolicies = pgTable(
  'masking_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tableName: text('table_name').notNull(),
    columnName: text('column_name').notNull(),
    strategy: maskStrategyEnum('strategy').notNull(),
    exemptRoles: roleEnum('exempt_roles').array().notNull().default(sql`'{}'::role[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('masking_policies_column_idx').on(t.tableName, t.columnName)],
);
export type MaskingPolicy = typeof maskingPolicies.$inferSelect;

export const synonyms = pgTable(
  'synonyms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    term: text('term').notNull(),
    kind: synonymKindEnum('kind').notNull(),
    /** table name, `table.column`, `table.column=value` or measure key depending on kind. */
    target: text('target').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('synonyms_term_idx').on(t.term)],
);
export type SynonymRow = typeof synonyms.$inferSelect;

// ---------------------------------------------------------------------------
// Demo analytics schema (retail): a two-year retail dataset queried by the
// analyst through a dedicated read-only role. Never written by the API.
// ---------------------------------------------------------------------------

export const retail = pgSchema('retail');

export const regions = retail.table('regions', {
  regionId: serial('region_id').primaryKey(),
  name: text('name').notNull().unique(),
});

export const customers = retail.table(
  'customers',
  {
    customerId: serial('customer_id').primaryKey(),
    fullName: text('full_name').notNull(),
    email: text('email').notNull().unique(),
    phone: text('phone').notNull(),
    city: text('city').notNull(),
    country: text('country').notNull(),
    regionId: integer('region_id')
      .notNull()
      .references(() => regions.regionId),
    segment: text('segment').notNull(),
    signupDate: date('signup_date').notNull(),
  },
  (t) => [index('customers_region_idx').on(t.regionId), index('customers_country_idx').on(t.country)],
);

export const categories = retail.table('categories', {
  categoryId: serial('category_id').primaryKey(),
  name: text('name').notNull().unique(),
});

export const products = retail.table(
  'products',
  {
    productId: serial('product_id').primaryKey(),
    sku: text('sku').notNull().unique(),
    name: text('name').notNull().unique(),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.categoryId),
    unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
    cost: numeric('cost', { precision: 10, scale: 2 }).notNull(),
  },
  (t) => [index('products_category_idx').on(t.categoryId)],
);

export const orders = retail.table(
  'orders',
  {
    orderId: serial('order_id').primaryKey(),
    customerId: integer('customer_id')
      .notNull()
      .references(() => customers.customerId),
    orderDate: date('order_date').notNull(),
    status: text('status').notNull(),
    channel: text('channel').notNull(),
    totalAmount: numeric('total_amount', { precision: 12, scale: 2 }).notNull(),
  },
  (t) => [index('orders_customer_idx').on(t.customerId), index('orders_date_idx').on(t.orderDate)],
);

export const orderItems = retail.table(
  'order_items',
  {
    orderItemId: serial('order_item_id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.orderId),
    productId: integer('product_id')
      .notNull()
      .references(() => products.productId),
    quantity: integer('quantity').notNull(),
    unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
    discount: numeric('discount', { precision: 4, scale: 2 }).notNull().default('0'),
  },
  (t) => [index('order_items_order_idx').on(t.orderId), index('order_items_product_idx').on(t.productId)],
);

export const salesTargets = retail.table(
  'sales_targets',
  {
    targetId: serial('target_id').primaryKey(),
    regionId: integer('region_id')
      .notNull()
      .references(() => regions.regionId),
    month: date('month').notNull(),
    targetAmount: numeric('target_amount', { precision: 12, scale: 2 }).notNull(),
  },
  (t) => [uniqueIndex('sales_targets_region_month_idx').on(t.regionId, t.month)],
);
