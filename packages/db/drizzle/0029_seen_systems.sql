CREATE TABLE "seen_host" (
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"host" text NOT NULL,
	"places" jsonb NOT NULL,
	CONSTRAINT "seen_host_organization_id_app_id_host_pk" PRIMARY KEY("organization_id","app_id","host")
);
--> statement-breakpoint
CREATE TABLE "seen_system" (
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"signs" jsonb NOT NULL,
	"dismissed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "seen_system_organization_id_app_id_name_key_pk" PRIMARY KEY("organization_id","app_id","name_key")
);
--> statement-breakpoint
CREATE TABLE "system_alias" (
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"system_id" uuid NOT NULL,
	CONSTRAINT "system_alias_organization_id_kind_value_pk" PRIMARY KEY("organization_id","kind","value")
);
--> statement-breakpoint
ALTER TABLE "app_system" ADD COLUMN "missing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "seen_host" ADD CONSTRAINT "seen_host_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seen_host" ADD CONSTRAINT "seen_host_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seen_system" ADD CONSTRAINT "seen_system_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seen_system" ADD CONSTRAINT "seen_system_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_alias" ADD CONSTRAINT "system_alias_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_alias" ADD CONSTRAINT "system_alias_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_alias_organization_id_system_id_index" ON "system_alias" USING btree ("organization_id","system_id");--> statement-breakpoint

grant select, insert, update, delete on "seen_system", "seen_host", "system_alias" to palouse_app;--> statement-breakpoint
alter table "seen_system" enable row level security;--> statement-breakpoint
alter table "seen_system" force row level security;--> statement-breakpoint
create policy tenant on "seen_system" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "seen_host" enable row level security;--> statement-breakpoint
alter table "seen_host" force row level security;--> statement-breakpoint
create policy tenant on "seen_host" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "system_alias" enable row level security;--> statement-breakpoint
alter table "system_alias" force row level security;--> statement-breakpoint
create policy tenant on "system_alias" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
