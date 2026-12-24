import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import {
  acceptInvitationInput,
  createAppInput,
  createInvitationInput,
  createPersonInput,
  createTeamInput,
  invitationTokenInput,
  type Me,
  updateAppInput,
  updateMemberInput,
} from "@palouse/schemas";
import { sql } from "drizzle-orm";
import { Hono, type Context as HonoContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { type Auth, CLIENT_IP_HEADER, createAccount } from "./auth.ts";
import type { config as Config } from "./config.ts";
import { invitationEmail, invitationUrl, sendMail } from "./mail.ts";

type User = core.Context["user"];
type Env = { Variables: { user: User; ctx: core.Context } };

const fail = (status: 400 | 401 | 403 | 404 | 409 | 415, message: string) => new HTTPException(status, { message });

async function body<S extends z.ZodType>(c: HonoContext, schema: S): Promise<z.output<S>> {
  if (!c.req.header("content-type")?.startsWith("application/json")) throw fail(415, "Send JSON");
  const json = await c.req.json().catch(() => {
    throw fail(400, "That isn't valid JSON");
  });
  return schema.parse(json);
}
const idParam = (c: HonoContext) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) throw fail(404, "Not found");
  return id.data;
};

export function createServer(deps: { db: Db; auth: Auth; config: typeof Config; webRoot?: string }) {
  const { db, auth, config } = deps;
  /** From the trusted proxy if there is one, otherwise from the connection itself. */
  const clientIp = (c: HonoContext) =>
    config.clientIpHeader
      ? c.req.header(config.clientIpHeader)
      : (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress;
  const app = new Hono<Env>();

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

  app.use("/api/*", bodyLimit({ maxSize: 256 * 1024 }));
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });
  app.on(["GET", "POST"], "/api/auth/*", (c) => {
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_IP_HEADER);
    const ip = clientIp(c);
    if (ip) headers.set(CLIENT_IP_HEADER, ip);
    return auth.handler(new Request(c.req.raw, { headers }));
  });

  const api = new Hono<Env>();

  // Requests that change something must come from our own pages, not another site using the visitor's cookie.
  api.use(async (c, next) => {
    if (c.req.method !== "GET" && !config.origins.includes(c.req.header("origin") ?? "")) {
      throw fail(403, "This request came from another site");
    }
    await next();
  });

  const signedIn = async (c: HonoContext): Promise<User | null> => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    return session && { id: session.user.id, name: session.user.name, email: session.user.email };
  };

  // Routes for people who only have an invitation link.
  api.post("/invitations/preview", async (c) => {
    const { token } = await body(c, invitationTokenInput);
    return c.json(await core.previewInvitation(db, token));
  });
  api.post("/invitations/accept", async (c) => {
    const input = await body(c, acceptInvitationInput);
    let user = await signedIn(c);
    if (!user) {
      const invitation = await core.previewInvitation(db, input.token);
      if (invitation.hasAccount) throw fail(401, `Sign in as ${invitation.email} to accept`);
      if (!input.name || !input.password) throw fail(400, "Enter your name and a password");
      user = await createAccount(auth, { email: invitation.email, name: input.name, password: input.password });
    }
    return c.json(await core.acceptInvitation(db, input.token, user));
  });

  api.use(async (c, next) => {
    const user = await signedIn(c);
    if (!user) throw fail(401, "Sign in first");
    c.set("user", user);
    await next();
  });

  api.get("/me", async (c) => {
    const user = c.get("user");
    return c.json({ user, organizations: await core.listOrganizations(db, user.id) } satisfies Me);
  });

  // Everything below belongs to one organization. The header only picks among the person's own memberships.
  api.use(async (c, next) => {
    const user = c.get("user");
    const mine = await core.listOrganizations(db, user.id);
    const wanted = c.req.header("palouse-organization");
    const org = wanted ? mine.find((o) => o.id === wanted) : mine[0];
    if (!org) throw fail(403, "You aren't a member of this organization");
    c.set("ctx", { db, organizationId: org.id, user, role: org.role });
    await next();
  });

  api.get("/apps", async (c) => c.json(await core.listApps(c.get("ctx"))));
  api.post("/apps", async (c) => c.json(await core.createApp(c.get("ctx"), await body(c, createAppInput)), 201));
  api.get("/apps/:id", async (c) => c.json(await core.getApp(c.get("ctx"), idParam(c))));
  api.patch("/apps/:id", async (c) =>
    c.json(await core.updateApp(c.get("ctx"), idParam(c), await body(c, updateAppInput))),
  );

  api.get("/people", async (c) => c.json(await core.listPeople(c.get("ctx"))));
  api.post("/people", async (c) =>
    c.json(await core.createPerson(c.get("ctx"), await body(c, createPersonInput)), 201),
  );
  api.get("/teams", async (c) => c.json(await core.listTeams(c.get("ctx"))));
  api.post("/teams", async (c) => c.json(await core.createTeam(c.get("ctx"), await body(c, createTeamInput)), 201));

  api.get("/members", async (c) => c.json(await core.listMembers(c.get("ctx"))));
  api.patch("/members/:id", async (c) => {
    const { role } = await body(c, updateMemberInput);
    await core.changeRole(c.get("ctx"), idParam(c), role);
    return c.body(null, 204);
  });
  api.delete("/members/:id", async (c) => {
    await core.removeMember(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/invitations", async (c) => c.json(await core.listInvitations(c.get("ctx"))));
  api.post("/invitations", async (c) => {
    const ctx = c.get("ctx");
    const { token, organizationName, invitation } = await core.createInvitation(
      ctx,
      await body(c, createInvitationInput),
    );
    const url = invitationUrl(config.baseUrl, token);
    const mail = invitationEmail({
      to: invitation.email,
      organization: organizationName,
      invitedBy: ctx.user.name,
      url,
    });
    const { sent } = await sendMail(mail, config).catch((error) => {
      console.error("[mail]", error);
      return { sent: false };
    });
    // If the email didn't go out, give the admin the link to pass on.
    return c.json({ invitation, sent, link: sent ? null : url }, 201);
  });
  api.delete("/invitations/:id", async (c) => {
    await core.revokeInvitation(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/audit", async (c) => {
    const before = z.coerce.number().int().positive().optional().safeParse(c.req.query("before"));
    if (!before.success) throw fail(400, "before must be a number");
    return c.json(await core.listAudit(c.get("ctx"), before.data ? { before: before.data } : {}));
  });
  api.get("/audit/verify", async (c) => c.json(await core.verifyAudit(c.get("ctx"))));

  api.all("*", () => {
    throw fail(404, "Not found");
  });
  app.route("/api/v1", api);

  if (deps.webRoot) {
    const root = deps.webRoot;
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

  app.notFound((c) => c.json({ error: "Not found" }, 404));
  app.onError((error, c) => {
    if (error instanceof core.AppError) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError) {
      const [first] = error.issues;
      return c.json({ error: first?.message ?? "Check what you entered", field: first?.path.join(".") }, 400);
    }
    if (error instanceof HTTPException) return c.json({ error: error.message || "Request refused" }, error.status);
    console.error(`[error] ${c.req.method} ${c.req.path}`, error);
    return c.json({ error: "Something went wrong on our side. Try again." }, 500);
  });
  return app;
}
