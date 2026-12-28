ALTER TABLE "app_source" ADD COLUMN "problem" text;--> statement-breakpoint
ALTER TABLE "source_connection" ADD COLUMN "removed_at" timestamp (3) with time zone;--> statement-breakpoint

-- A signed message from GitHub names an installation, and not whose it is. More than one organization can have it.
-- This only finds their connections. What happens next runs inside each organization.
create policy installation on "source_connection" for select
  using (installation_id = nullif(current_setting('app.installation_id', true), ''));
