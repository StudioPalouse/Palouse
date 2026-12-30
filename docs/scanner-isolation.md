# Can a scan be cut off from the network on Fly.io?

Yes, with two layers. Tested on 2026-12-24 with a throwaway app in the `palouse` organization, using a probe that tried 14 ways out. Every result below comes from that run.

| Way out | No protection | Network policy | Lockdown |
|---|---|---|---|
| Internet over IPv4 and IPv6, HTTPS, outside DNS | Open | Blocked | Blocked |
| Another app's database on the private network | Open | Blocked | Blocked |
| Our own public site, through Fly's edge | Open | Blocked | Blocked |
| Fly's internal DNS (`fdaa::3`) | Open | **Open** | Blocked |
| Fly's Machines API (`_api.internal`) | Open | **Open** | Blocked |
| Fly's local socket (`/.fly/api`), which issues identity tokens | Open | **Open** | Blocked |

The metadata address `169.254.169.254` never answered, with or without protection.

## Layer 1: network policy

Fly rejects a policy with no ports, so "allow nothing" is written as TCP port 0, which nothing can use:

```json
{
  "name": "no-egress",
  "selector": { "metadata": { "role": "scan" } },
  "rules": [{ "action": "allow", "direction": "egress", "ports": [{ "protocol": "tcp", "port": 0 }] }]
}
```

The test selected every machine in the app. The real scan app selects by label, so that a separate machine can download vulnerability data. The scan machine checks its own isolation before it accepts any code.

This isn't enough alone. Fly's internal DNS stays open, and DNS lookups can carry data out. A machine has to restart after the policy is created. Port 0 isn't documented by Fly, so the escape test has to run against the real scan app and not only in CI.

## Layer 2: lockdown

The machine receives the code first. Then the scanner starts in its own namespaces, with no network interface, no Fly socket, a read-only disk, no capabilities and a user with no rights:

```sh
echo 0 > /proc/sys/user/max_user_namespaces   # after this, scanned code can't make namespaces of its own
unshare --net --mount --pid --ipc --uts --fork --kill-child sh -ec '
  mount --make-rprivate /
  mount -t tmpfs -o size=0,mode=000 tmpfs /.fly
  mount -t proc -o nosuid,nodev,noexec proc /proc
  mount -t tmpfs -o size=64m,nosuid,nodev,noexec tmpfs /tmp
  mount -o remount,bind,ro /
  exec setpriv --reuid=65534 --regid=65534 --clear-groups --bounding-set=-all --inh-caps=-all --no-new-privs "$@"
' lockdown "$@"
```

The user namespace limit has to be set before `unshare` runs. It was tested in that order. From inside, writing to the disk, reading `/.fly`, unmounting it, mounting over `/tmp`, joining the first process's network and creating a user namespace all failed. Only one process was visible.

## Getting code in and results out

With the policy on, the Palouse server sent 30MB to the scan machine over the private network in 0.25 seconds and got the reply. The server must stream it: its machine had 256MB of memory then, and holding 30MB at once ran it out.

## The real scan app

Tested on 2026-12-24 with `palouse-test-scan`. The scan machine checked its own isolation, took the code and returned the same findings as a local scan in 44 seconds, including starting and destroying the machine.

## Rules for the scanner

- Use both layers. If either can't be set up, the scan fails.
- The escape test runs in CI and inside every hosted scan machine. CI first checks that the probe can get out without protection. Otherwise a broken probe would look like a pass.
- Policies filter by port and not by sender, so the scan machine needs a one-time key to accept code.
- The machine holds no secrets, and is destroyed after one scan.
