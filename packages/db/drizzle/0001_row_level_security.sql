-- The app connects as palouse_app, which owns nothing and can't bypass these policies.
-- The role is created by src/migrate.ts, which knows its password.
revoke all on schema public from public;--> statement-breakpoint
grant usage on schema public to palouse_app;--> statement-breakpoint

create function app_organization_id() returns uuid language sql stable
  as $$ select nullif(current_setting('app.organization_id', true), '')::uuid $$;--> statement-breakpoint
create function app_user_id() returns text language sql stable
  as $$ select nullif(current_setting('app.user_id', true), '') $$;--> statement-breakpoint
create function app_invitation_hash() returns text language sql stable
  as $$ select nullif(current_setting('app.invitation_hash', true), '') $$;--> statement-breakpoint

-- Sign-in tables have no tenant.
grant select, insert, update, delete on "user", "session", "account", "verification" to palouse_app;--> statement-breakpoint

grant select, update on "organization" to palouse_app;--> statement-breakpoint
grant select, insert, update, delete on "member", "invitation", "team", "person", "app", "app_data_source" to palouse_app;--> statement-breakpoint
-- Insert and read only: the app can't rewrite its own history.
grant select, insert on "audit_event" to palouse_app;--> statement-breakpoint

do $$
declare t text;
begin
  foreach t in array array['member', 'invitation', 'team', 'person', 'app', 'app_data_source', 'audit_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;--> statement-breakpoint

-- Before an organization is chosen: people can read their own memberships and those organizations...
create policy own_memberships on "member" for select using (user_id = app_user_id());--> statement-breakpoint
alter table "organization" enable row level security;--> statement-breakpoint
alter table "organization" force row level security;--> statement-breakpoint
create policy tenant on "organization" using (id = app_organization_id()) with check (id = app_organization_id());--> statement-breakpoint
create policy own_organizations on "organization" for select
  using (id in (select organization_id from "member" where user_id = app_user_id()));--> statement-breakpoint
-- ...and whoever holds an invitation link can read that one invitation.
create policy invitation_link on "invitation" for select using (token_hash = app_invitation_hash());
