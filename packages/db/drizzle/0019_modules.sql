CREATE TABLE "organization_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"modules" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_owner" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_owner_organization_id_system_id_person_id_kind_unique" UNIQUE("organization_id","system_id","person_id","kind")
);
--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "team_id" uuid;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "kind" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "vendor_name" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "url" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "status_page_url" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "lifecycle" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "criticality" text DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "is_platform" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "support_kind" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "support_contact" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "support_team_id" uuid;--> statement-breakpoint
ALTER TABLE "team" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_owner" ADD CONSTRAINT "system_owner_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_owner" ADD CONSTRAINT "system_owner_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_owner" ADD CONSTRAINT "system_owner_organization_id_person_id_person_organization_id_id_fk" FOREIGN KEY ("organization_id","person_id") REFERENCES "public"."person"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_owner_organization_id_person_id_index" ON "system_owner" USING btree ("organization_id","person_id");--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_organization_id_team_id_team_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."team"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system" ADD CONSTRAINT "system_organization_id_support_team_id_team_organization_id_id_fk" FOREIGN KEY ("organization_id","support_team_id") REFERENCES "public"."team"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "person_organization_id_team_id_index" ON "person" USING btree ("organization_id","team_id");--> statement-breakpoint

grant select, insert, update on "organization_settings" to palouse_app;--> statement-breakpoint
grant select, insert, delete on "system_owner" to palouse_app;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['organization_settings', 'system_owner'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;--> statement-breakpoint
-- The menu depends on the modules, so people can read those of their own organizations before one is chosen.
create policy own_organizations on "organization_settings" for select
  using (organization_id in (select organization_id from "member" where user_id = app_user_id()));--> statement-breakpoint

-- New pages take these names, so an organization at one of them moves, as in "vendors-2". RESERVED_SLUGS in
-- packages/schemas says why. The owner isn't always a superuser, and forced row-level security would hide the rows.
alter table "organization" no force row level security;--> statement-breakpoint
do $$
declare
  org record;
  n integer;
begin
  for org in select id, slug from "organization" where slug in (
    'requests', 'services', 'vendors', 'use-cases', 'artifacts', 'incidents', 'ai-tools', 'people', 'teams',
    'search', 'import', 'council', 'more'
  ) loop
    n := 2;
    while exists (select 1 from "organization" where slug = org.slug || '-' || n) loop
      n := n + 1;
    end loop;
    update "organization" set slug = org.slug || '-' || n where id = org.id;
  end loop;
end $$;--> statement-breakpoint
alter table "organization" force row level security;
