CREATE TABLE "finding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"confidence" text NOT NULL,
	"rule_id" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"path" text NOT NULL,
	"line" integer,
	"snippet" jsonb,
	"package" jsonb,
	"link" text,
	"tools" jsonb NOT NULL,
	"state" text NOT NULL,
	"first_seen_at" timestamp (3) with time zone NOT NULL,
	"last_seen_at" timestamp (3) with time zone NOT NULL,
	"last_scan_id" uuid NOT NULL,
	CONSTRAINT "finding_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "finding_organization_id_app_id_fingerprint_unique" UNIQUE("organization_id","app_id","fingerprint")
);
--> statement-breakpoint
CREATE TABLE "finding_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"finding_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"type" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text NOT NULL,
	"requested_by" text,
	"repo_id" text NOT NULL,
	"full_name" text NOT NULL,
	"branch" text NOT NULL,
	"folder" text NOT NULL,
	"commit" text,
	"error" text,
	"notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"files" integer,
	"vulnerability_data_at" timestamp (3) with time zone,
	"counts" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "scan_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "scan_run" (
	"organization_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"version" text NOT NULL,
	"ok" boolean NOT NULL,
	"ms" integer NOT NULL,
	"error" text,
	CONSTRAINT "scan_run_organization_id_scan_id_tool_pk" PRIMARY KEY("organization_id","scan_id","tool")
);
--> statement-breakpoint
ALTER TABLE "finding" ADD CONSTRAINT "finding_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding" ADD CONSTRAINT "finding_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding" ADD CONSTRAINT "finding_organization_id_last_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","last_scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding_event" ADD CONSTRAINT "finding_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding_event" ADD CONSTRAINT "finding_event_organization_id_finding_id_finding_organization_id_id_fk" FOREIGN KEY ("organization_id","finding_id") REFERENCES "public"."finding"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding_event" ADD CONSTRAINT "finding_event_organization_id_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_run" ADD CONSTRAINT "scan_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_run" ADD CONSTRAINT "scan_run_organization_id_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finding_event_organization_id_finding_id_index" ON "finding_event" USING btree ("organization_id","finding_id");--> statement-breakpoint
CREATE INDEX "scan_organization_id_app_id_created_at_index" ON "scan" USING btree ("organization_id","app_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scan_one_active" ON "scan" USING btree ("organization_id","app_id") WHERE status in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "scan_queue" ON "scan" USING btree ("created_at") WHERE status in ('queued', 'running');--> statement-breakpoint

grant select, insert, update on "scan", "finding" to palouse_app;--> statement-breakpoint
grant select, insert on "scan_run", "finding_event" to palouse_app;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['scan', 'scan_run', 'finding', 'finding_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;--> statement-breakpoint
-- The worker has to see that something is waiting before it knows whose it is. It can only read unfinished
-- scans this way. Taking one, and everything after that, happens inside its organization.
create policy waiting on "scan" for select
  using (current_setting('app.worker', true) = 'on' and status in ('queued', 'running'));
