ALTER TABLE "app_source" ADD COLUMN "pushed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "ai_review_pushes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Each scan plans the next nightly look at its app. The ones that ended before now need a plan too.
-- Forced row-level security also hides rows from an owner who isn't a superuser, so lift it for the change.
alter table "scan" no force row level security;--> statement-breakpoint
alter table "app_source" no force row level security;--> statement-breakpoint
alter table "job" no force row level security;--> statement-breakpoint
insert into "job" (organization_id, type, payload, run_at, key)
select last.organization_id, 'scan_nightly', jsonb_build_object('appId', last.app_id, 'scanId', last.id),
  date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day 9 hours', 'scan_nightly:' || last.id
from (
  select distinct on (app_id) * from "scan" where kind = 'code' order by app_id, created_at desc
) last
join "app_source" source on source.organization_id = last.organization_id and source.app_id = last.app_id
  and source.repo_id = last.repo_id and source.branch = last.branch and source.folder = last.folder
where last.status in ('done', 'failed');--> statement-breakpoint
alter table "job" force row level security;--> statement-breakpoint
alter table "app_source" force row level security;--> statement-breakpoint
alter table "scan" force row level security;
