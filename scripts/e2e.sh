#!/usr/bin/env bash
# Builds the real image, starts a throwaway Palouse beside any you're running,
# goes through first-run setup from the printed link, and runs the browser tests.
set -euo pipefail
cd "$(dirname "$0")/.."
export PALOUSE_PORT=3200 POSTGRES_PORT=5435 PALOUSE_BASE_URL=http://localhost:3200
export PALOUSE_ADMIN_EMAIL=admin@example.com PALOUSE_ORG_NAME="Ridgeline Freight" RESEND_API_KEY=
export POSTGRES_PASSWORD=palouse APP_DB_PASSWORD=palouse_app BETTER_AUTH_SECRET=only-for-the-browser-tests-0123456789
export GITHUB_APP_SLUG=palouse-fake GITHUB_APP_CLIENT_ID=fake-client GITHUB_APP_CLIENT_SECRET=fake-secret
GITHUB_APP_PRIVATE_KEY=$(openssl genrsa 2048 2>/dev/null | base64 | tr -d '\n')
export GITHUB_APP_PRIVATE_KEY
compose() { docker compose -p palouse-e2e -f docker-compose.yml -f scripts/e2e.yml "$@"; }
cleanup() { compose down --volumes --timeout 2 >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

compose build --quiet migrate
compose up -d
for _ in $(seq 60); do curl -fsS "$PALOUSE_BASE_URL/healthz" http://localhost:3203/healthz >/dev/null 2>&1 && break; sleep 0.5; done
PALOUSE_INVITE_URL=$(compose logs --no-log-prefix migrate | grep -oE 'http://\S+/invite#\S+' | tail -1)
export PALOUSE_INVITE_URL
pnpm --filter @palouse/web e2e "$@" || { compose logs --tail 50 server admin; exit 1; }
