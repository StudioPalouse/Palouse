import { serve } from "@hono/node-server";
import type { Env, Hono } from "hono";
import type { config as Config } from "./config.ts";
import { logError } from "./log.ts";
import { UPLOAD_TIME } from "./uploads.ts";

/** Starts a server, and stops it when asked or when nobody is using it. */
export function run<E extends Env>(
  app: Hono<E>,
  opts: {
    config: Pick<typeof Config, "port" | "baseUrl" | "idleMinutes">;
    /** Run daily, for a server without background jobs to do it. */
    cleanUp?: () => Promise<unknown>;
    /** Whether something is running that a stop would interrupt. */
    busy?: () => boolean;
    /** Called before stopping, to hand back whatever is running. */
    finish?: () => Promise<unknown> | undefined;
    close: () => Promise<unknown>;
  },
) {
  const { config } = opts;
  let lastRequest = Date.now();
  const fetch: typeof app.fetch = (req, ...rest) => {
    if (!req.url.endsWith("/healthz")) lastRequest = Date.now();
    return app.fetch(req, ...rest);
  };
  const server = serve({ fetch, port: config.port }, () => console.log(`Palouse is running at ${config.baseUrl}`));

  // Node gives a request 5 minutes to arrive, and a large upload over a slow connection needs longer.
  if ("requestTimeout" in server) server.requestTimeout = UPLOAD_TIME;

  if (opts.cleanUp) {
    // Once at startup too, because a hosted server that stops when idle may never run for a whole day.
    const cleanUp = () => void opts.cleanUp?.().catch((error) => logError("clean-up", error));
    cleanUp();
    setInterval(cleanUp, 24 * 60 * 60_000).unref();
  }

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    // If something hangs. A scan that isn't handed back is picked up again when its time runs out.
    setTimeout(() => process.exit(0), 15_000).unref();
    const closed = new Promise((resolve) => server.close(resolve));
    await opts.finish?.()?.catch((error) => logError("stopping", error));
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    await opts.close();
    process.exit(0);
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, stop);

  // Hosted: stops when nobody is using it, to save money. The host would do this too, but not wait for a scan.
  if (config.idleMinutes) {
    setInterval(() => {
      if (!opts.busy?.() && Date.now() - lastRequest > config.idleMinutes * 60_000) void stop();
    }, 15_000).unref();
  }
}
