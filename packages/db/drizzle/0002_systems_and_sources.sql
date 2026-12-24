CREATE TABLE "app_source" (
	"app_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"repo_id" text NOT NULL,
	"full_name" text NOT NULL,
	"private" boolean NOT NULL,
	"branch" text NOT NULL,
	"folder" text NOT NULL,
	"commit" text NOT NULL,
	"detected" jsonb NOT NULL,
	"read_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "app_source_organization_id_app_id_pk" PRIMARY KEY("organization_id","app_id"),
	CONSTRAINT "app_source_organization_id_provider_repo_id_folder_unique" UNIQUE("organization_id","provider","repo_id","folder")
);
--> statement-breakpoint
CREATE TABLE "app_system" (
	"organization_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"classification" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "app_system_organization_id_app_id_system_id_pk" PRIMARY KEY("organization_id","app_id","system_id")
);
--> statement-breakpoint
CREATE TABLE "repo_inspection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"provider" text NOT NULL,
	"repo_id" text NOT NULL,
	"full_name" text NOT NULL,
	"private" boolean NOT NULL,
	"branch" text NOT NULL,
	"folder" text NOT NULL,
	"commit" text NOT NULL,
	"detected" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"installation_id" text NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_connection_organization_id_provider_installation_id_unique" UNIQUE("organization_id","provider","installation_id")
);
--> statement-breakpoint
CREATE TABLE "system" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"external_refs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "system_organization_id_name_key_unique" UNIQUE("organization_id","name_key")
);
--> statement-breakpoint
ALTER TABLE "app_source" ADD CONSTRAINT "app_source_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_source" ADD CONSTRAINT "app_source_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_system" ADD CONSTRAINT "app_system_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_system" ADD CONSTRAINT "app_system_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_system" ADD CONSTRAINT "app_system_organization_id_system_id_system_organization_id_id_fk" FOREIGN KEY ("organization_id","system_id") REFERENCES "public"."system"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_inspection" ADD CONSTRAINT "repo_inspection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_connection" ADD CONSTRAINT "source_connection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system" ADD CONSTRAINT "system_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_system_organization_id_system_id_index" ON "app_system" USING btree ("organization_id","system_id");--> statement-breakpoint
CREATE INDEX "repo_inspection_organization_id_created_at_index" ON "repo_inspection" USING btree ("organization_id","created_at");