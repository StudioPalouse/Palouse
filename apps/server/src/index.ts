import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { deleteExpired } from "@palouse/core";
import { assertRestrictedRole, createDb } from "@palouse/db";
import { createGitHub } from "@palouse/ingest";
import { claude } from "@palouse/review";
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
const reviewer = config.review && { model: config.review.model, ask: claude(config.review) };
const worker = scanner ? createWorker({ db, github, scanner, reviewer }) : null;
const app = createServer({
  db,
  auth: createAuth(db, config),
  config,
  github,
  ...(worker ? { onScan: worker.wake } : {}),
  ...(existsSync(webRoot) ? { webRoot } : {}),
});
let lastRequest = Date.now();
const fetch: typeof app.fetch = (req, ...rest) => {
  if (!req.url.endsWith("/healthz")) lastRequest = Date.now();
  return app.fetch(req, ...rest);
};
const server = serve({ fetch, port: config.port }, () => console.log(`Palouse is running at ${config.baseUrl}`));

worker?.start();

// Once at startup too, because a hosted server that stops when idle may never run for a whole day.
const cleanUp = () => void deleteExpired(db).catch((error) => logError("clean-up", error));
cleanUp();
setInterval(cleanUp, 24 * 60 * 60_000).unref();

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  // If something hangs. A scan that isn't handed back is picked up again when its time runs out.
  setTimeout(() => process.exit(0), 15_000).unref();
  const closed = new Promise((resolve) => server.close(resolve));
  // A scan that's running goes back in the queue, for the next server.
  await worker?.stop().catch((error) => logError("scan-queue", error));
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  await db.close();
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, stop);

// Hosted: stops when nobody is using it, to save money. The host would do this too, but not wait for a scan.
if (config.idleMinutes) {
  setInterval(() => {
    if (!worker?.busy() && Date.now() - lastRequest > config.idleMinutes * 60_000) void stop();
  }, 15_000).unref();
}
