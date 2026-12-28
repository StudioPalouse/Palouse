CREATE TABLE "site_icon" (
	"organization_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"content_type" text,
	"image" "bytea",
	"source_url" text,
	"fetched_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_icon_organization_id_domain_pk" PRIMARY KEY("organization_id","domain")
);
--> statement-breakpoint
CREATE TABLE "system_logo" (
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"content_type" text NOT NULL,
	"image" "bytea" NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_logo_organization_id_system_id_pk" PRIMARY KEY("organization_id","system_id")
);
--> statement-breakpoint
CREATE TABLE "system_update" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"status" text NOT NULL,
	"message" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"website" text,
	"status_page_url" text,
	"security_url" text,
	"contact_name" text,
	"contact_email" text,
	"contact_phone" text,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "vendor_organization_id_name_key_unique" UNIQUE("organization_id","name_key")
);
--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "vendor_id" uuid;--> statement-breakpoint
ALTER TABLE "site_icon" ADD CONSTRAINT "site_icon_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_logo" ADD CONSTRAINT "system_logo_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_logo" ADD CONSTRAINT "system_logo_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_update" ADD CONSTRAINT "system_update_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_update" ADD CONSTRAINT "system_update_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor" ADD CONSTRAINT "vendor_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_update_organization_id_system_id_created_at_index" ON "system_update" USING btree ("organization_id","system_id","created_at");--> statement-breakpoint
ALTER TABLE "system" ADD CONSTRAINT "system_organization_id_vendor_id_vendor_organization_id_id_fk" FOREIGN KEY ("organization_id","vendor_id") REFERENCES "public"."vendor"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_organization_id_vendor_id_index" ON "system" USING btree ("organization_id","vendor_id");--> statement-breakpoint

grant select, insert, update, delete on "vendor", "system_logo" to palouse_app;--> statement-breakpoint
-- An update that was posted is never edited, only taken back.
grant select, insert, delete on "system_update" to palouse_app;--> statement-breakpoint
grant select, insert, update on "site_icon" to palouse_app;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['vendor', 'system_update', 'system_logo', 'site_icon'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;
