-- "Data it touches" was free text on each app. Each distinct name becomes one system.
-- Forced row-level security also hides rows from an owner who isn't a superuser, so lift it for the copy.
alter table "app_data_source" no force row level security;--> statement-breakpoint
insert into "system" (organization_id, name, name_key)
select distinct on (organization_id, key) organization_id, name, key
from (
  select organization_id, name, id,
    coalesce(nullif(lower(regexp_replace(normalize(name, nfkc), '[^[:alnum:]]', '', 'g')), ''), id::text) as key
  from "app_data_source"
) s
order by organization_id, key, id;--> statement-breakpoint
insert into "app_system" (organization_id, app_id, system_id, classification)
select distinct on (d.organization_id, d.app_id, s.id) d.organization_id, d.app_id, s.id, d.classification
from "app_data_source" d
join "system" s on s.organization_id = d.organization_id
  and s.name_key = coalesce(nullif(lower(regexp_replace(normalize(d.name, nfkc), '[^[:alnum:]]', '', 'g')), ''), d.id::text)
-- If an app listed the same system twice, keep the more sensitive entry.
order by d.organization_id, d.app_id, s.id,
  array_position(array['regulated', 'confidential', 'internal', 'public'], d.classification);--> statement-breakpoint

grant select, insert, update, delete on "system", "app_system", "source_connection", "repo_inspection", "app_source" to palouse_app;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['system', 'app_system', 'source_connection', 'repo_inspection', 'app_source'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;
