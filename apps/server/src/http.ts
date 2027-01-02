import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { IMPORT_MAX_CHARS } from "@palouse/schemas";
import { sql } from "drizzle-orm";
import { type Env, Hono, type Context as HonoContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import type { config as Config } from "./config.ts";
import type { worthRecording } from "./limits.ts";
import { logError } from "./log.ts";

/** What the customer app and the admin portal have in common: headers, checks on requests, and how errors look. */

/** The person has to do something about their sign-in first. The web app reads the code and helps them do it. */
export class SignInStep extends Error {
  readonly body: { error: string; code: string };
  constructor(body: { error: string; code: string }) {
    super(body.error);
    this.body = body;
  }
}

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 415, message: string) =>
  new HTTPException(status, { message });

export async function body<S extends z.ZodType>(c: HonoContext, schema: S): Promise<z.output<S>> {
  if (!c.req.header("content-type")?.startsWith("application/json")) throw fail(415, "Send JSON");
  const json = await c.req.json().catch(() => {
    throw fail(400, "That isn't valid JSON");
  });
  return schema.parse(json);
}
export const idParam = (c: HonoContext, name = "id") => {
  const id = z.uuid().safeParse(c.req.param(name));
  if (!id.success) throw fail(404, "Not found");
  return id.data;
};

export const versionParam = (c: HonoContext) => {
  const version = c.req.param("version") ?? "";
  if (!/^\d{1,9}$/.test(version)) throw fail(404, "Version not found");
  return Number(version);
};

/** From the trusted proxy if there is one, otherwise from the connection itself. */
export const clientIpFrom = (config: Pick<typeof Config, "clientIpHeader">) => (c: HonoContext) =>
  config.clientIpHeader
    ? c.req.header(config.clientIpHeader)
    : (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress;

/** Routes that take more than the usual 256 KB. An uploaded logo grows by a third when it's written as text. */
const LARGER: [method: string, path: RegExp, bytes: number][] = [
  ["PUT", /^\/api\/v1\/systems\/[^/]+\/logo$/, 384 * 1024],
  ["POST", /^\/api\/v1\/design-systems\/[^/]+\/files$/, 1.4 * 1024 * 1024],
  // A 2 MB file, and room for the marks that go in front of its quotes and line endings.
  ["POST", /^\/api\/v1\/import\/[^/]+$/, 2 * IMPORT_MAX_CHARS + 64 * 1024],
  // GitHub lists every repo that someone took away. If one is larger, a scan still finds out.
  ["POST", /^\/api\/v1\/hooks\/github$/, 2 * 1024 * 1024],
  // As sent, so usually packed.
  ["POST", /^\/api\/v1\/apps\/[^/]+\/results$/, 10 * 1024 * 1024],
];

/** Counts its own bytes on their way to disk. The usual check could keep all of it in memory. */
export const UPLOAD = /^\/api\/v1\/apps\/[^/]+\/source$/;

/** A server with its security headers and health check, and nothing else yet. */
export function baseServer<E extends Env>(db: Db, config: Pick<typeof Config, "baseUrl">) {
  const app = new Hono<E>();
  // Images come from people and other websites. Opened on its own, one can't load, run or reach anything.
  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.get("content-type")?.startsWith("image/")) return;
    c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    c.header("cache-control", "private, max-age=86400");
  });
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      referrerPolicy: "no-referrer",
      // Only when served over https, so a self-hosted install on plain http keeps working.
      strictTransportSecurity: config.baseUrl.startsWith("https:") ? "max-age=31536000" : false,
    }),
  );
  app.get("/healthz", async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ ok: true });
  });
  const usual = bodyLimit({ maxSize: 256 * 1024 });
  const larger = LARGER.map(([method, path, maxSize]) => ({ method, path, limit: bodyLimit({ maxSize }) }));
  app.use("/api/*", (c, next) => {
    if (c.req.method === "POST" && UPLOAD.test(c.req.path)) return next();
    return (larger.find((l) => l.method === c.req.method && l.path.test(c.req.path))?.limit ?? usual)(c, next);
  });
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });
  return app;
}

/** Requests that change something must come from our own pages, not another site using the visitor's cookie. */
export const fromOurPages = (config: Pick<typeof Config, "origins">) =>
  createMiddleware(async (c, next) => {
    if (c.req.method !== "GET" && !config.origins.includes(c.req.header("origin") ?? "")) {
      throw fail(403, "This request came from another site");
    }
    await next();
  });

export function serveWeb<E extends Env>(app: Hono<E>, root: string) {
  app.use("/assets/*", async (c, next) => {
    await next();
    if (c.res.ok) c.header("cache-control", "public, max-age=31536000, immutable");
  });
  app.use("*", serveStatic({ root }));
  // Anything else that isn't a missing asset is a page, which the web app routes itself.
  app.get("*", async (c, next) =>
    c.req.path.startsWith("/assets/") ? c.notFound() : serveStatic({ root, path: "index.html" })(c, next),
  );
}

/** Turns errors into answers. Ones we didn't expect are logged and never shown. */
export function answerErrors<E extends Env>(
  app: Hono<E>,
  deps: {
    db: Db;
    clientIp: (c: HonoContext) => string | undefined;
    worthSaving: ReturnType<typeof worthRecording>;
    /** Errors that only this server knows. */
    known?: (error: Error, c: HonoContext) => Response | undefined;
  },
) {
  app.notFound((c) => c.json({ error: "Not found" }, 404));
  app.onError((error, c) => {
    if (error instanceof SignInStep) return c.json(error.body, 403);
    if (error instanceof core.AppError) {
      if (error.status === 403) {
        const refused = {
          type: "refused",
          ok: false,
          userId: ((c as HonoContext).get("user") as core.Context["user"] | undefined)?.id,
          ip: deps.clientIp(c),
          userAgent: c.req.header("user-agent"),
          detail: `${c.req.method} ${c.req.path}`,
        } as const;
        if (deps.worthSaving(refused)) {
          void core.recordSecurityEvent(deps.db, refused).catch((e) => logError("security-event", e));
        }
      }
      return c.json({ error: error.message }, error.status);
    }
    const answer = deps.known?.(error, c);
    if (answer) return answer;
    if (error instanceof z.ZodError) {
      const [first] = error.issues;
      return c.json({ error: first?.message ?? "Check what you entered", field: first?.path.join(".") }, 400);
    }
    if (error instanceof HTTPException) return c.json({ error: error.message || "Request refused" }, error.status);
    logError(`${c.req.method} ${c.req.path}`, error);
    return c.json({ error: "Something went wrong on our side. Try again." }, 500);
  });
}
