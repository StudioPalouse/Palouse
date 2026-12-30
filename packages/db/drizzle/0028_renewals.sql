ALTER TABLE "system" ADD COLUMN "renewal_date" date;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "notice_days" integer;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "cost_amount" bigint;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "cost_currency" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "cost_period" text;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "seats" integer;--> statement-breakpoint
ALTER TABLE "system" ADD COLUMN "contract_url" text;--> statement-breakpoint
ALTER TABLE "system" ADD CONSTRAINT "system_cost_whole" CHECK (num_nulls("system"."cost_amount", "system"."cost_currency", "system"."cost_period") in (0, 3));