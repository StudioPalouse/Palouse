CREATE TABLE "attempt" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "security_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"ok" boolean NOT NULL,
	"user_id" text,
	"email" text,
	"ip" text,
	"user_agent" text,
	"detail" text
);
--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "invited_by" text;--> statement-breakpoint
CREATE INDEX "security_event_at_index" ON "security_event" USING btree ("at");--> statement-breakpoint
-- Neither table belongs to one organization: they're about signing in, which comes before choosing one.
grant select, insert, update, delete on "attempt" to palouse_app;--> statement-breakpoint
-- Insert only. Someone who took over the app can't read, change or remove the record of how.
grant insert on "security_event" to palouse_app;--> statement-breakpoint
create function delete_old_security_events() returns void language sql security definer set search_path = pg_catalog, public
  as $$ delete from public.security_event where at < now() - interval '1 year' $$;--> statement-breakpoint
revoke all on function delete_old_security_events() from public;--> statement-breakpoint
grant execute on function delete_old_security_events() to palouse_app;
