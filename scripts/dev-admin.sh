#!/usr/bin/env bash
# Runs the admin portal at http://localhost:3103, on the development database. Works beside `pnpm dev`.
# The first time, choose "Forgot your password?" as admin@example.com and open the link it prints here.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose up -d --wait db
export STAFF_DATABASE_URL=postgres://palouse_staff:palouse_staff@localhost:5434/palouse
pnpm db:migrate
export DATABASE_URL="$STAFF_DATABASE_URL" PORT=3102 PALOUSE_BASE_URL=http://localhost:3103
export PALOUSE_CUSTOMER_URL=http://localhost:3101 PALOUSE_STAFF_EMAIL="${PALOUSE_STAFF_EMAIL:-admin@example.com}"
exec pnpm --parallel dev:admin
