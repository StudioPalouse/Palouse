ALTER TABLE "app_source" ADD COLUMN "check_state" text;--> statement-breakpoint
ALTER TABLE "app_source" ADD COLUMN "check_required" boolean;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "check_run_id" text;--> statement-breakpoint
ALTER TABLE "source_connection" ADD COLUMN "missing_permissions" text[];