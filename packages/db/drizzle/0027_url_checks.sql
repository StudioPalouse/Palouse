ALTER TABLE "scan" DROP CONSTRAINT "scan_code";--> statement-breakpoint
DROP INDEX "scan_one_active";--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "kind" text DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "url" text;--> statement-breakpoint
CREATE UNIQUE INDEX "scan_one_active" ON "scan" USING btree ("organization_id","app_id","kind") WHERE status in ('queued', 'running');--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_code" CHECK (case when kind = 'url' then url is not null and upload_hash is null and repo_id is null and full_name is null and branch is null else url is null and (upload_hash is null) = (repo_id is not null and full_name is not null and branch is not null) end);