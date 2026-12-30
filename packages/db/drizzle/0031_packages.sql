CREATE TABLE "app_package" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"ecosystem" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"version" text NOT NULL,
	"path" text NOT NULL,
	"direct" boolean,
	"dev" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "package_list" (
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"listed_at" timestamp (3) with time zone NOT NULL,
	"missing" jsonb NOT NULL,
	"cut" boolean NOT NULL,
	CONSTRAINT "package_list_organization_id_app_id_pk" PRIMARY KEY("organization_id","app_id")
);
--> statement-breakpoint
ALTER TABLE "app_package" ADD CONSTRAINT "app_package_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_package" ADD CONSTRAINT "app_package_organization_id_app_id_package_list_organization_id_app_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."package_list"("organization_id","app_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_list" ADD CONSTRAINT "package_list_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_list" ADD CONSTRAINT "package_list_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_package_organization_id_app_id_index" ON "app_package" USING btree ("organization_id","app_id");--> statement-breakpoint
CREATE INDEX "app_package_organization_id_name_key_index" ON "app_package" USING btree ("organization_id","name_key");--> statement-breakpoint

grant select, insert, update, delete on "package_list", "app_package" to palouse_app;--> statement-breakpoint
alter table "package_list" enable row level security;--> statement-breakpoint
alter table "package_list" force row level security;--> statement-breakpoint
create policy tenant on "package_list" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());--> statement-breakpoint
alter table "app_package" enable row level security;--> statement-breakpoint
alter table "app_package" force row level security;--> statement-breakpoint
create policy tenant on "app_package" using (organization_id = app_organization_id()) with check (organization_id = app_organization_id());
