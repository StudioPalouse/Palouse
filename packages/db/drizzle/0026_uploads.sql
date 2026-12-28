ALTER TABLE "scan" ALTER COLUMN "repo_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "scan" ALTER COLUMN "full_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "scan" ALTER COLUMN "branch" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "scan" ADD COLUMN "upload_hash" text;--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_code" CHECK ((upload_hash is null) = (repo_id is not null and full_name is not null and branch is not null));