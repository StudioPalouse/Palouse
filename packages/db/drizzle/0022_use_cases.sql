CREATE TABLE "artifact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" text DEFAULT 'other' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"url" text,
	"external_id" text,
	"environment" text,
	"status" text DEFAULT 'active' NOT NULL,
	"owner_id" uuid,
	"app_id" uuid,
	"review_status" text NOT NULL,
	"submitted_by" text NOT NULL,
	"review_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "artifact_organization_id_app_id_unique" UNIQUE("organization_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "incident" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'investigating' NOT NULL,
	"occurred_on" date,
	"vendor_id" uuid,
	"source_url" text,
	"references" text,
	"resolved_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incident_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "incident_impact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"impact" text DEFAULT 'unknown' NOT NULL,
	"vendor_response" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incident_impact_organization_id_incident_id_system_id_unique" UNIQUE("organization_id","incident_id","system_id")
);
--> statement-breakpoint
CREATE TABLE "use_case" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"business_value" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"team_id" uuid,
	"review_status" text NOT NULL,
	"submitted_by" text NOT NULL,
	"review_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "use_case_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "use_case_artifact" (
	"organization_id" uuid NOT NULL,
	"use_case_id" uuid NOT NULL,
	"artifact_id" uuid NOT NULL,
	CONSTRAINT "use_case_artifact_organization_id_use_case_id_artifact_id_pk" PRIMARY KEY("organization_id","use_case_id","artifact_id")
);
--> statement-breakpoint
CREATE TABLE "use_case_system" (
	"organization_id" uuid NOT NULL,
	"use_case_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	CONSTRAINT "use_case_system_organization_id_use_case_id_system_id_pk" PRIMARY KEY("organization_id","use_case_id","system_id")
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "use_case_id" uuid;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "artifact_id" uuid;--> statement-breakpoint
ALTER TABLE "artifact" ADD CONSTRAINT "artifact_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact" ADD CONSTRAINT "artifact_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact" ADD CONSTRAINT "artifact_organization_id_owner_id_person_organization_id_id_fk" FOREIGN KEY ("organization_id","owner_id") REFERENCES "public"."person"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact" ADD CONSTRAINT "artifact_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_organization_id_vendor_id_vendor_organization_id_id_fk" FOREIGN KEY ("organization_id","vendor_id") REFERENCES "public"."vendor"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_impact" ADD CONSTRAINT "incident_impact_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_impact" ADD CONSTRAINT "incident_impact_organization_id_incident_id_incident_organization_id_id_fk" FOREIGN KEY ("organization_id","incident_id") REFERENCES "public"."incident"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_impact" ADD CONSTRAINT "incident_impact_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case" ADD CONSTRAINT "use_case_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case" ADD CONSTRAINT "use_case_organization_id_team_id_team_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."team"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case_artifact" ADD CONSTRAINT "use_case_artifact_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case_artifact" ADD CONSTRAINT "use_case_artifact_organization_id_use_case_id_use_case_organization_id_id_fk" FOREIGN KEY ("organization_id","use_case_id") REFERENCES "public"."use_case"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case_artifact" ADD CONSTRAINT "use_case_artifact_organization_id_artifact_id_artifact_organization_id_id_fk" FOREIGN KEY ("organization_id","artifact_id") REFERENCES "public"."artifact"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case_system" ADD CONSTRAINT "use_case_system_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case_system" ADD CONSTRAINT "use_case_system_organization_id_use_case_id_use_case_organization_id_id_fk" FOREIGN KEY ("organization_id","use_case_id") REFERENCES "public"."use_case"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_case_system" ADD CONSTRAINT "use_case_system_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "artifact_organization_id_system_id_index" ON "artifact" USING btree ("organization_id","system_id");--> statement-breakpoint
CREATE INDEX "artifact_organization_id_review_status_index" ON "artifact" USING btree ("organization_id","review_status");--> statement-breakpoint
CREATE INDEX "incident_organization_id_vendor_id_index" ON "incident" USING btree ("organization_id","vendor_id");--> statement-breakpoint
CREATE INDEX "incident_impact_organization_id_system_id_index" ON "incident_impact" USING btree ("organization_id","system_id");--> statement-breakpoint
CREATE INDEX "use_case_organization_id_review_status_index" ON "use_case" USING btree ("organization_id","review_status");--> statement-breakpoint
CREATE INDEX "use_case_artifact_organization_id_artifact_id_index" ON "use_case_artifact" USING btree ("organization_id","artifact_id");--> statement-breakpoint
CREATE INDEX "use_case_system_organization_id_system_id_index" ON "use_case_system" USING btree ("organization_id","system_id");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_use_case_id_use_case_organization_id_id_fk" FOREIGN KEY ("organization_id","use_case_id") REFERENCES "public"."use_case"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_artifact_id_artifact_organization_id_id_fk" FOREIGN KEY ("organization_id","artifact_id") REFERENCES "public"."artifact"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

grant select, insert, update, delete on "use_case", "artifact", "incident", "incident_impact" to palouse_app;--> statement-breakpoint
-- A link is there or it isn't, so it's never changed.
grant select, insert, delete on "use_case_system", "use_case_artifact" to palouse_app;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['use_case', 'use_case_system', 'use_case_artifact', 'artifact', 'incident', 'incident_impact'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;
