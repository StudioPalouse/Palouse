CREATE SCHEMA "staff";
--> statement-breakpoint
CREATE TABLE "staff"."action" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"staff_id" text NOT NULL,
	"staff_name" text NOT NULL,
	"action" text NOT NULL,
	"organization_id" uuid,
	"target" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "suspended_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "action_at_index" ON "staff"."action" USING btree ("at");--> statement-breakpoint
CREATE INDEX "action_organization_id_at_index" ON "staff"."action" USING btree ("organization_id","at");--> statement-breakpoint
CREATE INDEX "security_event_user_id_at_index" ON "security_event" USING btree ("user_id","at");--> statement-breakpoint

-- The admin portal connects as palouse_staff, a login of its own that src/migrate.ts creates. Staff accounts are
-- copies of the sign-in tables in a schema that palouse_app can't open, so nobody who takes over the customer app
-- can make themselves staff.
grant usage on schema staff, public to palouse_staff;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['user', 'session', 'account', 'verification', 'two_factor', 'attempt', 'security_event'] loop
    execute format('create table staff.%I (like public.%I including all)', t, t);
  end loop;
  foreach t in array array['session', 'account', 'two_factor'] loop
    execute format('alter table staff.%I add foreign key (user_id) references staff."user" (id) on delete cascade', t);
  end loop;
end $$;--> statement-breakpoint
grant select, insert, update, delete on staff."user", staff.session, staff.account, staff.verification, staff.two_factor, staff.attempt to palouse_staff;--> statement-breakpoint
grant insert on staff.security_event to palouse_staff;--> statement-breakpoint
grant select, insert on staff.action to palouse_staff;--> statement-breakpoint
create function staff.delete_old_security_events() returns void language sql security definer set search_path = pg_catalog
  as $$ delete from staff.security_event where at < now() - interval '1 year' $$;--> statement-breakpoint
revoke all on function staff.delete_old_security_events() from public;--> statement-breakpoint
grant execute on function staff.delete_old_security_events() to palouse_staff;--> statement-breakpoint

-- What staff can see of customers, column by column: who they are and whether Palouse works for them. Nothing here
-- lets them read findings, code, repos, app names, passwords or session tokens.
grant select on organization, member to palouse_staff;--> statement-breakpoint
grant select (id, name, email, two_factor_enabled, created_at) on "user" to palouse_staff;--> statement-breakpoint
grant select (id, organization_id, retired_at) on app to palouse_staff;--> statement-breakpoint
grant select (id, organization_id, status, error, created_at, started_at, finished_at) on scan to palouse_staff;--> statement-breakpoint
grant select (at, type, ok, user_id) on security_event to palouse_staff;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['organization', 'member', 'app', 'scan'] loop
    execute format('create policy staff on %I for select to palouse_staff using (true)', t);
  end loop;
end $$;--> statement-breakpoint

-- What they can change. Organizations and scans still go through the tenant policy, so one at a time.
grant update (domain, deleted_at, suspended_at) on organization to palouse_staff;--> statement-breakpoint
grant update (status, error, finished_at, lease_until) on scan to palouse_staff;--> statement-breakpoint
grant update (two_factor_enabled, two_step_skip_until) on "user" to palouse_staff;--> statement-breakpoint
grant select (user_id), delete on session, two_factor to palouse_staff;--> statement-breakpoint
-- Every change is added to the customer's own activity log. Staff can continue its chain, but not read what it says.
grant select (organization_id, seq, hash), insert on audit_event to palouse_staff;
