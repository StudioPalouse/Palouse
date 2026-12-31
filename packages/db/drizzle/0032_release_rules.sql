CREATE TABLE "policy" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "policy_evaluation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"scan_id" uuid,
	"reason" text NOT NULL,
	"policy_version" integer,
	"rules" jsonb NOT NULL,
	"facts" jsonb NOT NULL,
	"outcome" text NOT NULL,
	"checks" jsonb NOT NULL,
	"at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "policy_version" (
	"organization_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"yaml" text NOT NULL,
	"rules" jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"published_by" text NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "policy_version_organization_id_version_pk" PRIMARY KEY("organization_id","version")
);
--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "decision" text;--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "decided_by" text;--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "decided_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "policy" ADD CONSTRAINT "policy_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy" ADD CONSTRAINT "policy_organization_id_version_policy_version_organization_id_version_fk" FOREIGN KEY ("organization_id","version") REFERENCES "public"."policy_version"("organization_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_evaluation" ADD CONSTRAINT "policy_evaluation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_evaluation" ADD CONSTRAINT "policy_evaluation_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_evaluation" ADD CONSTRAINT "policy_evaluation_organization_id_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_evaluation" ADD CONSTRAINT "policy_evaluation_organization_id_policy_version_policy_version_organization_id_version_fk" FOREIGN KEY ("organization_id","policy_version") REFERENCES "public"."policy_version"("organization_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_version" ADD CONSTRAINT "policy_version_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "policy_evaluation_organization_id_app_id_at_index" ON "policy_evaluation" USING btree ("organization_id","app_id","at");--> statement-breakpoint

grant select, insert, update on "policy" to palouse_app;--> statement-breakpoint
-- What was published and what it led to never changes. Deleting an organization or an app still takes these along.
grant select, insert on "policy_version", "policy_evaluation" to palouse_app;--> statement-breakpoint
alter table "policy" enable row level security;--> statement-breakpoint
alter table "policy" force row level security;--> statement-breakpoint
create policy tenant on "policy" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "policy_version" enable row level security;--> statement-breakpoint
alter table "policy_version" force row level security;--> statement-breakpoint
create policy tenant on "policy_version" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "policy_evaluation" enable row level security;--> statement-breakpoint
alter table "policy_evaluation" force row level security;--> statement-breakpoint
create policy tenant on "policy_evaluation" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
