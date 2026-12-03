CREATE TABLE "cable_measurements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspection_id" uuid NOT NULL,
	"camera_label" text DEFAULT '' NOT NULL,
	"area_id" uuid,
	"start_point" text DEFAULT '' NOT NULL,
	"destination" text DEFAULT '' NOT NULL,
	"cable_type" text DEFAULT '' NOT NULL,
	"measured_m" numeric(14, 3),
	"vertical_m" numeric(14, 3),
	"service_loop_m" numeric(14, 3),
	"additional_m" numeric(14, 3),
	"conduit_required" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "camera_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"drawing_id" uuid NOT NULL,
	"shape_id" text NOT NULL,
	"area_id" uuid,
	"label" text DEFAULT '' NOT NULL,
	"camera_type" text DEFAULT '' NOT NULL,
	"x" double precision NOT NULL,
	"y" double precision NOT NULL,
	"rotation" double precision DEFAULT 0 NOT NULL,
	"fov" double precision,
	"notes" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspection_areas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspection_id" uuid NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"building" text DEFAULT '' NOT NULL,
	"floor" text DEFAULT '' NOT NULL,
	"area_type" text DEFAULT 'INDOOR' NOT NULL,
	"length_m" numeric(14, 3),
	"width_m" numeric(14, 3),
	"height_m" numeric(14, 3),
	"planned_cameras" integer,
	"description" text DEFAULT '' NOT NULL,
	"observations" text DEFAULT '' NOT NULL,
	"measurement_source" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspection_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"area_id" uuid,
	"kind" text NOT NULL,
	"r2_key" text NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"caption" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"client_ref" text,
	"uploaded_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "inspection_attachments_r2_key_unique" UNIQUE("r2_key")
);
--> statement-breakpoint
CREATE TABLE "inspection_drawings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspection_id" uuid NOT NULL,
	"kind" text DEFAULT 'FLOORPLAN' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"area_id" uuid,
	"background_attachment_id" uuid,
	"width" integer DEFAULT 1000 NOT NULL,
	"height" integer DEFAULT 700 NOT NULL,
	"px_per_meter" double precision,
	"data" text DEFAULT '[]' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspection_equipment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspection_id" uuid NOT NULL,
	"status" text DEFAULT 'PROPOSED' NOT NULL,
	"category" text DEFAULT 'CAMERA' NOT NULL,
	"camera_type" text DEFAULT '' NOT NULL,
	"resolution" text DEFAULT '' NOT NULL,
	"placement" text DEFAULT '' NOT NULL,
	"night_vision" boolean,
	"poe" boolean,
	"quantity" integer DEFAULT 1 NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"condition" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspection_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"type" text DEFAULT 'NOTE' NOT NULL,
	"content" text NOT NULL,
	"author_id" uuid,
	"author_label" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspection_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" text NOT NULL,
	"submitted_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "power_assessments" (
	"inspection_id" uuid PRIMARY KEY NOT NULL,
	"items" text DEFAULT '[]' NOT NULL,
	"backup_minutes" integer,
	"ups_required" boolean,
	"electrical_supply" text DEFAULT '' NOT NULL,
	"outlet_availability" text DEFAULT '' NOT NULL,
	"distribution_notes" text DEFAULT '' NOT NULL,
	"power_factor" double precision,
	"battery_voltage" double precision,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"project_id" uuid NOT NULL,
	"inspection_type" text DEFAULT 'PHYSICAL' NOT NULL,
	"inspection_date" text DEFAULT '' NOT NULL,
	"category" text DEFAULT 'NEW_INSTALLATION' NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_technician_id" uuid,
	"notes" text DEFAULT '' NOT NULL,
	"internet_available" boolean,
	"internet_notes" text DEFAULT '' NOT NULL,
	"equipment_location" text DEFAULT '' NOT NULL,
	"storage_profiles" text DEFAULT '[]' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"last_saved_by_id" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_by_id" uuid,
	"returned_at" timestamp with time zone,
	"return_instructions" text DEFAULT '' NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "site_inspections_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "cable_measurements" ADD CONSTRAINT "cable_measurements_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cable_measurements" ADD CONSTRAINT "cable_measurements_area_id_inspection_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."inspection_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_locations" ADD CONSTRAINT "camera_locations_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_locations" ADD CONSTRAINT "camera_locations_drawing_id_inspection_drawings_id_fk" FOREIGN KEY ("drawing_id") REFERENCES "public"."inspection_drawings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_locations" ADD CONSTRAINT "camera_locations_area_id_inspection_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."inspection_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_areas" ADD CONSTRAINT "inspection_areas_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_attachments" ADD CONSTRAINT "inspection_attachments_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_attachments" ADD CONSTRAINT "inspection_attachments_area_id_inspection_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."inspection_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_attachments" ADD CONSTRAINT "inspection_attachments_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_drawings" ADD CONSTRAINT "inspection_drawings_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_drawings" ADD CONSTRAINT "inspection_drawings_area_id_inspection_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."inspection_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_equipment" ADD CONSTRAINT "inspection_equipment_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_notes" ADD CONSTRAINT "inspection_notes_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_notes" ADD CONSTRAINT "inspection_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_submissions" ADD CONSTRAINT "inspection_submissions_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_submissions" ADD CONSTRAINT "inspection_submissions_submitted_by_id_users_id_fk" FOREIGN KEY ("submitted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "power_assessments" ADD CONSTRAINT "power_assessments_inspection_id_site_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."site_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_inspections" ADD CONSTRAINT "site_inspections_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_inspections" ADD CONSTRAINT "site_inspections_assigned_technician_id_users_id_fk" FOREIGN KEY ("assigned_technician_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_inspections" ADD CONSTRAINT "site_inspections_last_saved_by_id_users_id_fk" FOREIGN KEY ("last_saved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_inspections" ADD CONSTRAINT "site_inspections_submitted_by_id_users_id_fk" FOREIGN KEY ("submitted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cable_measurements_insp_idx" ON "cable_measurements" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "camera_locations_insp_idx" ON "camera_locations" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "inspection_areas_insp_idx" ON "inspection_areas" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "inspection_attachments_insp_idx" ON "inspection_attachments" USING btree ("inspection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inspection_attachments_ref_idx" ON "inspection_attachments" USING btree ("inspection_id","client_ref");--> statement-breakpoint
CREATE INDEX "inspection_drawings_insp_idx" ON "inspection_drawings" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "inspection_equipment_insp_idx" ON "inspection_equipment" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "inspection_notes_insp_idx" ON "inspection_notes" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "inspection_submissions_insp_idx" ON "inspection_submissions" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "inspections_project_idx" ON "site_inspections" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "inspections_status_idx" ON "site_inspections" USING btree ("status");--> statement-breakpoint
CREATE INDEX "inspections_tech_idx" ON "site_inspections" USING btree ("assigned_technician_id");