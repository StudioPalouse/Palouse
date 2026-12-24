ALTER TABLE "organization" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "two_step_skip_until" timestamp (3) with time zone;--> statement-breakpoint
-- Whoever already set it up has no reason to put it off later.
update "user" set two_step_skip_until = now() where two_factor_enabled;--> statement-breakpoint

-- Erases organizations deleted more than six months ago, and accounts that belonged to nothing else.
-- The app can call this but can't choose what goes: only the date decides. Forced row-level security applies to
-- an owner who isn't a superuser too, so the owner gets a policy for exactly these rows, and memberships are
-- read the same way the app does. Everything inside an organization goes with it through its foreign keys.
do $$ begin
  execute format('create policy erase_deleted on "organization" to %I using (deleted_at < now() - interval ''6 months'')', current_user);
end $$;--> statement-breakpoint
create function erase_deleted_organizations() returns integer language plpgsql security definer set search_path = pg_catalog, public
  as $$
declare
  org uuid;
  someone text;
  people text[];
  erased integer := 0;
begin
  for org in select id from public.organization where deleted_at < now() - interval '6 months' loop
    perform set_config('app.organization_id', org::text, true);
    select coalesce(array_agg(user_id), '{}') into people from public.member where organization_id = org;
    delete from public.organization where id = org;
    perform set_config('app.organization_id', '', true);
    foreach someone in array people loop
      perform set_config('app.user_id', someone, true);
      if not exists (select from public.member where user_id = someone) then
        delete from public."user" where id = someone;
      end if;
    end loop;
    perform set_config('app.user_id', '', true);
    erased := erased + 1;
  end loop;
  return erased;
end $$;--> statement-breakpoint
revoke all on function erase_deleted_organizations() from public;--> statement-breakpoint
grant execute on function erase_deleted_organizations() to palouse_app;
