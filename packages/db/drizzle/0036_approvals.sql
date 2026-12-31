CREATE TABLE "approval_decision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"reviewer" text NOT NULL,
	"decision" text NOT NULL,
	"note" text NOT NULL,
	"self" boolean NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "approval_decision_organization_id_request_id_reviewer_unique" UNIQUE("organization_id","request_id","reviewer")
);
--> statement-breakpoint
CREATE TABLE "approval_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"code" text NOT NULL,
	"risk_tier" text NOT NULL,
	"policy_version" integer,
	"requested_by" text NOT NULL,
	"note" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"decided_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_request_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "self_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_decision" ADD CONSTRAINT "approval_decision_request_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "public"."approval_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_organization_id_scan_id_scan_organization_id_id_fk" FOREIGN KEY ("organization_id","scan_id") REFERENCES "public"."scan"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_request_organization_id_app_id_created_at_index" ON "approval_request" USING btree ("organization_id","app_id","created_at");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_approval_id_approval_request_organization_id_id_fk" FOREIGN KEY ("organization_id","approval_id") REFERENCES "public"."approval_request"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
grant select, insert, update on "approval_request" to palouse_app;--> statement-breakpoint
-- What a reviewer said never changes. Deleting an app or an organization still takes it along.
grant select, insert on "approval_decision" to palouse_app;--> statement-breakpoint
alter table "approval_request" enable row level security;--> statement-breakpoint
alter table "approval_request" force row level security;--> statement-breakpoint
create policy tenant on "approval_request" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "approval_decision" enable row level security;--> statement-breakpoint
alter table "approval_decision" force row level security;--> statement-breakpoint
create policy tenant on "approval_decision" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
