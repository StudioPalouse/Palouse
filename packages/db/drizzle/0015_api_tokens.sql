CREATE TABLE "api_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"scope" text NOT NULL,
	"hash" text NOT NULL,
	"ending" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"last_used_at" timestamp (3) with time zone,
	CONSTRAINT "api_token_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_organization_id_user_id_member_organization_id_user_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."member"("organization_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_token_organization_id_user_id_index" ON "api_token" USING btree ("organization_id","user_id");--> statement-breakpoint
grant select, insert, update, delete on "api_token" to palouse_app;--> statement-breakpoint
alter table "api_token" enable row level security;--> statement-breakpoint
alter table "api_token" force row level security;--> statement-breakpoint
create policy tenant on "api_token" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
-- A request with a token doesn't say whose it is. Whoever sends one can read that one row, by its hash.
create function app_token_hash() returns text language sql stable
  as $$ select nullif(current_setting('app.token_hash', true), '') $$;--> statement-breakpoint
create policy token_sent on "api_token" for select using (hash = app_token_hash());--> statement-breakpoint
-- Signing someone out everywhere has to end their tokens too. Staff can see whose there are, and nothing else about them.
grant select (organization_id, user_id), delete on "api_token" to palouse_staff;
