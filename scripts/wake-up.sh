#!/usr/bin/env bash
# Opens the hosted Palouse every hour, so that it runs scheduled work when nobody visits: scripts/wake-up.sh test|prod
# Safe to run again. Uses an app of its own, because machines get every secret of the app they're in.
set -euo pipefail
case "${1:-}" in
  test) url=https://test.palouse.ai/healthz ;;
  prod) url=https://app.palouse.ai/healthz ;;
  *) echo "usage: scripts/wake-up.sh test|prod" >&2; exit 2 ;;
esac
app=palouse-wake name="wake-$1"
image=curlimages/curl@sha256:7e4453d5b75226300a567e6b7b865d8c0da503d1550bbf5cd57849d69c8d9d4c
json() { node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(eval(process.argv[1]) ?? "")' "$1"; }

exists=$(fly apps list --json | json "d.some((a) => (a.Name ?? a.name) === '$app')")
[ "$exists" = true ] || fly apps create "$app" --org palouse
there=$(fly machine list -a "$app" --json | json "d.some((m) => m.name === '$name')")
if [ "$there" = true ]; then
  echo "$name is already there."
else
  fly machine run "$image" "$url" -a "$app" --name "$name" --region sjc --schedule hourly --restart no \
    --vm-size shared-cpu-1x --vm-memory 256 --skip-dns-registration --detach
fi
echo "It opens $url about once an hour. See it with: fly logs -a $app"
