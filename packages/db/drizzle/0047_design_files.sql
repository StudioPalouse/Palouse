CREATE TABLE "design_system_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"design_system_id" uuid NOT NULL,
	"content_type" text NOT NULL,
	"sha256" text NOT NULL,
	"image" "bytea" NOT NULL,
	"added_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_system_file_organization_id_design_system_id_sha256_unique" UNIQUE("organization_id","design_system_id","sha256")
);
--> statement-breakpoint
ALTER TABLE "design_system_file" ADD CONSTRAINT "design_system_file_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_system_file" ADD CONSTRAINT "design_system_file_organization_id_design_system_id_design_system_organization_id_id_fk" FOREIGN KEY ("organization_id","design_system_id") REFERENCES "public"."design_system"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Versions name these files, so there's no update or delete.
grant select, insert on "design_system_file" to palouse_app;--> statement-breakpoint
alter table "design_system_file" enable row level security;--> statement-breakpoint
alter table "design_system_file" force row level security;--> statement-breakpoint
create policy tenant on "design_system_file" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
