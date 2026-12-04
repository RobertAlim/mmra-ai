CREATE TABLE "client_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"project_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	"template_id" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"title" text NOT NULL,
	"sections" text DEFAULT '[]' NOT NULL,
	"recipient_contact_id" uuid,
	"recipient_name" text DEFAULT '' NOT NULL,
	"recipient_email" text DEFAULT '' NOT NULL,
	"cover_message" text DEFAULT '' NOT NULL,
	"ai_status" text DEFAULT 'PENDING' NOT NULL,
	"ai_note" text DEFAULT '' NOT NULL,
	"approval_id" uuid,
	"approved_by_id" uuid,
	"approved_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"archive_snapshot" text DEFAULT '' NOT NULL,
	"pdf_key" text DEFAULT '' NOT NULL,
	"pdf_sha256" text DEFAULT '' NOT NULL,
	"pdf_size" integer,
	"archive_note" text DEFAULT '' NOT NULL,
	"share_token" text,
	"sent_at" timestamp with time zone,
	"sent_by_id" uuid,
	"sent_to" text DEFAULT '' NOT NULL,
	"viewed_at" timestamp with time zone,
	"client_response" text DEFAULT '' NOT NULL,
	"responded_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_proposals_number_unique" UNIQUE("number"),
	CONSTRAINT "client_proposals_share_token_unique" UNIQUE("share_token")
);
--> statement-breakpoint
CREATE TABLE "proposal_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"sections" text DEFAULT '[]' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_proposals" ADD CONSTRAINT "client_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_proposals" ADD CONSTRAINT "client_proposals_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_proposals" ADD CONSTRAINT "client_proposals_template_id_proposal_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."proposal_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_proposals" ADD CONSTRAINT "client_proposals_recipient_contact_id_client_contacts_id_fk" FOREIGN KEY ("recipient_contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_proposals" ADD CONSTRAINT "client_proposals_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_proposals" ADD CONSTRAINT "client_proposals_sent_by_id_users_id_fk" FOREIGN KEY ("sent_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_proposals_project_idx" ON "client_proposals" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "client_proposals_status_idx" ON "client_proposals" USING btree ("status");