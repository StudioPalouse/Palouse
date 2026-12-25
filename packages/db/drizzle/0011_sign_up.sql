CREATE TABLE "standard" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"guidance" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standard_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "reach" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "domain" text;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "require_two_step" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "onboarded_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "standard" ADD CONSTRAINT "standard_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_domain" ON "organization" USING btree ("domain") WHERE deleted_at is null;--> statement-breakpoint
-- Organizations that exist already have made these choices, or can on their settings page.
update "organization" set onboarded_at = now();--> statement-breakpoint
grant select, insert, update, delete on "standard" to palouse_app;--> statement-breakpoint
alter table "standard" enable row level security;--> statement-breakpoint
alter table "standard" force row level security;--> statement-breakpoint
create policy tenant on "standard" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
-- Signing up makes an organization. The tenant policy already limits it to the one id the transaction chose.
grant insert on "organization" to palouse_app;--> statement-breakpoint
-- Whoever proved that they own a work address can read the one organization that signed up with its domain.
create function app_sign_up_domain() returns text language sql stable
  as $$ select nullif(current_setting('app.sign_up_domain', true), '') $$;--> statement-breakpoint
create policy sign_up_domain on "organization" for select
  using (domain = app_sign_up_domain() and deleted_at is null);
