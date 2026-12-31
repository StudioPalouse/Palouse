import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertRestrictedRole, createDb } from "@palouse/db";
import { createEntra, createGitHub } from "@palouse/ingest";
import { claude } from "@palouse/review";
import { safeGet } from "@palouse/safe-fetch";
import { createServer } from "./app.ts";
import { createAuth } from "./auth.ts";
import { checkInProcess } from "./check-process.ts";
import { createCheckWorker } from "./check-worker.ts";
import { config } from "./config.ts";
import { createJobs, handlers, SCHEDULES } from "./jobs.ts";
import { run } from "./run.ts";
import { flyScanner } from "./scan-fly.ts";
import { folderScanner } from "./scan-folder.ts";
import { createUploads } from "./uploads.ts";
import { createWorker } from "./worker.ts";

const db = createDb(config.databaseUrl);
await assertRestrictedRole(db, "palouse_app");

const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
const github = createGitHub(config.github);
const scanner =
  config.scan && ("folder" in config.scan ? folderScanner(config.scan.folder) : flyScanner(config.scan.fly));
const reviewer = config.review && { model: config.review.model, ask: claude(config.review) };
const uploads = createUploads(config.uploadsDir);
const worker = scanner ? createWorker({ db, github, scanner, uploads, reviewer, onReport: () => jobs.wake() }) : null;
const checks = createCheckWorker({ db, check: checkInProcess() });
const jobs = createJobs({
  db,
  handlers: handlers(db, config, github, checks.wake, worker?.wake),
  schedules: SCHEDULES,
});
const app = createServer({
  db,
  auth: createAuth(db, config, { readPublic: safeGet }),
  config,
  github,
  entra: createEntra(config.entra),
  ...(worker ? { onScan: worker.wake, uploads } : {}),
  onCheck: checks.wake,
  onJob: jobs.wake,
  ...(existsSync(webRoot) ? { webRoot } : {}),
  ...(config.siteIcons ? { readPublic: safeGet } : {}),
});
worker?.start();
checks.start();
jobs.start();
run(app, {
  config,
  busy: () => !!worker?.busy() || checks.busy() || jobs.busy() || uploads.busy(),
  // Whatever is running goes back in the queue, for the next server.
  finish: () => Promise.all([worker?.stop(), checks.stop(), jobs.stop()]),
  close: () => db.close(),
});
