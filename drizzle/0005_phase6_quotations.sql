CREATE TABLE "quotation_item_mappings" (
	"key" text PRIMARY KEY NOT NULL,
	"product_id" uuid NOT NULL,
	"confirmed_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"bom_item_id" uuid,
	"line_type" text DEFAULT 'EQUIPMENT' NOT NULL,
	"bom_category" text DEFAULT '' NOT NULL,
	"description" text NOT NULL,
	"specification" text DEFAULT '' NOT NULL,
	"bom_quantity" numeric(14, 3),
	"bom_unit" text DEFAULT '' NOT NULL,
	"product_id" uuid,
	"sku" text DEFAULT '' NOT NULL,
	"item_name" text DEFAULT '' NOT NULL,
	"match_method" text DEFAULT 'NONE' NOT NULL,
	"match_confirmed" boolean DEFAULT false NOT NULL,
	"match_note" text DEFAULT '' NOT NULL,
	"quantity" numeric(14, 3),
	"unit" text DEFAULT '' NOT NULL,
	"quantity_override" boolean DEFAULT false NOT NULL,
	"override_reason" text DEFAULT '' NOT NULL,
	"unit_cost" numeric(14, 2),
	"markup_pct" numeric(7, 2),
	"unit_price" numeric(14, 2),
	"line_cost" numeric(14, 2),
	"line_price" numeric(14, 2),
	"price_source" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'UNMAPPED' NOT NULL,
	"excluded_reason" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"project_id" uuid NOT NULL,
	"technical_report_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"currency" text DEFAULT 'PHP' NOT NULL,
	"camera_count" integer DEFAULT 0 NOT NULL,
	"cable_meters" numeric(14, 3) DEFAULT 0 NOT NULL,
	"equipment_cost" numeric(14, 2) DEFAULT 0 NOT NULL,
	"equipment_price" numeric(14, 2) DEFAULT 0 NOT NULL,
	"installation_cost" numeric(14, 2) DEFAULT 0 NOT NULL,
	"installation_price" numeric(14, 2) DEFAULT 0 NOT NULL,
	"gross_before_discount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"discount_type" text DEFAULT 'NONE' NOT NULL,
	"discount_value" numeric(14, 2) DEFAULT 0 NOT NULL,
	"discount_amount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"discount_reason" text DEFAULT '' NOT NULL,
	"subtotal" numeric(14, 2) DEFAULT 0 NOT NULL,
	"vat_rate" numeric(7, 2) DEFAULT 0 NOT NULL,
	"vat_amount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"gross_profit" numeric(14, 2) DEFAULT 0 NOT NULL,
	"margin_pct" numeric(7, 2) DEFAULT 0 NOT NULL,
	"blockers" text DEFAULT '[]' NOT NULL,
	"warnings" text DEFAULT '[]' NOT NULL,
	"pricing_snapshot" text DEFAULT '{}' NOT NULL,
	"priced_at" timestamp with time zone,
	"payment_terms" text DEFAULT '' NOT NULL,
	"warranty_terms" text DEFAULT '' NOT NULL,
	"validity_days" integer DEFAULT 30 NOT NULL,
	"valid_until" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"approval_id" uuid,
	"approved_by_id" uuid,
	"approved_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotations_number_unique" UNIQUE("number")
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "pack_qty" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "pack_unit" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotation_item_mappings" ADD CONSTRAINT "quotation_item_mappings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_item_mappings" ADD CONSTRAINT "quotation_item_mappings_confirmed_by_id_users_id_fk" FOREIGN KEY ("confirmed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_technical_report_id_technical_reports_id_fk" FOREIGN KEY ("technical_report_id") REFERENCES "public"."technical_reports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quotation_items_quotation_idx" ON "quotation_items" USING btree ("quotation_id");--> statement-breakpoint
CREATE INDEX "quotations_project_idx" ON "quotations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "quotations_status_idx" ON "quotations" USING btree ("status");