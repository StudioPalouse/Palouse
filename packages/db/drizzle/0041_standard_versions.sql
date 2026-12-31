CREATE TABLE "standard_proposal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"standard_id" uuid,
	"based_on" integer,
	"content" jsonb NOT NULL,
	"reason" text NOT NULL,
	"proposed_by" text NOT NULL,
	"agent" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standard_proposal_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "standard_version" (
	"organization_id" uuid NOT NULL,
	"standard_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"proposal_id" uuid,
	"published_by" text,
	"published_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "standard_version_organization_id_standard_id_version_pk" PRIMARY KEY("organization_id","standard_id","version")
);
--> statement-breakpoint
ALTER TABLE "standard" ADD COLUMN "version" integer NOT NULL DEFAULT 1;--> statement-breakpoint
ALTER TABLE "standard" ALTER COLUMN "version" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "standard" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "standard_proposal" ADD CONSTRAINT "standard_proposal_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_proposal" ADD CONSTRAINT "standard_proposal_organization_id_standard_id_standard_organization_id_id_fk" FOREIGN KEY ("organization_id","standard_id") REFERENCES "public"."standard"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_version" ADD CONSTRAINT "standard_version_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_version" ADD CONSTRAINT "standard_version_organization_id_standard_id_standard_organization_id_id_fk" FOREIGN KEY ("organization_id","standard_id") REFERENCES "public"."standard"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "standard_proposal_organization_id_state_index" ON "standard_proposal" USING btree ("organization_id","state");--> statement-breakpoint
-- What's there becomes version 1. The owner has to see every organization's rows for that, which "force" stops.
alter table "standard" no force row level security;--> statement-breakpoint
insert into "standard_version" (organization_id, standard_id, version, content, published_at)
select organization_id, id, 1, jsonb_build_object('title', title, 'guidance', guidance), updated_at from "standard";--> statement-breakpoint
alter table "standard" force row level security;--> statement-breakpoint
revoke delete on "standard" from palouse_app;--> statement-breakpoint
grant select, insert on "standard_version" to palouse_app;--> statement-breakpoint
grant select, insert, update on "standard_proposal" to palouse_app;--> statement-breakpoint
alter table "standard_version" enable row level security;--> statement-breakpoint
alter table "standard_version" force row level security;--> statement-breakpoint
create policy tenant on "standard_version" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "standard_proposal" enable row level security;--> statement-breakpoint
alter table "standard_proposal" force row level security;--> statement-breakpoint
create policy tenant on "standard_proposal" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
