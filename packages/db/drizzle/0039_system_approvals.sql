CREATE TABLE "system_approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"classification" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"requested_by" text,
	"requested_at" timestamp (3) with time zone,
	"reason" text DEFAULT '' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"note" text DEFAULT '' NOT NULL,
	"self" boolean DEFAULT false NOT NULL,
	"withdrawn_by" text,
	"withdrawn_at" timestamp (3) with time zone,
	"withdrawn_note" text DEFAULT '' NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_approval_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "system_approval_given" CHECK (state <> 'approved' or (requested_by is not null and reason <> '' and classification is not null and decided_by is not null and decided_at is not null))
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "system_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "needs_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "approval_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "system_approval" ADD CONSTRAINT "system_approval_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_approval" ADD CONSTRAINT "system_approval_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_approval" ADD CONSTRAINT "system_approval_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_approval_organization_id_system_id_index" ON "system_approval" USING btree ("organization_id","system_id");--> statement-breakpoint
CREATE UNIQUE INDEX "system_approval_current" ON "system_approval" USING btree ("organization_id","app_id","system_id") WHERE ended_at is null;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_id_system_approval_id_system_approval_organization_id_id_fk" FOREIGN KEY ("organization_id","system_approval_id") REFERENCES "public"."system_approval"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
grant select, insert, update on "system_approval" to palouse_app;--> statement-breakpoint
alter table "system_approval" enable row level security;--> statement-breakpoint
alter table "system_approval" force row level security;--> statement-breakpoint
create policy tenant on "system_approval" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
