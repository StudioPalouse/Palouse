ALTER TABLE "scan" DROP CONSTRAINT "scan_code";--> statement-breakpoint
ALTER TABLE "api_token" ADD COLUMN "app_id" uuid;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "outside_tool" text;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "results_hash" text;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "dropped_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_organization_id_app_id_app_organization_id_id_fk" FOREIGN KEY ("organization_id","app_id") REFERENCES "public"."app"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scan_results_once" ON "scan" USING btree ("organization_id","app_id","outside_tool","commit",coalesce("pull", 0),"results_hash","repo_id","branch","folder") WHERE kind = 'outside' and dropped_at is null;--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_app" CHECK ((scope = 'results:write') = (app_id is not null));--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_code" CHECK ((kind <> 'pull' or pull is not null) and (kind in ('pull', 'outside') or pull is null) and (kind not in ('pull', 'outside') or upload_hash is null) and (kind = 'outside') = (outside_tool is not null and results_hash is not null and commit is not null) and case when kind = 'url' then url is not null and upload_hash is null and repo_id is null and full_name is null and branch is null else url is null and (upload_hash is null) = (repo_id is not null and full_name is not null and branch is not null) end);