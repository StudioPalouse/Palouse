-- A finding about a package is now followed by its major version too, because an app can have several copies.
-- Rename the ones already stored the same way packages/sarif does, so their history carries on.
-- Forced row-level security also hides rows from an owner who isn't a superuser, so lift it for the change.
alter table "finding" no force row level security;--> statement-breakpoint
update "finding" set fingerprint = encode(sha256(convert_to(
  '[' || to_json(rule_id)::text || ',' || to_json(path)::text || ',' || to_json(
    case when path ~ '\.(json|ya?ml|lock)$' and path !~ 'poetry|uv|pdm|Pipfile'
      then lower(package->>'name')
      else regexp_replace(lower(package->>'name'), '[-_.]+', '-', 'g') end
  )::text || ',' || to_json(coalesce(substring(package->>'version' from '^v?(\d+)'), package->>'version'))::text || ']',
  'UTF8')), 'hex')
where category = 'dependencies' and package is not null;--> statement-breakpoint
alter table "finding" force row level security;
