ALTER TABLE "app" ADD COLUMN "review_due_at" timestamp (3) with time zone DEFAULT now() + interval '180 days' NOT NULL;--> statement-breakpoint
ALTER TABLE "app" ADD COLUMN "reviewed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "app" ADD COLUMN "review_told" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "review_days" jsonb;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "left_at" timestamp (3) with time zone;--> statement-breakpoint
-- Apps and people from before this. Forced row-level security also hides rows from an owner who isn't a superuser, so
-- lift it for the change.
alter table "app" no force row level security;--> statement-breakpoint
alter table "person" no force row level security;--> statement-breakpoint
alter table "audit_event" no force row level security;--> statement-breakpoint
alter table "job" no force row level security;--> statement-breakpoint
-- Spread over the first period, so they don't all come due on one day. Nobody is asked about one right away.
update "app" set review_due_at = spread.due
from (
  select id, now() + interval '14 days' + (days - 14) * interval '1 day'
    * (row_number() over (partition by organization_id, risk_tier order by created_at, id))
    / (count(*) over (partition by organization_id, risk_tier)) as due
  from "app" cross join lateral (
    select case risk_tier when 'business-critical' then 90 when 'team' then 180 else 365 end as days
  ) tier
) spread
where spread.id = "app".id;--> statement-breakpoint
insert into "job" (organization_id, type, payload, run_at, key)
select organization_id, 'app_review', jsonb_build_object('appId', id), review_due_at - interval '14 days',
  'app_review:' || id || ':' || to_char(review_due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ':0'
from "app" where retired_at is null;--> statement-breakpoint
-- People who were removed before this was kept. The activity log says when, and they still have the same address.
update "person" set left_at = gone.at
from (
  select p.id, max(e.at) as at
  from "person" p
  join "user" u on u.email = p.email
  join "audit_event" e on e.organization_id = p.organization_id and e.entity_id = u.id and e.action = 'member.removed'
  where p.user_id is null
  group by p.id
) gone
where gone.id = "person".id;--> statement-breakpoint
alter table "job" force row level security;--> statement-breakpoint
alter table "audit_event" force row level security;--> statement-breakpoint
alter table "person" force row level security;--> statement-breakpoint
alter table "app" force row level security;
