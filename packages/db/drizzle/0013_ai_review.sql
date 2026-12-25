ALTER TABLE "finding" ADD COLUMN "review" jsonb;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "ai_review" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "review" jsonb;