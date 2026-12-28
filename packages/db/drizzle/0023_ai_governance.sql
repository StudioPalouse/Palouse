CREATE TABLE "ai_capability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"name" text NOT NULL,
	"ruling" text DEFAULT 'approved' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"request_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_council_member" (
	"organization_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "ai_council_member_organization_id_stage_id_user_id_pk" PRIMARY KEY("organization_id","stage_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "ai_council_stage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"rule" text DEFAULT 'any' NOT NULL,
	"lowest_risk" text DEFAULT 'low' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_council_stage_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_profile" (
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"risk_level" text DEFAULT 'medium' NOT NULL,
	"approved_at" timestamp (3) with time zone,
	"review_due" date,
	"expected_users" integer,
	"conditions" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_profile_organization_id_system_id_pk" PRIMARY KEY("organization_id","system_id")
);
--> statement-breakpoint
CREATE TABLE "ai_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"vendor" text,
	"url" text,
	"kind" text DEFAULT 'new_tool' NOT NULL,
	"system_id" uuid,
	"team_id" uuid,
	"requested_by" text NOT NULL,
	"capability" text NOT NULL,
	"business_case" text NOT NULL,
	"data_description" text DEFAULT '' NOT NULL,
	"expected_users" integer,
	"estimated_cost" text,
	"personal_data" boolean DEFAULT false NOT NULL,
	"confidential_data" boolean DEFAULT false NOT NULL,
	"write_access" boolean DEFAULT false NOT NULL,
	"autonomous" boolean DEFAULT false NOT NULL,
	"customer_facing" boolean DEFAULT false NOT NULL,
	"people_decisions" boolean DEFAULT false NOT NULL,
	"trains_on_data" text DEFAULT 'unknown' NOT NULL,
	"risk_level" text NOT NULL,
	"status" text DEFAULT 'in_review' NOT NULL,
	"conditions" text DEFAULT '' NOT NULL,
	"result_system_id" uuid,
	"decided_at" timestamp (3) with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_request_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_request_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"step_id" uuid,
	"stage" text,
	"type" text NOT NULL,
	"user_id" text NOT NULL,
	"comment" text DEFAULT '' NOT NULL,
	"conditions" text DEFAULT '' NOT NULL,
	"own" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_request_event_organization_id_request_id_number_unique" UNIQUE("organization_id","request_id","number")
);
--> statement-breakpoint
CREATE TABLE "ai_request_step" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"stage_id" uuid,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"rule" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"started_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "ai_request_step_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "ai_request_step_organization_id_request_id_position_unique" UNIQUE("organization_id","request_id","position")
);
--> statement-breakpoint
CREATE TABLE "ai_rollout" (
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"status" text NOT NULL,
	"adopted_at" timestamp (3) with time zone,
	CONSTRAINT "ai_rollout_organization_id_system_id_team_id_pk" PRIMARY KEY("organization_id","system_id","team_id")
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"day" date NOT NULL,
	"active_users" integer NOT NULL,
	"licensed_seats" integer,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_organization_id_system_id_day_unique" UNIQUE("organization_id","system_id","day")
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "ai_request_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_capability" ADD CONSTRAINT "ai_capability_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_capability" ADD CONSTRAINT "ai_capability_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_capability" ADD CONSTRAINT "ai_capability_organization_id_request_id_ai_request_organization_id_id_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."ai_request"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_council_member" ADD CONSTRAINT "ai_council_member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_council_member" ADD CONSTRAINT "ai_council_member_organization_id_stage_id_ai_council_stage_organization_id_id_fk" FOREIGN KEY ("organization_id","stage_id") REFERENCES "public"."ai_council_stage"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_council_member" ADD CONSTRAINT "ai_council_member_organization_id_user_id_member_organization_id_user_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."member"("organization_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_council_stage" ADD CONSTRAINT "ai_council_stage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_profile" ADD CONSTRAINT "ai_profile_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_profile" ADD CONSTRAINT "ai_profile_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request" ADD CONSTRAINT "ai_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request" ADD CONSTRAINT "ai_request_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request" ADD CONSTRAINT "ai_request_organization_id_team_id_team_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."team"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request" ADD CONSTRAINT "ai_request_organization_id_result_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","result_system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request_event" ADD CONSTRAINT "ai_request_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request_event" ADD CONSTRAINT "ai_request_event_organization_id_request_id_ai_request_organization_id_id_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."ai_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request_event" ADD CONSTRAINT "ai_request_event_organization_id_step_id_ai_request_step_organization_id_id_fk" FOREIGN KEY ("organization_id","step_id") REFERENCES "public"."ai_request_step"("organization_id","id") ON DELETE set null ("step_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request_step" ADD CONSTRAINT "ai_request_step_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request_step" ADD CONSTRAINT "ai_request_step_organization_id_request_id_ai_request_organization_id_id_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."ai_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_request_step" ADD CONSTRAINT "ai_request_step_organization_id_stage_id_ai_council_stage_organization_id_id_fk" FOREIGN KEY ("organization_id","stage_id") REFERENCES "public"."ai_council_stage"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_rollout" ADD CONSTRAINT "ai_rollout_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_rollout" ADD CONSTRAINT "ai_rollout_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_rollout" ADD CONSTRAINT "ai_rollout_organization_id_team_id_team_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."team"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_capability_organization_id_system_id_index" ON "ai_capability" USING btree ("organization_id","system_id");--> statement-breakpoint
CREATE INDEX "ai_council_member_user_id_index" ON "ai_council_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ai_request_organization_id_status_index" ON "ai_request" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "ai_request_organization_id_system_id_index" ON "ai_request" USING btree ("organization_id","system_id");--> statement-breakpoint
CREATE INDEX "ai_request_organization_id_result_system_id_index" ON "ai_request" USING btree ("organization_id","result_system_id");--> statement-breakpoint
CREATE INDEX "ai_request_event_organization_id_step_id_index" ON "ai_request_event" USING btree ("organization_id","step_id");--> statement-breakpoint
CREATE INDEX "ai_request_step_organization_id_stage_id_index" ON "ai_request_step" USING btree ("organization_id","stage_id");--> statement-breakpoint
CREATE INDEX "ai_rollout_organization_id_team_id_index" ON "ai_rollout" USING btree ("organization_id","team_id");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_ai_request_id_ai_request_organization_id_id_fk" FOREIGN KEY ("organization_id","ai_request_id") REFERENCES "public"."ai_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

grant select, insert, update, delete on "ai_council_stage", "ai_request_step", "ai_profile", "ai_capability", "ai_usage", "ai_rollout" to palouse_app;--> statement-breakpoint
-- Someone is in a stage or they aren't, so it's never changed.
grant select, insert, delete on "ai_council_member" to palouse_app;--> statement-breakpoint
-- A request is withdrawn, never deleted. It goes with the organization.
grant select, insert, update on "ai_request" to palouse_app;--> statement-breakpoint
-- What happened to a request can't be changed or taken out afterwards. When the stages are planned again, the foreign
-- key above empties step_id, and only that column.
grant select, insert on "ai_request_event" to palouse_app;--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['ai_council_stage', 'ai_council_member', 'ai_request', 'ai_request_step', 'ai_request_event', 'ai_profile', 'ai_capability', 'ai_usage', 'ai_rollout'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant on %I using (organization_id = app_organization_id()) with check (organization_id = app_organization_id())', t);
  end loop;
end $$;--> statement-breakpoint
-- Being on the council means needing two-step sign-in, so people can read their own rows before an organization is chosen.
create policy own_seats on "ai_council_member" for select using (user_id = app_user_id());
