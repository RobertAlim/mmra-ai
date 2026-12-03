CREATE TABLE "item_price_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid,
	"category" text,
	"kind" text NOT NULL,
	"supplier_id" uuid,
	"old_value" numeric(14, 2),
	"new_value" numeric(14, 2),
	"detail" text DEFAULT '' NOT NULL,
	"user_id" uuid,
	"user_label" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"unit_cost" numeric(14, 2) NOT NULL,
	"currency" text DEFAULT 'PHP' NOT NULL,
	"min_qty" numeric(14, 3),
	"lead_time_days" integer,
	"valid_until" text DEFAULT '' NOT NULL,
	"quote_ref" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"contact_person" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"tin" text DEFAULT '' NOT NULL,
	"payment_terms" text DEFAULT '' NOT NULL,
	"lead_time_days" integer,
	"notes" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "standard_cost" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "price_source" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "selected_supplier_price_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "selection_outdated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "notes" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "item_price_history" ADD CONSTRAINT "item_price_history_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_price_history" ADD CONSTRAINT "item_price_history_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_price_history" ADD CONSTRAINT "item_price_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_prices" ADD CONSTRAINT "supplier_prices_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_prices" ADD CONSTRAINT "supplier_prices_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_prices" ADD CONSTRAINT "supplier_prices_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_price_history_product_idx" ON "item_price_history" USING btree ("product_id","created_at");--> statement-breakpoint
CREATE INDEX "supplier_prices_product_idx" ON "supplier_prices" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "supplier_prices_supplier_idx" ON "supplier_prices" USING btree ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_prices_active_idx" ON "supplier_prices" USING btree ("product_id","supplier_id") WHERE "supplier_prices"."status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_name_lower_idx" ON "suppliers" USING btree (lower("name"));--> statement-breakpoint
-- Data migration: existing products become items; their supplier name/cost become supplier prices.
INSERT INTO "suppliers" ("name", "notes") SELECT DISTINCT ON (lower(trim("supplier_name"))) trim("supplier_name"), 'Created from existing product records (Phase 5 migration)' FROM "products" WHERE trim("supplier_name") <> '' ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "supplier_prices" ("product_id", "supplier_id", "unit_cost", "notes") SELECT p."id", s."id", p."supplier_cost", 'Migrated from product record' FROM "products" p JOIN "suppliers" s ON lower(s."name") = lower(trim(p."supplier_name")) WHERE p."supplier_cost" IS NOT NULL AND p."deleted_at" IS NULL;--> statement-breakpoint
UPDATE "products" p SET "price_source" = 'SUPPLIER', "selected_supplier_price_id" = sp."id" FROM "supplier_prices" sp WHERE sp."product_id" = p."id" AND p."cost_approved" = true;--> statement-breakpoint
UPDATE "products" SET "standard_cost" = "supplier_cost", "price_source" = 'STANDARD' WHERE "price_source" = '' AND "supplier_cost" IS NOT NULL AND "cost_approved" = true;--> statement-breakpoint
INSERT INTO "item_price_history" ("product_id", "kind", "new_value", "detail", "user_label") SELECT "id", 'EFFECTIVE_COST', "supplier_cost", 'Price carried over from the previous catalog (Phase 5 migration)', 'system' FROM "products" WHERE "price_source" <> '';
