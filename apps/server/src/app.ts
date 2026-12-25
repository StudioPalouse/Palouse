import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { detect, type GitHub, GitHubError, mainAuthor, parseRepo } from "@palouse/ingest";
import {
  acceptInvitationInput,
  type Connections,
  createAppInput,
  createInvitationInput,
  createPersonInput,
  createTeamInput,
  deleteOrganizationInput,
  findingsQuery,
  fixPromptQuery,
  inspectRepoInput,
  invitationTokenInput,
  type Me,
  mustSetUpTwoStep,
  needsTwoStep,
  onboardingInput,
  readNotificationsInput,
  standardInput,
  updateAppInput,
  updateMemberInput,
  updateOrganizationInput,
  updateSystemInput,
} from "@palouse/schemas";
import { sql } from "drizzle-orm";
import { Hono, type Context as HonoContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { type Auth, createAccount, startTwoStep } from "./auth.ts";
import { CONFIRM, handleAuth } from "./auth-routes.ts";
import type { config as Config } from "./config.ts";
import { openState, sealState } from "./github-state.ts";
import { atMost, oneAtATime, worthRecording } from "./limits.ts";
import { logError } from "./log.ts";
import { invitationEmail, invitationUrl, organizationDeletedEmail, sendMail, twoStepOffEmail } from "./mail.ts";
import { signUpRoutes } from "./sign-up.ts";

type User = core.Context["user"];
type SignedIn = { user: User; sessionId: string; twoStep: boolean };
type Env = { Variables: { user: User; signedIn: SignedIn; ctx: core.Context } };

/** The person has to do something about their sign-in first. The web app reads the code and helps them do it. */
class SignInStep extends Error {
  readonly body: { error: string; code: string };
  constructor(body: { error: string; code: string }) {
    super(body.error);
    this.body = body;
  }
}
const TWO_STEP = { error: "Set up two-step sign-in first. You need it in this organization.", code: "two_step" };
const TWO_STEP_FOR_THIS = { error: "Set up two-step sign-in before you change who can get in", code: "two_step" };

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

export function createServer(deps: {
  db: Db;
  auth: Auth;
  config: typeof Config;
  github: GitHub;
  webRoot?: string;
  /** Called when a scan is waiting. Missing when no scanner is set up. */
  onScan?: () => void;
}) {
  const { db, auth, config, github } = deps;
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
  const worthSaving = worthRecording();
  const withinReach = atMost(60);
  app.all("/api/auth/*", (c) => handleAuth(c.req.raw, clientIp(c), { db, auth, config, withinReach, worthSaving }));

  const api = new Hono<Env>();
  const allowed = atMost(300);
  // Reading a large repo takes a good part of a small server's memory, so only one is read at a time.
  const reading = oneAtATime(5);

  // Requests that change something must come from our own pages, not another site using the visitor's cookie.
  api.use(async (c, next) => {
    if (c.req.method !== "GET" && !config.origins.includes(c.req.header("origin") ?? "")) {
      throw fail(403, "This request came from another site");
    }
    await next();
  });

  const signedIn = async (c: HonoContext): Promise<SignedIn | null> => {
    const found = await auth.api.getSession({ headers: c.req.raw.headers });
    return (
      found && {
        user: { id: found.user.id, name: found.user.name, email: found.user.email },
        sessionId: found.session.id,
        twoStep: !!found.user.twoFactorEnabled,
      }
    );
  };
  const twoStepOf = async ({ user, twoStep }: SignedIn) => ({
    twoStep,
    twoStepSkipUntil: (await core.twoStepSkipUntil(db, user.id))?.toISOString() ?? null,
  });
  /** For changes to who has access. An open laptop shouldn't be enough to make them. */
  const confirmed = createMiddleware<Env>(async (c, next) => {
    // Others are refused by the role check, which says why.
    if (c.get("ctx").role === "admin") {
      const { sessionId, twoStep } = c.get("signedIn");
      // Someone who put it off can work, but not hand out access with only a password.
      if (!twoStep) throw new SignInStep(TWO_STEP_FOR_THIS);
      if (!(await core.confirmedRecently(db, sessionId))) throw new SignInStep(CONFIRM);
    }
    await next();
  });

  api.route(
    "/sign-up",
    signUpRoutes({
      db,
      auth,
      config,
      clientIp,
      read: body,
      signedInAs: async (c) => (await signedIn(c))?.user ?? null,
    }),
  );

  // Routes for people who only have an invitation link.
  api.post("/invitations/preview", async (c) => {
    const { token } = await body(c, invitationTokenInput);
    return c.json(await core.previewInvitation(db, token));
  });
  api.post("/invitations/accept", async (c) => {
    const input = await body(c, acceptInvitationInput);
    let user = (await signedIn(c))?.user;
    if (!user) {
      const invitation = await core.previewInvitation(db, input.token);
      if (invitation.hasAccount) throw fail(401, `Sign in as ${invitation.email} to accept`);
      if (!input.name || !input.password) throw fail(400, "Enter your name and a password");
      user = await createAccount(auth, { email: invitation.email, name: input.name, password: input.password });
    }
    return c.json(await core.acceptInvitation(db, input.token, user));
  });

  api.use(async (c, next) => {
    const found = await signedIn(c);
    if (!found) throw fail(401, "Sign in first");
    c.set("signedIn", found);
    c.set("user", found.user);
    if (!allowed(found.user.id))
      throw new core.AppError(429, "That's a lot of requests at once. Wait a minute, then try again.");
    await next();
  });

  api.get("/me", async (c) => {
    const { user } = c.get("signedIn");
    return c.json({
      user: { ...user, ...(await twoStepOf(c.get("signedIn"))) },
      organizations: await core.listOrganizations(db, user.id),
      aiReviewAvailable: !!config.review,
    } satisfies Me);
  });
  api.post("/me/two-step", async (c) => {
    const { user } = c.get("signedIn");
    const setup = await startTwoStep(auth, db, user);
    await core.recordSecurityEvent(db, {
      type: "two_step_started",
      ok: !!setup,
      userId: user.id,
      ip: clientIp(c),
      userAgent: c.req.header("user-agent"),
    });
    if (!setup) throw new core.AppError(409, "Two-step sign-in is already on. Change your phone on the account page.");
    return c.json(setup);
  });
  api.post("/me/two-step-skip", async (c) => {
    const { user } = c.get("signedIn");
    const until = await core.skipTwoStep(db, user.id);
    await core.recordSecurityEvent(db, {
      type: "two_step_skipped",
      ok: true,
      userId: user.id,
      ip: clientIp(c),
      userAgent: c.req.header("user-agent"),
    });
    return c.json({ until });
  });

  // GitHub sends the admin back here. The state says which organization they started from.
  api.get("/connections/github/callback", async (c) => {
    const user = c.get("user");
    let place = "";
    const back = (result: string) => c.redirect(`${place}/apps/new?github=${result}`);
    const state = openState(c.req.query("state"), config.authSecret);
    if (!state || state.userId !== user.id) return back("expired");
    const org = (await core.listOrganizations(db, user.id)).find((o) => o.id === state.organizationId);
    if (org) place = `/${org.slug}`;
    if (org?.role !== "admin") return back("not-allowed");
    const code = c.req.query("code");
    // An organization member who isn't a GitHub admin can only ask for the install.
    if (c.req.query("setup_action") === "request") return back("requested");
    if (!code) return back("canceled");
    const mine = await github.administeredInstallations(code).catch((error) => {
      logError("github", error);
      return null;
    });
    if (!mine) return back("failed");
    const wanted = c.req.query("installation_id");
    const chosen = wanted ? mine.filter((i) => i.id === wanted) : mine;
    const [installation] = chosen;
    if (!installation) return back(wanted ? "not-admin" : "not-installed");
    if (chosen.length > 1) return back("several");
    await core.connectGitHub({ db, organizationId: org.id, user, role: org.role }, installation);
    return back("connected");
  });

  // Everything below belongs to one organization. The header only picks among the person's own memberships.
  api.use(async (c, next) => {
    const user = c.get("user");
    const mine = await core.listOrganizations(db, user.id);
    const wanted = c.req.header("palouse-organization");
    const org = wanted ? mine.find((o) => o.id === wanted) : mine[0];
    if (!org) throw fail(403, "You aren't a member of this organization");
    if (needsTwoStep(org) && !c.get("signedIn").twoStep) {
      if (mustSetUpTwoStep(org, { ...user, ...(await twoStepOf(c.get("signedIn"))) })) {
        throw new SignInStep(TWO_STEP);
      }
    }
    c.set("ctx", { db, organizationId: org.id, user, role: org.role });
    await next();
  });

  api.get("/apps", async (c) => c.json(await core.listApps(c.get("ctx"))));
  api.post("/apps", async (c) => c.json(await core.createApp(c.get("ctx"), await body(c, createAppInput)), 201));
  api.get("/apps/:id", async (c) => c.json(await core.getApp(c.get("ctx"), idParam(c))));
  api.patch("/apps/:id", async (c) =>
    c.json(await core.updateApp(c.get("ctx"), idParam(c), await body(c, updateAppInput))),
  );

  api.get("/apps/:id/scans", async (c) => c.json(await core.listScans(c.get("ctx"), idParam(c))));
  api.post("/apps/:id/scans", async (c) => {
    const ctx = c.get("ctx");
    const id = idParam(c);
    if (!deps.onScan) throw new core.AppError(409, "Scanning isn't set up on this Palouse yet");
    const { canEdit } = await core.getApp(ctx, id);
    // Only counts people who may scan, so nobody else can use up the limit. Scans cost the host money.
    if (canEdit) {
      await core.limit(db, `scan:${id}`, {
        max: 10,
        minutes: 60,
        message: "This app was scanned 10 times in the last hour. Wait a while, then try again.",
      });
      await core.limit(db, `scans:${ctx.organizationId}`, {
        max: 200,
        minutes: 24 * 60,
        message: "Your organization has run 200 scans today. Try again tomorrow.",
      });
    }
    const scan = await core.requestScan(ctx, id);
    deps.onScan();
    return c.json(scan, 202);
  });
  api.get("/apps/:id/fix-prompt", async (c) => {
    const { findingId } = fixPromptQuery.parse(c.req.query());
    return c.json(await core.getFixPrompt(c.get("ctx"), idParam(c), findingId));
  });
  api.get("/scans/:id", async (c) => c.json(await core.getScan(c.get("ctx"), idParam(c))));
  api.get("/findings", async (c) => {
    const query = findingsQuery.parse(c.req.query());
    return c.json(await core.listFindings(c.get("ctx"), query));
  });
  api.get("/findings/:id", async (c) => c.json(await core.getFinding(c.get("ctx"), idParam(c))));

  api.get("/notifications", async (c) => c.json(await core.listNotifications(c.get("ctx"))));
  api.post("/notifications/read", async (c) => {
    await core.readNotifications(c.get("ctx"), (await body(c, readNotificationsInput)).ids);
    return c.body(null, 204);
  });

  api.get("/systems", async (c) => c.json(await core.listSystems(c.get("ctx"))));
  api.patch("/systems/:id", async (c) =>
    c.json(await core.updateSystem(c.get("ctx"), idParam(c), await body(c, updateSystemInput))),
  );

  // Reads a repository so the person doesn't have to describe it. Nothing is registered until they confirm.
  api.post("/repo-inspections", async (c) => {
    const ctx = c.get("ctx");
    const input = await body(c, inspectRepoInput);
    const target = parseRepo(input.repo);
    if (!target) throw new GitHubError("not_found", "Paste a GitHub link, like https://github.com/company/app");
    const installation = await core.installationFor(ctx, { owner: target.owner });
    await core.limit(db, `inspect:${ctx.user.id}`, {
      max: 60,
      minutes: 60,
      message: "You've added a lot of repos in the last hour. Wait a while, then try again.",
    });
    const inspection = await reading(async () => {
      const snapshot = await github.readRepo(
        { ...target, folder: input.folder || target.folder },
        installation ?? undefined,
      );
      const { facts } = snapshot;
      return core.saveInspection(ctx, snapshot, detect(facts), mainAuthor(facts.commits));
    });
    if (!inspection) throw new core.AppError(429, "Palouse is busy reading other repos. Try again in a minute.");
    return c.json(inspection, 201);
  });

  api.get("/connections", async (c) =>
    c.json({
      available: github.configured,
      connections: await core.listConnections(c.get("ctx"), github),
    } satisfies Connections),
  );
  // Doesn't ask for a code. GitHub asks who they are, and it only lets Palouse read what they pick there.
  api.post("/connections/github", async (c) => {
    const { organizationId, user, role } = c.get("ctx");
    if (role !== "admin") throw fail(403, "Only admins can do this");
    const { installed } = await body(c, z.strictObject({ installed: z.boolean() }));
    const state = sealState({ organizationId, userId: user.id }, config.authSecret);
    return c.json({ url: installed ? github.authorizeUrl(state) : github.installUrl(state) });
  });
  api.get("/connections/:id/repositories", async (c) =>
    c.json(await github.listRepositories((await core.installationFor(c.get("ctx"), { id: idParam(c) })) ?? "")),
  );
  api.delete("/connections/:id", confirmed, async (c) => {
    await core.disconnect(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.patch("/organization", confirmed, async (c) => {
    const input = await body(c, updateOrganizationInput);
    if (input.aiReview && !config.review) {
      throw new core.AppError(
        409,
        "The AI review isn't set up on this Palouse. Whoever runs it has to add a key first.",
      );
    }
    await core.updateOrganization(c.get("ctx"), input);
    return c.body(null, 204);
  });
  // Doesn't ask for a code: it works once, before there's anyone else here, and can only make sign-in stricter.
  api.post("/organization/onboarding", async (c) => {
    await core.finishOnboarding(c.get("ctx"), await body(c, onboardingInput));
    return c.body(null, 204);
  });
  api.delete("/organization", confirmed, async (c) => {
    const { name } = await body(c, deleteOrganizationInput);
    const { admins, ...deleted } = await core.deleteOrganization(c.get("ctx"), name);
    // Every admin hears about it, so one person can't do this unnoticed.
    for (const to of admins) {
      const mail = organizationDeletedEmail({ to, by: c.get("user").name, ...deleted });
      await sendMail(mail, config).catch((error) => logError("mail", error));
    }
    return c.body(null, 204);
  });

  api.get("/standards", async (c) => c.json(await core.listStandards(c.get("ctx"))));
  api.post("/standards", async (c) =>
    c.json(await core.createStandard(c.get("ctx"), await body(c, standardInput)), 201),
  );
  api.patch("/standards/:id", async (c) =>
    c.json(await core.updateStandard(c.get("ctx"), idParam(c), await body(c, standardInput))),
  );
  api.delete("/standards/:id", async (c) => {
    await core.deleteStandard(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/people", async (c) => c.json(await core.listPeople(c.get("ctx"))));
  api.post("/people", async (c) =>
    c.json(await core.createPerson(c.get("ctx"), await body(c, createPersonInput)), 201),
  );
  api.get("/teams", async (c) => c.json(await core.listTeams(c.get("ctx"))));
  api.post("/teams", async (c) => c.json(await core.createTeam(c.get("ctx"), await body(c, createTeamInput)), 201));

  api.get("/members", async (c) => c.json(await core.listMembers(c.get("ctx"))));
  api.patch("/members/:id", confirmed, async (c) => {
    const { role } = await body(c, updateMemberInput);
    await core.changeRole(c.get("ctx"), idParam(c), role);
    return c.body(null, 204);
  });
  api.delete("/members/:id", confirmed, async (c) => {
    await core.removeMember(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.delete("/members/:id/two-step", confirmed, async (c) => {
    const who = await core.resetTwoStep(c.get("ctx"), idParam(c));
    const mail = twoStepOffEmail({ to: who.email, by: c.get("user").name, baseUrl: config.baseUrl });
    await sendMail(mail, config).catch((error) => logError("mail", error));
    return c.body(null, 204);
  });

  api.get("/invitations", async (c) => c.json(await core.listInvitations(c.get("ctx"))));
  api.post("/invitations", confirmed, async (c) => {
    const ctx = c.get("ctx");
    const input = await body(c, createInvitationInput);
    if (config.signUp && !core.isWorkEmail(input.email)) throw new core.AppError(400, core.WORK_EMAIL);
    // Only an admin's count, so nobody else can use up the limit.
    if (ctx.role === "admin") {
      await core.limit(db, `invite:${ctx.organizationId}:${input.email}`, {
        max: 5,
        minutes: 60,
        message: "That person was just invited several times. Wait an hour before sending another.",
      });
      await core.limit(db, `invites:${ctx.organizationId}`, {
        max: 200,
        minutes: 24 * 60,
        message: "Your organization has sent 200 invitations today. Try again tomorrow.",
      });
    }
    const { token, organizationName, invitation } = await core.createInvitation(ctx, input);
    const url = invitationUrl(config.baseUrl, token);
    const mail = invitationEmail({
      to: invitation.email,
      organization: organizationName,
      invitedBy: ctx.user.name,
      url,
    });
    const { sent } = await sendMail(mail, config).catch(async (error) => {
      logError("mail", error);
      await core.revokeInvitation(ctx, invitation.id);
      throw new HTTPException(503, { message: "The email didn't go out. Try again in a few minutes." });
    });
    // Without a mail service, the admin passes the link on. With one, only the mailbox gets it, which
    // proves that whoever uses it owns the address.
    return c.json({ invitation, sent, link: sent ? null : url }, 201);
  });
  api.delete("/invitations/:id", confirmed, async (c) => {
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
    if (error instanceof SignInStep) return c.json(error.body, 403);
    if (error instanceof core.AppError) {
      if (error.status === 403) {
        const refused = {
          type: "refused",
          ok: false,
          userId: (c.get("user") as User | undefined)?.id,
          ip: clientIp(c),
          userAgent: c.req.header("user-agent"),
          detail: `${c.req.method} ${c.req.path}`,
        } as const;
        if (worthSaving(refused)) {
          void core.recordSecurityEvent(db, refused).catch((e) => logError("security-event", e));
        }
      }
      return c.json({ error: error.message }, error.status);
    }
    if (error instanceof GitHubError) {
      return error.reason === "not_found"
        ? c.json({ error: error.message, field: "repo" }, 400)
        : c.json({ error: error.message }, error.reason === "removed" ? 409 : 503);
    }
    if (error instanceof z.ZodError) {
      const [first] = error.issues;
      return c.json({ error: first?.message ?? "Check what you entered", field: first?.path.join(".") }, 400);
    }
    if (error instanceof HTTPException) return c.json({ error: error.message || "Request refused" }, error.status);
    logError(`${c.req.method} ${c.req.path}`, error);
    return c.json({ error: "Something went wrong on our side. Try again." }, 500);
  });
  return app;
}
