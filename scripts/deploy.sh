#!/usr/bin/env bash
# Deploys the hosted Palouse: scripts/deploy.sh test|prod
# The database is updated by a short-lived machine in its own app, the only place that holds the
# owner's login. If that fails, nothing else happens and the old version keeps running.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in test | prod) ;; *) echo "usage: scripts/deploy.sh test|prod" >&2; exit 2 ;; esac
app="palouse-$1" release="palouse-$1-release" config="deploy/fly/$1.toml"
has() { fly secrets list -a "$1" --json | node -e '
  const list = JSON.parse(require("fs").readFileSync(0, "utf8"));
  process.exit(list.some((s) => (s.name ?? s.Name) === process.argv[1]) ? 0 : 1)' "$2"; }

if has "$app" MIGRATION_DATABASE_URL; then
  echo "$app holds the database owner's login. Move it to $release first. See docs/operations.md." >&2
  exit 1
fi
has "$release" MIGRATION_DATABASE_URL || { echo "Set the secrets on $release first. See docs/operations.md." >&2; exit 1; }

label="$(git rev-parse --short HEAD)-$(date +%s)"
image="registry.fly.io/$app:$label"
fly deploy . -c "$config" --build-only --push --image-label "$label"

name="release-$label"
fly machine run "$image" node apps/server/src/migrate.ts -a "$release" --name "$name" --region sjc \
  --restart no --vm-memory 256 --detach \
  -e "PALOUSE_BASE_URL=$(node -p '/PALOUSE_BASE_URL = "(.+)"/.exec(require("fs").readFileSync(process.argv[1], "utf8"))[1]' "$config")" \
  -e "MAIL_FROM=$(node -p '/MAIL_FROM = "(.+)"/.exec(require("fs").readFileSync(process.argv[1], "utf8"))[1]' "$config")"
machine() { fly machine list -a "$release" --json | node -e '
  const m = JSON.parse(require("fs").readFileSync(0, "utf8")).find((m) => m.name === process.argv[1]);
  const exit = m?.events?.find((e) => e.type === "exit")?.request?.exit_event;
  console.log(m?.id ?? "", exit ? (exit.exit_code ?? 1) : "")' "$name"; }
code=""
for _ in $(seq 60); do
  read -r id code <<<"$(machine)" || true
  [ -n "$code" ] && break
  sleep 3
done
if [ "$code" != 0 ]; then
  echo "The database update didn't finish, so nothing was deployed. Its log:" >&2
  fly logs -a "$release" --no-tail | tail -30 >&2
  [ -n "$id" ] && fly machine destroy "$id" -a "$release" --force
  exit 1
fi
fly machine destroy "$id" -a "$release" --force
fly deploy . -c "$config" --image "$image" --ha=false
