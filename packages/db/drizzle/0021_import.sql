CREATE TABLE "identity_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"tenant_id" text NOT NULL,
	"connected_by" text,
	"last_checked_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_connection_organization_id_provider_unique" UNIQUE("organization_id","provider")
);
--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "checklist_dismissed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "identity_connection" ADD CONSTRAINT "identity_connection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_connection" ADD CONSTRAINT "identity_connection_connected_by_user_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

grant select, insert, update, delete on "identity_connection" to palouse_app;--> statement-breakpoint
alter table "identity_connection" enable row level security;--> statement-breakpoint
alter table "identity_connection" force row level security;--> statement-breakpoint
create policy tenant on "identity_connection" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
