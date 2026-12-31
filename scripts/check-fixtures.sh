#!/usr/bin/env bash
# Scans the sample apps with the real scanner and compares the findings with what's expected.
# First run: docker build -f scanner/Dockerfile -t palouse-scanner . && docker volume create palouse-scan-dev
#            docker run --rm -v palouse-scan-dev:/data palouse-scanner node /scanner/refresh.ts
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -r "$out"' EXIT
apps=(react-supabase nextjs python-api react-supabase-fixed nextjs-fixed python-api-fixed policies policies-fixed)

# The escape test means nothing if it can't see out in the first place, so check that it can.
if docker run --rm palouse-scanner node /scanner/isolated.ts 2>"$out/open"; then
  echo "The escape test passed without any isolation, so it isn't testing anything" >&2
  exit 1
fi
grep -q "internet over IPv4" "$out/open" || { echo "This machine is offline, so the escape test can't be trusted" >&2; exit 1; }

scans=()
for app in "${apps[@]}"; do
  settings=""
  if [ -f "fixtures/$app/policy-checks.json" ]; then settings="{\"standards\":$(cat "fixtures/$app/policy-checks.json")}"; fi
  scripts/scan-fixture.sh "fixtures/$app" "$out/$app.json" "$settings" & scans+=($!)
done
for scan in "${scans[@]}"; do wait "$scan"; done
node scripts/check-fixtures.ts "$out" "${apps[@]}"
