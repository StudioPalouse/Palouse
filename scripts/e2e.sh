#!/usr/bin/env bash
# Builds the real image, starts a throwaway Palouse beside any you're running,
# goes through first-run setup from the printed link, and runs the browser tests.
set -euo pipefail
cd "$(dirname "$0")/.."
export PALOUSE_PORT=3200 POSTGRES_PORT=5435 PALOUSE_BASE_URL=http://localhost:3200
export PALOUSE_ADMIN_EMAIL=admin@example.com PALOUSE_ORG_NAME="Ridgeline Freight" RESEND_API_KEY=
compose() { docker compose -p palouse-e2e "$@"; }
cleanup() { compose down --volumes --timeout 2 >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

compose build --quiet migrate
compose up -d
for _ in $(seq 60); do curl -fsS "$PALOUSE_BASE_URL/healthz" >/dev/null 2>&1 && break; sleep 0.5; done
PALOUSE_INVITE_URL=$(compose logs --no-log-prefix migrate | grep -oE 'http://\S+/invite#\S+' | tail -1)
export PALOUSE_INVITE_URL
pnpm --filter @palouse/web e2e "$@" || { compose logs --tail 50 server; exit 1; }
