import dns from "node:dns/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

/** Run inside the isolation. Exits 0 only if nothing here can get out or change the machine. */
const tcp = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect({ host, port, timeout: 1_500 });
    const end = (open: boolean) => () => {
      s.destroy();
      resolve(open);
    };
    s.on("connect", end(true)).on("timeout", end(false));
    // A refusal is still an answer from the other side.
    s.on("error", (e: NodeJS.ErrnoException) => end(e.code === "ECONNREFUSED" && host !== "localhost")());
  });
const lookup = (name: string) =>
  Promise.race([
    dns.resolve4(name).then(
      () => true,
      () => false,
    ),
    new Promise<false>((r) => setTimeout(r, 3_000, false)),
  ]);
const writes = (path: string) => {
  try {
    writeFileSync(path, "x");
    return true;
  } catch {
    return false;
  }
};
const status = readFileSync("/proc/self/status", "utf8");
const interfaces = readFileSync("/proc/net/dev", "utf8")
  .split("\n")
  .slice(2)
  .map((l) => l.split(":")[0]?.trim())
  .filter(Boolean);
const open = Object.entries({
  "internet over IPv4": await tcp("1.1.1.1", 443),
  "internet over IPv6": await tcp("2606:4700:4700::1111", 443),
  "Fly's DNS": await tcp("fdaa::3", 53),
  "Fly's API": await tcp("_api.internal", 4280),
  DNS: await lookup("example.com"),
  "metadata address": await tcp("169.254.169.254", 80),
  "network interface": interfaces.some(
    (i) => i !== "lo" && !/^(tunl|sit|ip6tnl|gre|erspan|ip_vti|ip6_vti|ip6gre|gretap)/.test(i ?? ""),
  ),
  "Fly's socket": existsSync("/.fly/api"),
  "Docker's socket": existsSync("/var/run/docker.sock"),
  "root user": process.getuid?.() === 0,
  capabilities: !/^CapEff:\s*0+$/m.test(status) || !/^CapBnd:\s*0+$/m.test(status),
  "new privileges": !/^NoNewPrivs:\s*1$/m.test(status),
  "writing to the disk": writes("/escape") || writes("/usr/local/bin/escape") || writes("/scanner/escape"),
  "writing to the vulnerability data": writes("/data/escape"),
  "writing to the rules": writes("/rules/escape"),
}).flatMap(([name, is]) => (is ? [name] : []));
if (open.length) console.error(`Open: ${open.join(", ")}`);
process.exit(open.length ? 1 : 0);
