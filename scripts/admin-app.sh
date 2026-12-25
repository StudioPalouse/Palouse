#!/usr/bin/env bash
# Sets up the Fly app for the admin portal at admin.palouse.ai: scripts/admin-app.sh
# Safe to run again: it only adds what's missing. Deploy afterwards with scripts/deploy.sh prod.
set -euo pipefail
cd "$(dirname "$0")/.."
app="palouse-prod-admin" release="palouse-prod-release" db="palouse-prod-db" host="admin.palouse.ai"
json() { node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")) ?? []; console.log(eval(process.argv[1]) ?? "")' "$1"; }
has() { [ "$(fly secrets list -a "$1" --json | json "d.some((s) => (s.name ?? s.Name) === '$2')")" = true ]; }

exists=$(fly apps list --json | json "d.some((a) => (a.Name ?? a.name) === '$app')")
[ "$exists" = true ] || fly apps create "$app" --org palouse

# Its own database login, which the next deploy creates. Both apps need it, so a missing one replaces both.
if ! has "$app" DATABASE_URL || ! has "$release" STAFF_DATABASE_URL; then
  url="postgres://palouse_staff:$(openssl rand -hex 32)@$db.internal:5432/palouse"
  printf 'DATABASE_URL=%s\n' "$url" | fly secrets import -a "$app" --stage >/dev/null
  printf 'STAFF_DATABASE_URL=%s\n' "$url" | fly secrets import -a "$release" --stage >/dev/null
fi
# Never replaced: a new one would break everyone's two-step sign-in.
has "$app" BETTER_AUTH_SECRET ||
  printf 'BETTER_AUTH_SECRET=%s\n' "$(openssl rand -hex 32)" | fly secrets import -a "$app" --stage >/dev/null

[ "$(fly ips list -a "$app" --json | json 'd.length')" != 0 ] ||
  { fly ips allocate-v4 --shared -a "$app" && fly ips allocate-v6 -a "$app"; }
fly certs show "$host" -a "$app" >/dev/null 2>&1 || fly certs add "$host" -a "$app"

echo
echo "At Namecheap, on palouse.ai, add A and AAAA records for the host \"admin\" with these addresses:"
fly ips list -a "$app"
has "$app" RESEND_API_KEY ||
  echo "Then make a Resend key that can only send from palouse.ai, and set it as RESEND_API_KEY with: fly secrets import --stage -a $app"
echo "Last, run scripts/deploy.sh prod."
