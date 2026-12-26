CREATE TABLE "app_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"audience" text NOT NULL,
	"owner_id" uuid,
	"systems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ticket_url" text,
	"status" text NOT NULL,
	"risk_tier" text,
	"requested_by" text NOT NULL,
	"app_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_request_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "app_request_organization_id_app_id_unique" UNIQUE("organization_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "app_request_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"type" text NOT NULL,
	"user_id" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"risk_tier" text,
	"own" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_request_event_organization_id_request_id_version_unique" UNIQUE("organization_id","request_id","version")
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "app_request" ADD CONSTRAINT "app_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_request" ADD CONSTRAINT "app_request_organization_id_owner_id_person_organization_id_id_fk" FOREIGN KEY ("organization_id","owner_id") REFERENCES "public"."person"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_request" ADD CONSTRAINT "app_request_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_request_event" ADD CONSTRAINT "app_request_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_request_event" ADD CONSTRAINT "app_request_event_organization_id_request_id_app_request_organization_id_id_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."app_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_request_organization_id_requested_by_index" ON "app_request" USING btree ("organization_id","requested_by");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_request_id_app_request_organization_id_id_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."app_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
grant select, insert, update on "app_request" to palouse_app;--> statement-breakpoint
-- What people wrote and decided is only ever added to.
grant select, insert on "app_request_event" to palouse_app;--> statement-breakpoint
alter table "app_request" enable row level security;--> statement-breakpoint
alter table "app_request" force row level security;--> statement-breakpoint
create policy tenant on "app_request" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "app_request_event" enable row level security;--> statement-breakpoint
alter table "app_request_event" force row level security;--> statement-breakpoint
create policy tenant on "app_request_event" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
