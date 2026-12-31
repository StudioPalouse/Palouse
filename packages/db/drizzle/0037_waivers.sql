CREATE TABLE "waiver" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"finding_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"reason" text NOT NULL,
	"days" integer,
	"requested_by" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"note" text DEFAULT '' NOT NULL,
	"self" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waiver_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "waiver_ends" CHECK ((kind = 'accepted') = (days is not null) and (kind <> 'accepted' or state <> 'approved' or expires_at is not null))
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "finding_id" uuid;--> statement-breakpoint
ALTER TABLE "waiver" ADD CONSTRAINT "waiver_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiver" ADD CONSTRAINT "waiver_organization_id_finding_id_finding_organization_id_id_fk" FOREIGN KEY ("organization_id","finding_id") REFERENCES "public"."finding"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waiver_organization_id_finding_id_index" ON "waiver" USING btree ("organization_id","finding_id");--> statement-breakpoint
CREATE UNIQUE INDEX "waiver_one_waiting" ON "waiver" USING btree ("organization_id","finding_id") WHERE state = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "waiver_one_approved" ON "waiver" USING btree ("organization_id","finding_id") WHERE state = 'approved';--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_finding_id_finding_organization_id_id_fk" FOREIGN KEY ("organization_id","finding_id") REFERENCES "public"."finding"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
grant select, insert, update on "waiver" to palouse_app;--> statement-breakpoint
alter table "waiver" enable row level security;--> statement-breakpoint
alter table "waiver" force row level security;--> statement-breakpoint
create policy tenant on "waiver" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
