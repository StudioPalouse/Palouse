CREATE TABLE "job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"key" text DEFAULT gen_random_uuid()::text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"run_at" timestamp (3) with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp (3) with time zone,
	"error" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "job_organization_id_key_unique" UNIQUE NULLS NOT DISTINCT("organization_id","key")
);
--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_queue" ON "job" USING btree ("run_at") WHERE status in ('queued', 'running');--> statement-breakpoint
grant select, insert, update on "job" to palouse_app;--> statement-breakpoint
alter table "job" enable row level security;--> statement-breakpoint
alter table "job" force row level security;--> statement-breakpoint
create policy tenant on "job" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
-- As with scans, the queue has to see that something is waiting before it knows whose it is.
create policy waiting on "job" for select
  using (current_setting('app.worker', true) = 'on' and status in ('queued', 'running'));--> statement-breakpoint
-- Work that belongs to no organization, like the daily clean-up.
create policy palouse_own on "job"
  using (current_setting('app.worker', true) = 'on' and organization_id is null)
  with check (current_setting('app.worker', true) = 'on' and organization_id is null);--> statement-breakpoint
do $$ begin
  execute format('create policy delete_old on "job" to %I using (true)', current_user);
end $$;--> statement-breakpoint
create function delete_old_jobs() returns void language sql security definer set search_path = pg_catalog, public
  as $$ delete from public.job where (status = 'done' and finished_at < now() - interval '7 days')
    or (status = 'failed' and finished_at < now() - interval '90 days') $$;--> statement-breakpoint
revoke all on function delete_old_jobs() from public;--> statement-breakpoint
grant execute on function delete_old_jobs() to palouse_app;--> statement-breakpoint
-- Staff can see that a job failed and for which customer, but not what it was about or why.
grant select (id, organization_id, type, status, attempts, run_at, created_at, finished_at) on "job" to palouse_staff;--> statement-breakpoint
create policy staff on "job" for select to palouse_staff using (true);
