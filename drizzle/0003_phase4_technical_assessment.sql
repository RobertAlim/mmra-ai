CREATE TABLE "technical_bom_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"specification" text DEFAULT '' NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"unit" text DEFAULT 'pc' NOT NULL,
	"basis" text DEFAULT '' NOT NULL,
	"source" text NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "technical_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"project_id" uuid NOT NULL,
	"inspection_id" uuid NOT NULL,
	"submission_id" uuid,
	"inspection_version" integer NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'GENERATING' NOT NULL,
	"ai_status" text DEFAULT 'PENDING' NOT NULL,
	"ai_error" text DEFAULT '' NOT NULL,
	"ai_model" text DEFAULT '' NOT NULL,
	"ai_cost" double precision DEFAULT 0 NOT NULL,
	"photos_analyzed" integer DEFAULT 0 NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"design_inputs" text DEFAULT '{}' NOT NULL,
	"calculations" text DEFAULT '{}' NOT NULL,
	"analysis" text DEFAULT '{}' NOT NULL,
	"reviewer_notes" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"validated_by_id" uuid,
	"validated_at" timestamp with time zone,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "technical_reports_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "technical_validations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"checklist" text DEFAULT '{}' NOT NULL,
	"bom_snapshot" text DEFAULT '[]' NOT NULL,
	"user_id" uuid,
	"user_label" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "technical_bom_items" ADD CONSTRAINT "technical_bom_items_report_id_technical_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."technical_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_reports" ADD CONSTRAINT "technical_reports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_reports" ADD CONSTRAINT "technical_reports_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_reports" ADD CONSTRAINT "technical_reports_submission_id_inspection_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."inspection_submissions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_reports" ADD CONSTRAINT "technical_reports_validated_by_id_users_id_fk" FOREIGN KEY ("validated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_validations" ADD CONSTRAINT "technical_validations_report_id_technical_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."technical_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_validations" ADD CONSTRAINT "technical_validations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "technical_bom_report_idx" ON "technical_bom_items" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "technical_reports_inspection_idx" ON "technical_reports" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "technical_reports_status_idx" ON "technical_reports" USING btree ("status");--> statement-breakpoint
CREATE INDEX "technical_reports_project_idx" ON "technical_reports" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "technical_validations_report_idx" ON "technical_validations" USING btree ("report_id");