CREATE TABLE "design_system" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"version" integer,
	"draft" jsonb,
	"draft_revision" integer DEFAULT 0 NOT NULL,
	"draft_by" text,
	"draft_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	CONSTRAINT "design_system_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "design_system_version" (
	"organization_id" uuid NOT NULL,
	"design_system_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"published_by" text NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "design_system_version_organization_id_design_system_id_version_pk" PRIMARY KEY("organization_id","design_system_id","version")
);
--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "design_system_id" uuid;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "design_system_version" integer;--> statement-breakpoint
ALTER TABLE "design_system" ADD CONSTRAINT "design_system_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_system_version" ADD CONSTRAINT "design_system_version_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_system_version" ADD CONSTRAINT "design_system_version_organization_id_design_system_id_design_system_organization_id_id_fk" FOREIGN KEY ("organization_id","design_system_id") REFERENCES "public"."design_system"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "design_system_one_default" ON "design_system" USING btree ("organization_id") WHERE "design_system"."is_default";--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_organization_id_design_system_id_design_system_organization_id_id_fk" FOREIGN KEY ("organization_id","design_system_id") REFERENCES "public"."design_system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
grant select, insert, update on "design_system" to palouse_app;--> statement-breakpoint
-- A published version never changes, so there's no update or delete.
grant select, insert on "design_system_version" to palouse_app;--> statement-breakpoint
alter table "design_system" enable row level security;--> statement-breakpoint
alter table "design_system" force row level security;--> statement-breakpoint
create policy tenant on "design_system" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "design_system_version" enable row level security;--> statement-breakpoint
alter table "design_system_version" force row level security;--> statement-breakpoint
create policy tenant on "design_system_version" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
