#!/usr/bin/env bash
# Scans one folder with the real scanner, cut off as it is in production, and writes the raw result.
# usage: scripts/scan-fixture.sh <folder> <result.json> [settings as JSON]   (needs the palouse-scan-dev data volume)
set -euo pipefail
box=$(mktemp -d)
trap 'rm -rf "$box"' EXIT
mkdir "$box/repo" "$box/out" && cp -R "$1/." "$box/repo" && rm -f "$box/repo/expected-findings.json" "$box/repo/policy-checks.json" && chmod 777 "$box/out"
COPYFILE_DISABLE=1 tar -czf "$box/in.tar.gz" -C "$box" repo
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory "${SCAN_MEMORY:-2g}" --cpus 2 --pids-limit 512 --tmpfs /tmp:size=16m --tmpfs /work:size=1500m,mode=1777,exec \
  -v palouse-scan-dev:/data:ro -v "$box/in.tar.gz:/in.tar.gz:ro" -v "$box/out:/out" \
  "${SCAN_IMAGE:-palouse-scanner}" sh -c 'node /scanner/isolated.ts && node /scanner/job.ts /in.tar.gz /out/result.json "" "$1"; cat /sys/fs/cgroup/memory.peak 2>/dev/null | sed "s/^/peak memory: /"' scan "${3:-}"
cp "$box/out/result.json" "$2"
