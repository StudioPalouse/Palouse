CREATE TABLE "pull_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"pushed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "pull_request_organization_id_app_id_number_unique" UNIQUE("organization_id","app_id","number")
);
--> statement-breakpoint
CREATE TABLE "scan_finding" (
	"organization_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"confidence" text NOT NULL,
	"reach" text,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"path" text NOT NULL,
	"line" integer,
	"snippet" jsonb,
	"link" text,
	CONSTRAINT "scan_finding_organization_id_scan_id_fingerprint_pk" PRIMARY KEY("organization_id","scan_id","fingerprint")
);
--> statement-breakpoint
ALTER TABLE "scan" DROP CONSTRAINT "scan_code";--> statement-breakpoint
DROP INDEX "scan_one_active";--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "pull" integer;--> statement-breakpoint
ALTER TABLE "pull_request" ADD CONSTRAINT "pull_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request" ADD CONSTRAINT "pull_request_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_finding" ADD CONSTRAINT "scan_finding_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_finding" ADD CONSTRAINT "scan_finding_organization_id_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scan_one_active" ON "scan" USING btree ("organization_id","app_id","kind",coalesce("pull", 0)) WHERE status in ('queued', 'running');--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_code" CHECK ((kind = 'pull') = (pull is not null) and (kind <> 'pull' or upload_hash is null) and case when kind = 'url' then url is not null and upload_hash is null and repo_id is null and full_name is null and branch is null else url is null and (upload_hash is null) = (repo_id is not null and full_name is not null and branch is not null) end);--> statement-breakpoint
grant select, insert, update on "pull_request" to palouse_app;--> statement-breakpoint
-- What a scan found in a pull request never changes. Deleting an app or an organization still takes it along.
grant select, insert on "scan_finding" to palouse_app;--> statement-breakpoint
alter table "pull_request" enable row level security;--> statement-breakpoint
alter table "pull_request" force row level security;--> statement-breakpoint
create policy tenant on "pull_request" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "scan_finding" enable row level security;--> statement-breakpoint
alter table "scan_finding" force row level security;--> statement-breakpoint
create policy tenant on "scan_finding" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
