import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Downloads the vulnerability data that scans read offline. This has network
 * access, so it never sees anyone's code. With --watch it repeats daily.
 */
const DATA = process.env.DATA_DIR ?? "/data";
const ECOSYSTEMS = ["npm", "PyPI"];
const HOUR = 60 * 60_000;

async function refresh() {
  const next = join(DATA, "next");
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { recursive: true });
  execFileSync(
    "trivy",
    [
      "filesystem",
      "--download-db-only",
      `--cache-dir=${next}/trivy`,
      "--disable-telemetry",
      "--skip-version-check",
      "--quiet",
    ],
    { stdio: "inherit", timeout: 10 * 60_000, env: { PATH: process.env.PATH, HOME: next } },
  );
  for (const name of ECOSYSTEMS) {
    const res = await fetch(`https://osv-vulnerabilities.storage.googleapis.com/${name}/all.zip`, {
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!res.ok || !res.body) throw new Error(`OSV answered ${res.status} for ${name}`);
    await mkdir(join(next, "osv-scalibr", name), { recursive: true });
    const file = createWriteStream(join(next, "osv-scalibr", name, "all.zip"));
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), file);
  }
  // Swap only once everything arrived, so a failed download leaves the old data in place.
  for (const part of ["trivy", "osv-scalibr"]) {
    await rm(join(DATA, part), { recursive: true, force: true });
    await rename(join(next, part), join(DATA, part));
  }
  await rm(next, { recursive: true, force: true });
  await writeFile(join(DATA, "updated.json"), JSON.stringify({ at: new Date().toISOString() }));
  console.log("Vulnerability data is up to date");
}
const age = () =>
  readFile(join(DATA, "updated.json"), "utf8").then(
    (s) => Date.now() - Date.parse(JSON.parse(s).at),
    () => Number.POSITIVE_INFINITY,
  );

if (process.argv.includes("--watch")) {
  for (;;) {
    if ((await age()) > 24 * HOUR) await refresh().catch((error) => console.error("Refresh failed:", error));
    // Without any data no scan can pass, so try again soon.
    const wait = (await age()) === Number.POSITIVE_INFINITY ? 5 * 60_000 : HOUR;
    await new Promise((r) => setTimeout(r, wait));
  }
}
await refresh();
