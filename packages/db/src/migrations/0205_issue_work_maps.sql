CREATE TABLE IF NOT EXISTS "issue_work_maps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"status" text DEFAULT 'building' NOT NULL,
	"map" jsonb,
	"error" text,
	"build_issue_id" uuid,
	"builder_agent_id" uuid,
	"generated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "issue_work_maps" ADD CONSTRAINT "issue_work_maps_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "issue_work_maps" ADD CONSTRAINT "issue_work_maps_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "issue_work_maps" ADD CONSTRAINT "issue_work_maps_build_issue_id_issues_id_fk" FOREIGN KEY ("build_issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "issue_work_maps" ADD CONSTRAINT "issue_work_maps_builder_agent_id_agents_id_fk" FOREIGN KEY ("builder_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "issue_work_maps_issue_uq" ON "issue_work_maps" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_work_maps_company_idx" ON "issue_work_maps" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_work_maps_build_issue_idx" ON "issue_work_maps" USING btree ("build_issue_id");
