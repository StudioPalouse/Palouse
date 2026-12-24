#!/usr/bin/env bash
# Sets up the Fly app that runs scans for the hosted Palouse: scripts/scan-app.sh test|prod
# Safe to run again. Each run gives the server a new key to it. Deploy afterwards to use it.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in test | prod) ;; *) echo "usage: scripts/scan-app.sh test|prod" >&2; exit 2 ;; esac
app="palouse-$1" scan="palouse-$1-scan"
json() { node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(eval(process.argv[1]) ?? "")' "$1"; }

exists=$(fly apps list --json | json "d.some((a) => (a.Name ?? a.name) === '$scan')")
[ "$exists" = true ] || fly apps create "$scan" --org palouse
# For the lists of known vulnerabilities. They can be downloaded again, so there's nothing to back up.
volumes=$(fly volumes list -a "$scan" --json | json 'd.filter((v) => v.name === "scandata" && v.state === "created").length')
[ "$volumes" != 0 ] || fly volumes create scandata -a "$scan" --region sjc --size 6 --scheduled-snapshots=false --yes >/dev/null

token=$(fly tokens create deploy -a "$scan" -n "$app server" -x 8760h | grep -m1 '^FlyV1 ')
api() { curl -fsS -m 30 -H @<(printf 'authorization: %s' "$token") -H 'content-type: application/json' "$@"; }
policies="https://api.machines.dev/v1/apps/$scan/network_policies"
# Scan machines may start no connections. Port 0 is how Fly takes "nothing". See docs/scanner-isolation.md.
if ! api "$policies" | grep -q '"no-egress"'; then
  api "$policies" --data '{"name":"no-egress","selector":{"metadata":{"role":"scan"}},"rules":[{"action":"allow","direction":"egress","ports":[{"protocol":"tcp","port":0}]}]}' >/dev/null
fi
api "$policies" | grep -q '"no-egress"' || { echo "The network policy wasn't created" >&2; exit 1; }
printf 'PALOUSE_SCAN_TOKEN=%s\n' "$token" | fly secrets import -a "$app" --stage >/dev/null
echo "$scan is ready. Run scripts/deploy.sh $1 to start using it."
