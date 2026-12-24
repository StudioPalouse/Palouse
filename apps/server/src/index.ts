import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { deleteExpired } from "@palouse/core";
import { assertRestrictedRole, createDb } from "@palouse/db";
import { createGitHub } from "@palouse/ingest";
import { createServer } from "./app.ts";
import { createAuth } from "./auth.ts";
import { config } from "./config.ts";
import { logError } from "./log.ts";
import { flyScanner } from "./scan-fly.ts";
import { folderScanner } from "./scan-folder.ts";
import { createWorker } from "./worker.ts";

const db = createDb(config.databaseUrl);
await assertRestrictedRole(db);

const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
const github = createGitHub(config.github);
const scanner =
  config.scan && ("folder" in config.scan ? folderScanner(config.scan.folder) : flyScanner(config.scan.fly));
const worker = scanner ? createWorker({ db, github, scanner }) : null;
const app = createServer({
  db,
  auth: createAuth(db, config),
  config,
  github,
  ...(worker ? { onScan: worker.wake } : {}),
  ...(existsSync(webRoot) ? { webRoot } : {}),
});
const server = serve({ fetch: app.fetch, port: config.port }, () =>
  console.log(`Palouse is running at ${config.baseUrl}`),
);

worker?.start();

// Once at startup too, because a hosted server that stops when idle may never run for a whole day.
const cleanUp = () => void deleteExpired(db).catch((error) => logError("clean-up", error));
cleanUp();
setInterval(cleanUp, 24 * 60 * 60_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    // A scan that's running gets to finish. If it's cut off, the next server runs it again.
    const scans = worker?.stop();
    server.close(async () => {
      await scans;
      await db.close();
      process.exit(0);
    });
    void Promise.resolve(scans).then(() => setTimeout(() => process.exit(0), 5_000).unref());
  });
}
