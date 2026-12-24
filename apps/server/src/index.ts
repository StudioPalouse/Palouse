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

const db = createDb(config.databaseUrl);
await assertRestrictedRole(db);

const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
const app = createServer({
  db,
  auth: createAuth(db, config),
  config,
  github: createGitHub(config.github),
  ...(existsSync(webRoot) ? { webRoot } : {}),
});
const server = serve({ fetch: app.fetch, port: config.port }, () =>
  console.log(`Palouse is running at ${config.baseUrl}`),
);

// Once at startup too, because a hosted server that stops when idle may never run for a whole day.
const cleanUp = () => void deleteExpired(db).catch((error) => logError("clean-up", error));
cleanUp();
setInterval(cleanUp, 24 * 60 * 60_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
