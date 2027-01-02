ALTER TABLE "finding" ADD COLUMN "standard" jsonb;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "standards" jsonb;--> statement-breakpoint
ALTER TABLE "scan_finding" ADD COLUMN "standard" jsonb;