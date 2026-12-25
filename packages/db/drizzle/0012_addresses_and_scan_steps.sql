ALTER TABLE "scan" ADD COLUMN "step" text;--> statement-breakpoint
-- Organizations that signed up have a slug like "ridgeline-1a2b3c4d". It's part of their web address now, so take
-- the end off where that leaves a name nobody else has. RESERVED_SLUGS in packages/schemas says why some can't.
with short as (
  select id, regexp_replace(slug, '-[0-9a-f]{8}$', '') as slug from "organization"
  where slug like '%-' || left(id::text, 8)
)
update "organization" o set slug = short.slug from short
where o.id = short.id
  and not exists (select 1 from "organization" other where other.slug = short.slug)
  and (select count(*) from short same where same.slug = short.slug) = 1
  and short.slug not in (
    'sign-in', 'sign-up', 'forgot-password', 'reset-password', 'invite', 'welcome', 'two-step', 'no-organization',
    'apps', 'findings', 'scans', 'policies', 'systems', 'members', 'activity', 'account', 'organization',
    'security', 'ai-policy', 'api', 'assets', 'healthz', 'mcp', 'oauth', 'well-known',
    'admin', 'billing', 'design-systems', 'docs', 'help', 'new', 'releases', 'settings', 'status', 'support'
  );
