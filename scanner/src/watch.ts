import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { access, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";

/**
 * Self-hosted: waits for one job in a shared folder, runs it and exits. Docker
 * restarts the container, so nothing carries over from one scan to the next.
 */
const IN = "/jobs/in";
const OUT = "/jobs/out";

const canReachOut = await new Promise<boolean>((resolve) => {
  const socket = connect({ host: "1.1.1.1", port: 443, timeout: 2_000 });
  const end = (open: boolean) => () => {
    socket.destroy();
    resolve(open);
  };
  socket.on("connect", end(true)).on("timeout", end(false)).on("error", end(false));
});
if (canReachOut) {
  console.error("This container can reach the network, so it won't scan. Give it network_mode: none.");
  await new Promise((r) => setTimeout(r, 30_000));
  process.exit(1);
}
await rm("/work/src", { recursive: true, force: true });
console.log("Waiting for a scan");
for (;;) {
  const jobs = (await readdir(IN)).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f)).sort();
  for (const job of jobs) {
    const id = job.slice(0, 36);
    const done = join(OUT, `${id}.json`);
    // Another scanner may have it. Taking a job is creating its folder, which only one can do.
    const claimed = await rename(join(IN, job), join(IN, `${id}.taken`)).then(
      () => true,
      () => false,
    );
    if (!claimed) continue;
    const { folder, ...settings } = JSON.parse(await readFile(join(IN, `${id}.taken`), "utf8")) as {
      folder: string;
      [setting: string]: unknown;
    };
    const archive = join(IN, `${id}.tar.gz`);
    await access(archive);
    spawnSync("node", ["/scanner/job.ts", archive, done, folder, JSON.stringify(settings)], {
      stdio: "inherit",
      timeout: 12 * 60_000,
      killSignal: "SIGKILL",
    });
    // Killed for time or memory. Say so, or the server would wait for an answer that never comes.
    if (!existsSync(done)) {
      const error = "The scan ran out of time or memory. Try linking a smaller folder.";
      await writeFile(`${done}.new`, JSON.stringify({ version: 1, error, tools: [] }));
      await rename(`${done}.new`, done);
    }
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 1_000));
}
