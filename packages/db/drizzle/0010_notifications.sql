CREATE TABLE "notification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"app_id" uuid,
	"scan_id" uuid,
	"detail" text,
	"read_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_organization_id_user_id_created_at_index" ON "notification" USING btree ("organization_id","user_id","created_at");--> statement-breakpoint
grant select, insert, update on "notification" to palouse_app;--> statement-breakpoint
alter table "notification" enable row level security;--> statement-breakpoint
alter table "notification" force row level security;--> statement-breakpoint
create policy tenant on "notification" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
-- Deleted after 90 days, by date only. The policy is for an owner who isn't a superuser.
do $$ begin
  execute format('create policy delete_old on "notification" to %I using (created_at < now() - interval ''90 days'')', current_user);
end $$;--> statement-breakpoint
create function delete_old_notifications() returns void language sql security definer set search_path = pg_catalog, public
  as $$ delete from public.notification where created_at < now() - interval '90 days' $$;--> statement-breakpoint
revoke all on function delete_old_notifications() from public;--> statement-breakpoint
grant execute on function delete_old_notifications() to palouse_app;
