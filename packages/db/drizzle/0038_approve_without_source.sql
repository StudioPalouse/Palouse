ALTER TABLE "approval_request" ALTER COLUMN "scan_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_request" ADD COLUMN "details" jsonb;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_about" CHECK ((scan_id is null) = (details is not null));