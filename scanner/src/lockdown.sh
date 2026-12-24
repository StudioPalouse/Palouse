#!/bin/sh
# Runs a command with no network, no Fly socket, a read-only disk except /work, and no privileges.
# Needs root in a machine of its own, so it's only for hosted scans. Self-hosted scans get the same
# limits from Docker. See docs/scanner-isolation.md.
set -eu
echo 0 > /proc/sys/user/max_user_namespaces
exec unshare --net --mount --pid --ipc --uts --fork --kill-child sh -euc '
  mount --make-rprivate /
  [ ! -d /.fly ] || mount -t tmpfs -o size=4k,mode=000 tmpfs /.fly
  mount -t proc -o nosuid,nodev,noexec proc /proc
  mount -t tmpfs -o size=16m,nosuid,nodev,noexec tmpfs /tmp
  mount --bind /work /work
  mount -o remount,bind,rw,nosuid,nodev /work
  mountpoint -q /data && mount -o remount,bind,ro,nosuid,nodev,noexec /data
  mount -o remount,bind,ro /
  exec env -i PATH=/usr/local/bin:/usr/bin:/bin \
    setpriv --reuid=65534 --regid=65534 --clear-groups --bounding-set=-all --inh-caps=-all --no-new-privs "$@"
' lockdown "$@"
