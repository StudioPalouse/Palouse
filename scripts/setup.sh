#!/usr/bin/env bash
# Prepares a self-hosted Palouse: fills in the passwords .env is missing. Safe to run again.
# usage: scripts/setup.sh [email of the first admin]
set -euo pipefail
cd "$(dirname "$0")/.."
email="${1:-}"
if [ -n "$email" ] && ! [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]]; then
  echo "usage: scripts/setup.sh [email of the first admin]" >&2
  exit 2
fi
docker info >/dev/null 2>&1 || { echo "Start Docker first." >&2; exit 1; }

# A database keeps the password it was made with, so new ones would lock an existing Palouse out of its data.
old=""
docker volume inspect "${COMPOSE_PROJECT_NAME:-palouse}_pgdata" >/dev/null 2>&1 && old=yes

umask 077
[ -f .env ] || cp .env.example .env
chmod 600 .env
get() { sed -n "s/^$1=//p" .env | tail -1; }
put() { # name value
  local next
  next="$(mktemp .env.XXXXXX)"
  awk -v line="$1=$2" -v name="$1=" 'index($0, name) == 1 { if (!done) print line; done = 1; next } { print } END { if (!done) print line }' .env >"$next"
  mv "$next" .env
}
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

kept=""
fill() { # name, what it was before this script existed
  [ -z "$(get "$1")" ] || return 0
  if [ -n "$old" ]; then
    put "$1" "$2"
    kept=yes
  else
    put "$1" "$(random)"
  fi
}
fill POSTGRES_PASSWORD palouse
fill APP_DB_PASSWORD palouse_app
fill BETTER_AUTH_SECRET local-only-secret-change-me-before-sharing
[ -z "$email" ] || put PALOUSE_ADMIN_EMAIL "$email"

if [ -n "$kept" ]; then
  echo "This Palouse already has data, so it keeps the default passwords it started with."
  echo "Change them before other people can reach it. See 'Changing a password' in docs/self-hosting.md."
else
  echo "The passwords are in .env. Keep a copy somewhere safe: a backup can't be fully restored without it."
fi
echo "Next: docker compose up"
