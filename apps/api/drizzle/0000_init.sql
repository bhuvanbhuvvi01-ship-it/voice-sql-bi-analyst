CREATE SCHEMA "retail";
--> statement-breakpoint
CREATE TYPE "public"."item_width" AS ENUM('half', 'full');--> statement-breakpoint
CREATE TYPE "public"."mask_strategy" AS ENUM('email', 'partial', 'full', 'hash');--> statement-breakpoint
CREATE TYPE "public"."query_source" AS ENUM('nl', 'sql');--> statement-breakpoint
CREATE TYPE "public"."query_status" AS ENUM('ok', 'rejected', 'error');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('ADMIN', 'ANALYST', 'VIEWER');--> statement-breakpoint
CREATE TYPE "public"."synonym_kind" AS ENUM('table', 'column', 'value', 'measure');--> statement-breakpoint
CREATE TABLE "retail"."categories" (
	"category_id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "retail"."customers" (
	"customer_id" serial PRIMARY KEY NOT NULL,
	"full_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"city" text NOT NULL,
	"country" text NOT NULL,
	"region_id" integer NOT NULL,
	"segment" text NOT NULL,
	"signup_date" date NOT NULL,
	CONSTRAINT "customers_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "dashboard_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dashboard_id" uuid NOT NULL,
	"saved_question_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"width" "item_width" DEFAULT 'half' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "masking_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"table_name" text NOT NULL,
	"column_name" text NOT NULL,
	"strategy" "mask_strategy" NOT NULL,
	"exempt_roles" "role"[] DEFAULT '{}'::role[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retail"."order_items" (
	"order_item_id" serial PRIMARY KEY NOT NULL,
	"order_id" integer NOT NULL,
	"product_id" integer NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price" numeric(10, 2) NOT NULL,
	"discount" numeric(4, 2) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retail"."orders" (
	"order_id" serial PRIMARY KEY NOT NULL,
	"customer_id" integer NOT NULL,
	"order_date" date NOT NULL,
	"status" text NOT NULL,
	"channel" text NOT NULL,
	"total_amount" numeric(12, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retail"."products" (
	"product_id" serial PRIMARY KEY NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"category_id" integer NOT NULL,
	"unit_price" numeric(10, 2) NOT NULL,
	"cost" numeric(10, 2) NOT NULL,
	CONSTRAINT "products_sku_unique" UNIQUE("sku"),
	CONSTRAINT "products_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "query_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source" "query_source" NOT NULL,
	"question" text,
	"sql" text,
	"provider" text,
	"status" "query_status" NOT NULL,
	"error" text,
	"row_count" integer,
	"duration_ms" integer,
	"chart_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retail"."regions" (
	"region_id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "regions_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "retail"."sales_targets" (
	"target_id" serial PRIMARY KEY NOT NULL,
	"region_id" integer NOT NULL,
	"month" date NOT NULL,
	"target_amount" numeric(12, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"question" text,
	"sql" text NOT NULL,
	"chart" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "synonyms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"term" text NOT NULL,
	"kind" "synonym_kind" NOT NULL,
	"target" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "role" DEFAULT 'VIEWER' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "retail"."customers" ADD CONSTRAINT "customers_region_id_regions_region_id_fk" FOREIGN KEY ("region_id") REFERENCES "retail"."regions"("region_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_items" ADD CONSTRAINT "dashboard_items_dashboard_id_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."dashboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_items" ADD CONSTRAINT "dashboard_items_saved_question_id_saved_questions_id_fk" FOREIGN KEY ("saved_question_id") REFERENCES "public"."saved_questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retail"."order_items" ADD CONSTRAINT "order_items_order_id_orders_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "retail"."orders"("order_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retail"."order_items" ADD CONSTRAINT "order_items_product_id_products_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "retail"."products"("product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retail"."orders" ADD CONSTRAINT "orders_customer_id_customers_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "retail"."customers"("customer_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retail"."products" ADD CONSTRAINT "products_category_id_categories_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "retail"."categories"("category_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_history" ADD CONSTRAINT "query_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retail"."sales_targets" ADD CONSTRAINT "sales_targets_region_id_regions_region_id_fk" FOREIGN KEY ("region_id") REFERENCES "retail"."regions"("region_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_questions" ADD CONSTRAINT "saved_questions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customers_region_idx" ON "retail"."customers" USING btree ("region_id");--> statement-breakpoint
CREATE INDEX "customers_country_idx" ON "retail"."customers" USING btree ("country");--> statement-breakpoint
CREATE INDEX "dashboard_items_dashboard_idx" ON "dashboard_items" USING btree ("dashboard_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "dashboard_items_unique_idx" ON "dashboard_items" USING btree ("dashboard_id","saved_question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "masking_policies_column_idx" ON "masking_policies" USING btree ("table_name","column_name");--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "retail"."order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_items_product_idx" ON "retail"."order_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "orders_customer_idx" ON "retail"."orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "orders_date_idx" ON "retail"."orders" USING btree ("order_date");--> statement-breakpoint
CREATE INDEX "products_category_idx" ON "retail"."products" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "query_history_user_created_idx" ON "query_history" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_targets_region_month_idx" ON "retail"."sales_targets" USING btree ("region_id","month");--> statement-breakpoint
CREATE INDEX "saved_questions_created_idx" ON "saved_questions" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "synonyms_term_idx" ON "synonyms" USING btree ("term");