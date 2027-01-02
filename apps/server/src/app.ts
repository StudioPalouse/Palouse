import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { detect, type Entra, EntraError, type GitHub, GitHubError, mainAuthor, parseRepo } from "@palouse/ingest";
import { policyJsonSchema } from "@palouse/policy";
import type { SafeGet } from "@palouse/safe-fetch";
import {
  AGENT_FORMATS,
  acceptInvitationInput,
  addSeenSystemInput,
  agentAskingInput,
  aiProfileInput,
  aiRolloutInput,
  aiUsageInput,
  answerAgentInput,
  answerRequestInput,
  askApprovalInput,
  askSystemApprovalInput,
  askWaiverInput,
  auditQuery,
  buildContextInput,
  type Connections,
  clearResultsInput,
  commentInput,
  createAiRequestInput,
  createAppInput,
  createArtifactInput,
  createCapabilityInput,
  createDesignSystemInput,
  createIncidentInput,
  createInvitationInput,
  createPersonInput,
  createRequestInput,
  createStageInput,
  createStandardInput,
  createSystemInput,
  createSystemsInput,
  createTeamInput,
  createTokenInput,
  createUseCaseInput,
  createVendorInput,
  DATASETS,
  decideAiRequestInput,
  decideApprovalInput,
  decideRequestInput,
  declineProposalInput,
  deleteOrganizationInput,
  designFileInput,
  dismissSeenSystemInput,
  exportQuery,
  findingsQuery,
  fixPromptQuery,
  importInput,
  incidentImpactInput,
  inspectRepoInput,
  invitationTokenInput,
  type Me,
  moduleOn,
  mustSetUpTwoStep,
  nameHostInput,
  needsTwoStep,
  type Organization,
  onboardingInput,
  packagesQuery,
  previewChecksInput,
  previewRulesInput,
  proposeStandardInput,
  publishDesignSystemInput,
  publishRulesInput,
  publishStandardInput,
  readNotificationsInput,
  removeMemberInput,
  reviewInput,
  ruledOutDecisionInput,
  saveDesignDraftInput,
  searchQuery,
  sendResultsQuery,
  stageOrderInput,
  systemLogoInput,
  systemNeedsApprovalInput,
  systemOwnerInput,
  systemUpdateInput,
  systemUpdatesQuery,
  teamDesignSystemInput,
  updateAiRequestInput,
  updateAppInput,
  updateArtifactInput,
  updateCapabilityInput,
  updateDesignSystemInput,
  updateIncidentInput,
  updateMemberInput,
  updateOrganizationInput,
  updatePersonInput,
  updateRequestInput,
  updateStageInput,
  updateSystemInput,
  updateTeamInput,
  updateUseCaseInput,
  updateVendorInput,
  withdrawInput,
  withdrawSystemApprovalInput,
} from "@palouse/schemas";
import { siteOf } from "@palouse/url-check";
import { Hono, type Context as HonoContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  agentMetadata,
  agentsCanSignIn,
  handleAgentAuth,
  isAgentRoute,
  passOnAnswer,
  READ,
  readAsked,
  WRITE,
} from "./agent-auth.ts";
import { type Auth, CLIENT_IP_HEADER, createAccount, startTwoStep } from "./auth.ts";
import { CONFIRM, handleAuth } from "./auth-routes.ts";
import type { config as Config } from "./config.ts";
import { newNonce, openConsent, openSignIn, sealConsent, sealSignIn } from "./entra-state.ts";
import { newsIn, signedByGitHub } from "./github-hook.ts";
import { openState, sealState } from "./github-state.ts";
import {
  answerErrors,
  baseServer,
  body,
  clientIpFrom,
  fail,
  fromOurPages,
  idParam,
  SignInStep,
  serveWeb,
  versionParam,
} from "./http.ts";
import { atMost, networkOf, oneAtATime, worthRecording } from "./limits.ts";
import { logError } from "./log.ts";
import { invitationEmail, invitationUrl, organizationDeletedEmail, sendMail, twoStepOffEmail } from "./mail.ts";
import { answerAgent } from "./mcp.ts";
import { readSent } from "./results.ts";
import { signUpRoutes } from "./sign-up.ts";
import { mayUse } from "./token-routes.ts";
import type { Uploads } from "./uploads.ts";

type User = core.Context["user"];
type SignedIn = { user: User; sessionId: string; twoStep: boolean };
/** With an API token there is a context from the start and nobody is signed in. */
type Env = { Variables: { user: User; signedIn: SignedIn; ctx: core.Context } };

const IMAGES = /^\/api\/v1\/(systems\/[^/]+\/logo|icons|design-systems\/[^/]+\/files\/[^/]+)$/;
const BUSY = "That's a lot of requests at once. Wait a minute, then try again.";
const TWO_STEP = { error: "Set up two-step sign-in first. You need it in this organization.", code: "two_step" };
const TWO_STEP_FOR_THIS = { error: "Set up two-step sign-in before you change who can get in", code: "two_step" };

export function createServer(deps: {
  db: Db;
  auth: Auth;
  config: typeof Config;
  github: GitHub;
  entra: Entra;
  webRoot?: string;
  /** Reads public websites, for the icons of systems. Missing when that's turned off. */
  readPublic?: SafeGet;
  /** Called when a scan is waiting. Missing when no scanner is set up. */
  /** Holds uploaded code until it's scanned. */
  uploads?: Uploads;
  onScan?: () => void;
  /** Called when a check of an address is waiting. */
  onCheck?: () => void;
  /** Called when there may be a job that shouldn't wait for the next minute, such as an email. */
  onJob?: () => void;
}) {
  const { db, auth, config, github, entra } = deps;
  const clientIp = clientIpFrom(config);
  const app = baseServer<Env>(db, config);
  const worthSaving = worthRecording();
  const withinReach = atMost(60);
  const agents = agentsCanSignIn(config.baseUrl);
  // Hosted assistants send everyone's requests from a few addresses, so there's more room than for people.
  const agentsWithinReach = atMost(600);
  const visitor = (c: HonoContext) => ({ ip: clientIp(c), ipHeader: CLIENT_IP_HEADER });
  app.use("/api/auth/*", async (c, next) => {
    if (!agents || !isAgentRoute(c.req.raw)) return next();
    if (config.rateLimit && !agentsWithinReach(networkOf(clientIp(c)))) throw new core.AppError(429, BUSY);
    return handleAgentAuth(c.req.raw, auth, config.baseUrl, visitor(c));
  });
  // Anything else under this address isn't there, instead of being a page of the web app.
  app.all("/.well-known/*", async (c) => {
    const known = agents && c.req.method === "GET" && agentsWithinReach(networkOf(clientIp(c)));
    return (known && (await agentMetadata(c.req.raw, auth, config.baseUrl))) || c.notFound();
  });
  app.all("/api/auth/*", (c) => handleAuth(c.req.raw, clientIp(c), { db, auth, config, withinReach, worthSaving }));

  // From GitHub and not from a person, so it's outside the checks on sign-in. The signature is what lets it in.
  const forgedHooks = atMost(60);
  app.post("/api/v1/hooks/github", async (c) => {
    const secret = config.github.app?.webhookSecret;
    if (!secret) return c.notFound();
    const from = networkOf(clientIp(c));
    if (!forgedHooks(from, 0)) throw new core.AppError(429, BUSY);
    const sent = new Uint8Array(await c.req.arrayBuffer());
    if (!signedByGitHub(sent, c.req.header("x-hub-signature-256"), secret)) {
      forgedHooks(from);
      throw fail(401, "The signature doesn't match");
    }
    const news = newsIn(
      c.req.header("x-github-event"),
      c.req.header("x-github-delivery"),
      Buffer.from(sent).toString("utf8"),
    );
    // Only notes what to look at. GitHub waits 10 seconds for an answer, and asking it things can take longer.
    // Without a scanner, nothing would ever take the scan of a push.
    const useful = news && ((news.branch === undefined && !news.again) || deps.onScan);
    if (useful && (await core.takeGitHubNews(db, news))) deps.onJob?.();
    return c.json({ ok: true }, 202);
  });

  // For editors, which check release rules while someone writes them and can't sign in. It's the same for everyone.
  const rulesSchema = policyJsonSchema();
  app.get("/api/v1/policy/schema.json", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(rulesSchema);
  });

  const api = new Hono<Env>();
  const allowed = atMost(config.requestsPerMinute);
  // A page of systems asks for a picture of each, so those have a limit of their own.
  const allowedImages = atMost(1_000);
  const isImage = (c: HonoContext) => c.req.method === "GET" && IMAGES.test(c.req.path);
  const withinLimit = (c: HonoContext, who: string) => (isImage(c) ? allowedImages : allowed)(who);
  // Reading a large repo takes a good part of a small server's memory, so only one is read at a time.
  const reading = oneAtATime(5);
  // A large file holds a connection to the database for some seconds.
  const importing = oneAtATime(5);
  // Results from other scanners are up to 30 MB of JSON.
  const receiving = oneAtATime(5);

  const ours = fromOurPages(config);
  const badTokens = atMost(60);
  /** Who a token acts for. Says so when it doesn't work, and keeps count, so nobody can go on guessing. */
  const openToken = async (c: HonoContext, token: string) => {
    const ip = clientIp(c);
    if (!badTokens(networkOf(ip), 0)) throw new core.AppError(429, BUSY);
    const found = await core.openToken(db, token);
    if (found) return found;
    badTokens(networkOf(ip));
    const refused = {
      type: "token_refused",
      ok: false,
      ip,
      userAgent: c.req.header("user-agent"),
      detail: `${c.req.method} ${c.req.path}`,
    } as const;
    if (worthSaving(refused)) await core.recordSecurityEvent(db, refused);
    throw fail(401, "This token doesn't work. It may have expired or been removed. Make a new one in Palouse.");
  };
  // A token takes the place of the cookie, which is then never read. Other sites can't make a browser send one.
  api.use(async (c, next) => {
    const sent = /^bearer(?: +(.*))?$/i.exec(c.req.header("authorization") ?? "");
    if (!sent) return ours(c, next);
    const { ctx, org, twoStep } = await openToken(c, sent[1]?.trim() ?? "");
    if (!ctx.token || !withinLimit(c, `token:${ctx.token.id}`)) throw new core.AppError(429, BUSY);
    if (!mayUse(ctx.token.scope, c.req.method, c.req.path.replace(/^\/api\/v1/, ""))) {
      throw fail(403, `A token with the scope "${ctx.token.scope}" can't do this`);
    }
    await checkTwoStep(org, { user: ctx.user, twoStep });
    c.set("user", ctx.user);
    c.set("ctx", ctx);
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
  const twoStepOf = async ({ user, twoStep }: Pick<SignedIn, "user" | "twoStep">) => ({
    twoStep,
    twoStepSkipUntil: (await core.twoStepSkipUntil(db, user.id))?.toISOString() ?? null,
  });
  /** Whether the organization lets this person in without two-step sign-in, or for a few more days. */
  const checkTwoStep = async (org: Organization, who: Pick<SignedIn, "user" | "twoStep">) => {
    if (!needsTwoStep(org) || who.twoStep) return;
    if (mustSetUpTwoStep(org, { ...who.user, ...(await twoStepOf(who)) })) throw new SignInStep(TWO_STEP);
  };
  const checkConfirmed = async ({ sessionId, twoStep }: SignedIn) => {
    // Someone who put it off can work, but not hand out access with only a password.
    if (!twoStep) throw new SignInStep(TWO_STEP_FOR_THIS);
    if (!(await core.confirmedRecently(db, sessionId))) throw new SignInStep(CONFIRM);
  };
  /** For changes to who has access. An open laptop shouldn't be enough to make them. */
  const confirmed = createMiddleware<Env>(async (c, next) => {
    // Others are refused by the role check, which says why.
    if (c.get("ctx").role === "admin") await checkConfirmed(c.get("signedIn"));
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
      // Checked before the account is made, so a refusal leaves nothing behind.
      if (input.organizationName && !invitation.firstAdmin) {
        throw fail(403, "Only the first admin can name the organization here");
      }
      user = await createAccount(auth, { email: invitation.email, name: input.name, password: input.password });
    }
    return c.json(await core.acceptInvitation(db, input.token, user, input.organizationName));
  });

  api.use(async (c, next) => {
    if (c.get("ctx")) return next();
    const found = await signedIn(c);
    if (!found) throw fail(401, "Sign in first");
    c.set("signedIn", found);
    c.set("user", found.user);
    if (!withinLimit(c, found.user.id)) throw new core.AppError(429, BUSY);
    await next();
  });

  api.get("/me", async (c) => {
    const { user } = c.get("signedIn");
    return c.json({
      user: { ...user, ...(await twoStepOf(c.get("signedIn"))) },
      organizations: await core.listOrganizations(db, user.id),
      suspended: await core.listSuspended(db, user.id),
      aiReviewAvailable: !!config.review,
      agentsCanSignIn: agents,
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
    await core.connectGitHub({ db, organizationId: org.id, user, role: org.role, modules: org.modules }, installation);
    return back("connected");
  });

  // Microsoft sends the admin back here twice: when they've approved Palouse, and when they've signed in.
  const entraCallback = `${config.baseUrl}/api/v1/integrations/entra/callback`;
  api.get("/integrations/entra/callback", async (c) => {
    const user = c.get("user");
    let place = "";
    const back = (result: string) => c.redirect(`${place}/import?entra=${result}`);
    const signIn = openSignIn(c.req.query("state"), config.authSecret);
    const state = signIn ?? openConsent(c.req.query("state"), config.authSecret);
    if (!state || state.userId !== user.id) return back("expired");
    const org = (await core.listOrganizations(db, user.id)).find((o) => o.id === state.organizationId);
    if (org) place = `/${org.slug}`;
    if (org?.role !== "admin" || !moduleOn(org.modules, "systems")) return back("not-allowed");
    if (!signIn) {
      const tenantId = c.req.query("tenant");
      if (c.req.query("admin_consent")?.toLowerCase() !== "true" || !entra.isTenant(tenantId)) return back("canceled");
      const nonce = newNonce();
      const next = sealSignIn({ organizationId: org.id, userId: user.id, tenantId, nonce }, config.authSecret);
      return c.redirect(entra.signInUrl(tenantId, entraCallback, next, nonce));
    }
    const code = c.req.query("code");
    if (!code) return back("canceled");
    const { tenantId, nonce } = signIn;
    try {
      await entra.verifyAdmin({ tenantId, code, redirectUri: entraCallback, nonce });
    } catch (error) {
      if (!(error instanceof EntraError)) throw error;
      if (error.reason === "unavailable") logError("entra", error);
      return back(error.reason === "unavailable" ? "failed" : "not-admin");
    }
    await core.connectEntra({ db, organizationId: org.id, user, role: org.role, modules: org.modules }, tenantId);
    return back("connected");
  });

  // The page where someone allows an agent. The organization is one of the answers, so it isn't known yet.
  api.post("/connected-agents/asking", async (c) => {
    if (!agents) throw fail(404, "Not found");
    const { clientId, redirectUri, scopes } = readAsked((await body(c, agentAskingInput)).query);
    return c.json(await core.agentAsking(db, { clientId, redirectUri, asksToWrite: scopes.includes(WRITE) }));
  });
  api.post("/connected-agents/answer", async (c) => {
    if (!agents) throw fail(404, "Not found");
    const input = await body(c, answerAgentInput);
    const pass = (answer: Parameters<typeof passOnAnswer>[4]) =>
      passOnAnswer(auth, config.baseUrl, c.req.raw.headers, visitor(c), answer);
    if (!input.allow) return c.json({ url: (await pass({ allow: false, query: input.query })).url });
    const { user } = c.get("signedIn");
    const org = (await core.listOrganizations(db, user.id)).find((o) => o.id === input.organizationId);
    if (!org) throw fail(403, "You aren't a member of this organization");
    await checkTwoStep(org, c.get("signedIn"));
    // Like a token, it keeps working long after they've signed out.
    await checkConfirmed(c.get("signedIn"));
    const ctx = { db, organizationId: org.id, user, role: org.role, modules: org.modules };
    const asked = readAsked(input.query);
    const scopes = asked.scopes.filter((s) => s !== WRITE || input.access === "write");
    const access = scopes.includes(WRITE) ? "write" : "read";
    if (access === "read" && !scopes.includes(READ)) {
      throw new core.AppError(400, "This agent only asked to make changes. Let it, or don't connect it.");
    }
    const id = await core.agentIdFor(ctx, asked.clientId);
    const ref = core.writeAgentRef({ organizationId: org.id, id });
    const { url, allowed } = await pass({ allow: true, query: input.query, scopes, ref });
    // The agent can't have used its code yet, because this answer is what brings it there.
    if (allowed) await core.connectAgent(ctx, { id, clientId: asked.clientId, access });
    return c.json({ url });
  });

  // Everything below belongs to one organization. The header only picks among the person's own memberships, and so
  // does the address of an image, because a page can't send a header with one.
  api.use(async (c, next) => {
    if (c.get("ctx")) return next();
    const user = c.get("user");
    const mine = await core.listOrganizations(db, user.id);
    const wanted = c.req.header("palouse-organization") ?? (isImage(c) ? c.req.query("organization") : undefined);
    const org = wanted ? mine.find((o) => o.id === wanted) : mine[0];
    if (!org) throw fail(403, "You aren't a member of this organization");
    await checkTwoStep(org, c.get("signedIn"));
    c.set("ctx", { db, organizationId: org.id, user, role: org.role, modules: org.modules });
    await next();
  });

  api.get("/getting-started", async (c) => c.json(await core.getGettingStarted(c.get("ctx"))));
  api.post("/getting-started/dismiss", async (c) => {
    await core.dismissGettingStarted(c.get("ctx"));
    return c.body(null, 204);
  });
  api.get("/overview", async (c) => c.json(await core.getOverview(c.get("ctx"))));
  api.get("/search", async (c) => c.json(await core.search(c.get("ctx"), searchQuery.parse(c.req.query()).q)));

  api.get("/apps", async (c) => c.json(await core.listApps(c.get("ctx"))));
  api.post("/apps", async (c) => c.json(await core.createApp(c.get("ctx"), await body(c, createAppInput)), 201));
  api.get("/apps/:id", async (c) => c.json(await core.getApp(c.get("ctx"), idParam(c))));
  api.patch("/apps/:id", async (c) => {
    const saved = await core.updateApp(c.get("ctx"), idParam(c), await body(c, updateAppInput));
    // Another tier can change what GitHub shows.
    deps.onJob?.();
    return c.json(saved);
  });
  api.post("/apps/:id/confirm", async (c) => {
    const saved = await core.confirmApp(c.get("ctx"), idParam(c));
    deps.onJob?.();
    return c.json(saved);
  });
  api.post("/apps/:id/seen-systems/add", async (c) =>
    c.json(await core.addSeenSystem(c.get("ctx"), idParam(c), await body(c, addSeenSystemInput))),
  );
  api.post("/apps/:id/seen-systems/dismiss", async (c) =>
    c.json(await core.dismissSeenSystem(c.get("ctx"), idParam(c), (await body(c, dismissSeenSystemInput)).key)),
  );
  api.post("/apps/:id/hosts", async (c) =>
    c.json(await core.nameHost(c.get("ctx"), idParam(c), await body(c, nameHostInput))),
  );

  api.get("/requests", async (c) => c.json(await core.listRequests(c.get("ctx"))));
  api.post("/requests", async (c) =>
    c.json(await core.createRequest(c.get("ctx"), await body(c, createRequestInput)), 201),
  );
  api.get("/requests/:id", async (c) => c.json(await core.getRequest(c.get("ctx"), idParam(c))));
  api.patch("/requests/:id", async (c) =>
    c.json(await core.updateRequest(c.get("ctx"), idParam(c), await body(c, updateRequestInput))),
  );
  api.post("/requests/:id/answer", async (c) =>
    c.json(await core.answerRequest(c.get("ctx"), idParam(c), await body(c, answerRequestInput))),
  );
  api.post("/requests/:id/decision", async (c) =>
    c.json(await core.decideRequest(c.get("ctx"), idParam(c), await body(c, decideRequestInput))),
  );

  /** Scans cost the host money. */
  const limitScans = async (ctx: core.Context, id: string) => {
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
  };
  api.get("/apps/:id/scans", async (c) => c.json(await core.listScans(c.get("ctx"), idParam(c))));
  api.get("/apps/:id/pull-requests", async (c) => c.json(await core.listPullScans(c.get("ctx"), idParam(c))));
  api.post("/apps/:id/scans", async (c) => {
    const ctx = c.get("ctx");
    const id = idParam(c);
    if (!deps.onScan) throw new core.AppError(409, "Scanning isn't set up on this Palouse yet");
    const { canEdit } = await core.getApp(ctx, id);
    // Only counts people who may scan, so nobody else can use up the limit.
    if (canEdit) {
      await limitScans(ctx, id);
    }
    const scan = await core.requestScan(ctx, id);
    deps.onScan();
    return c.json(scan, 202);
  });
  /** Looks at the app's live address. Closed to tokens, because it makes Palouse call an outside website. */
  api.post("/apps/:id/checks", async (c) => {
    const ctx = c.get("ctx");
    const id = idParam(c);
    if (!deps.onCheck) throw new core.AppError(409, "Checking addresses isn't set up on this Palouse yet");
    const host = await core.checkedHost(ctx, id);
    await core.limit(db, `check:${id}`, {
      max: 10,
      minutes: 60,
      message: "This address was checked 10 times in the last hour. Wait a while, then try again.",
    });
    await core.limit(db, `checks:${ctx.organizationId}`, {
      max: 200,
      minutes: 24 * 60,
      message: "Your organization has checked addresses 200 times today. Try again tomorrow.",
    });
    // Across organizations, so nobody can use Palouse to flood a website.
    await core.limit(db, `check-host:${siteOf(host)}`, {
      max: 30,
      minutes: 60,
      message: "Palouse has checked this website a lot in the last hour. Wait a while, then try again.",
    });
    const check = await core.requestCheck(ctx, id);
    deps.onCheck();
    return c.json(check, 202);
  });
  /** For findings at an address the app no longer has. Closed to tokens, because a person has to decide. */
  api.post("/apps/:id/findings/clear", async (c) => c.json(await core.clearLeftFindings(c.get("ctx"), idParam(c))));
  api.post("/apps/:id/source", async (c) => {
    const ctx = c.get("ctx");
    const id = idParam(c);
    const { onScan, uploads } = deps;
    if (!onScan || !uploads) throw new core.AppError(409, "Scanning isn't set up on this Palouse yet");
    await core.mayUpload(ctx, id);
    await limitScans(ctx, id);
    const length = Number(c.req.header("content-length"));
    const scan = await uploads.receive(
      c.req.raw.body,
      Number.isSafeInteger(length) && length > 0 ? length : null,
      (upload) => core.requestUploadScan(ctx, id, upload),
    );
    onScan();
    return c.json(scan, 202);
  });
  /** What a scanner that the customer runs has found, as SARIF. Only for a token made for this app and nothing else. */
  api.post("/apps/:id/results", async (c) => {
    const ctx = c.get("ctx");
    const id = idParam(c);
    const about = sendResultsQuery.parse(c.req.query());
    const { folder } = await core.mayReport(ctx, id);
    await core.limit(db, `results:${id}`, {
      max: 60,
      minutes: 60,
      message: "This app got results 60 times in the last hour. Wait a while, then try again.",
    });
    const sent = new Uint8Array(await c.req.arrayBuffer());
    const done = await receiving(async () => {
      const { hash, report } = await readSent(sent, { ...about, folder });
      return core.receiveResults(ctx, id, about, { hash, folder, report });
    });
    if (!done) throw new core.AppError(503, "Several files are being read right now. Try again in a minute.");
    return c.json(done.scan, done.isNew ? 201 : 200);
  });
  api.post("/apps/:id/results/clear", async (c) =>
    c.json(await core.clearResults(c.get("ctx"), idParam(c), await body(c, clearResultsInput))),
  );
  api.get("/apps/:id/packages", async (c) => c.json(await core.getAppPackages(c.get("ctx"), idParam(c))));
  api.get("/apps/:id/packages/download", async (c) => {
    const { name, listedAt, json } = await core.exportPackages(c.get("ctx"), idParam(c));
    const plain =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 60)
        .replace(/^-|-$/g, "") || "app";
    return c.body(json, 200, {
      "content-type": "application/vnd.cyclonedx+json; version=1.7",
      "content-disposition": `attachment; filename="palouse-${plain}-packages-${listedAt.slice(0, 10)}.cdx.json"`,
    });
  });
  api.get("/packages", async (c) =>
    c.json(await core.searchPackages(c.get("ctx"), packagesQuery.parse(c.req.query()))),
  );
  api.get("/apps/:id/fix-prompt", async (c) => {
    const { findingId } = fixPromptQuery.parse(c.req.query());
    return c.json(await core.getFixPrompt(c.get("ctx"), idParam(c), findingId));
  });
  api.get("/apps/:id/agent-files", async (c) => c.json(await core.getAgentFiles(c.get("ctx"), idParam(c))));
  /** One file as it is, for a script. */
  api.get("/apps/:id/agent-files/:format", async (c) => {
    const format = z.enum(AGENT_FORMATS).safeParse(c.req.param("format"));
    if (!format.success) throw new core.AppError(404, `Choose one of ${AGENT_FORMATS.join(", ")}`);
    const { files } = await core.getAgentFiles(c.get("ctx"), idParam(c));
    const file = files.find((f) => f.format === format.data);
    const name = file?.path?.split("/").at(-1) ?? "palouse.txt";
    c.header("content-disposition", `attachment; filename="${name}"`);
    return c.text(file?.text ?? "");
  });
  api.get("/scans/:id", async (c) => c.json(await core.getScan(c.get("ctx"), idParam(c))));
  api.get("/findings", async (c) => {
    const query = findingsQuery.parse(c.req.query());
    return c.json(await core.listFindings(c.get("ctx"), query));
  });
  api.get("/findings/:id", async (c) => c.json(await core.getFinding(c.get("ctx"), idParam(c))));

  /** Closed to tokens, because a person has to decide. */
  api.post("/findings/:id/decision", async (c) => {
    const saved = await core.decideRuledOut(c.get("ctx"), idParam(c), await body(c, ruledOutDecisionInput));
    deps.onJob?.();
    return c.json(saved);
  });
  /** Closed to tokens, because a person has to ask and a person has to decide. */
  api.get("/approvals", async (c) => c.json(await core.listApprovals(c.get("ctx"))));
  api.get("/approvals/:id", async (c) => c.json(await core.getApproval(c.get("ctx"), idParam(c))));
  api.post("/apps/:id/approvals", async (c) =>
    c.json(await core.askApproval(c.get("ctx"), idParam(c), await body(c, askApprovalInput)), 201),
  );
  api.post("/approvals/:id/decisions", async (c) => {
    const ctx = c.get("ctx");
    const input = await body(c, decideApprovalInput);
    // Whoever may not decide hears that first, and not that they have to sign in again.
    const confirm =
      input.decision === "approve" &&
      ctx.role !== "member" &&
      (await core.tierOfApproval(ctx, idParam(c))) === "business-critical";
    if (confirm) await checkConfirmed(c.get("signedIn"));
    const saved = await core.decideApproval(ctx, idParam(c), input, { confirmed: confirm });
    deps.onJob?.();
    return c.json(saved);
  });
  api.post("/approvals/:id/withdraw", async (c) => {
    const saved = await core.withdrawApproval(c.get("ctx"), idParam(c));
    deps.onJob?.();
    return c.json(saved);
  });
  api.get("/waivers", async (c) => c.json(await core.listWaivers(c.get("ctx"))));
  api.post("/findings/:id/waivers", async (c) =>
    c.json(await core.askWaiver(c.get("ctx"), idParam(c), await body(c, askWaiverInput)), 201),
  );
  api.post("/waivers/:id/decisions", async (c) => {
    const ctx = c.get("ctx");
    const input = await body(c, decideApprovalInput);
    const confirm =
      input.decision === "approve" &&
      ctx.role !== "member" &&
      (await core.tierOfWaiver(ctx, idParam(c))) === "business-critical";
    if (confirm) await checkConfirmed(c.get("signedIn"));
    const saved = await core.decideWaiver(ctx, idParam(c), input, { confirmed: confirm });
    deps.onJob?.();
    return c.json(saved);
  });
  api.post("/waivers/:id/end", async (c) => {
    const saved = await core.endWaiver(c.get("ctx"), idParam(c));
    deps.onJob?.();
    return c.json(saved);
  });
  api.get("/system-approvals", async (c) => c.json(await core.listSystemApprovals(c.get("ctx"))));
  api.get("/system-approvals/:id", async (c) => c.json(await core.getSystemApproval(c.get("ctx"), idParam(c))));
  api.post("/apps/:id/systems/:systemId/approval", async (c) => {
    const input = await body(c, askSystemApprovalInput);
    return c.json(await core.askSystemApproval(c.get("ctx"), idParam(c), idParam(c, "systemId"), input), 201);
  });
  api.post("/system-approvals/:id/decisions", async (c) => {
    const ctx = c.get("ctx");
    const input = await body(c, decideApprovalInput);
    const confirm =
      input.decision === "approve" &&
      ctx.role !== "member" &&
      (await core.tierOfSystemApproval(ctx, idParam(c))) === "business-critical";
    if (confirm) await checkConfirmed(c.get("signedIn"));
    const saved = await core.decideSystemApproval(ctx, idParam(c), input, { confirmed: confirm });
    deps.onJob?.();
    return c.json(saved);
  });
  api.post("/system-approvals/:id/withdraw", async (c) => {
    const input = await body(c, withdrawSystemApprovalInput);
    const saved = await core.withdrawSystemApproval(c.get("ctx"), idParam(c), input);
    deps.onJob?.();
    return c.json(saved);
  });
  api.get("/policy", async (c) => c.json(await core.getPolicy(c.get("ctx"))));
  api.get("/policy/versions", async (c) => c.json(await core.listPolicyVersions(c.get("ctx"))));
  api.get("/policy/versions/:version", async (c) => {
    return c.json(await core.getPolicyVersion(c.get("ctx"), versionParam(c)));
  });
  api.post("/policy/preview", async (c) => {
    const { yaml } = await body(c, previewRulesInput);
    return c.json(await core.previewPolicy(c.get("ctx"), yaml));
  });
  api.post("/policy/versions", confirmed, async (c) =>
    c.json(await core.publishPolicy(c.get("ctx"), await body(c, publishRulesInput)), 201),
  );

  api.get("/notifications", async (c) => c.json(await core.listNotifications(c.get("ctx"))));
  api.post("/notifications/read", async (c) => {
    await core.readNotifications(c.get("ctx"), (await body(c, readNotificationsInput)).ids);
    return c.body(null, 204);
  });

  const readPublic = deps.readPublic ?? null;
  /** An empty answer when there's none. The page shows the first letter then, and a 404 would look like a fault. */
  const image = (c: HonoContext, found: core.Image | null) => {
    if (found) return c.body(new Uint8Array(found.image), 200, { "content-type": found.contentType });
    return c.body(null, 204);
  };
  api.get("/systems", async (c) => c.json(await core.listSystems(c.get("ctx"))));
  api.post("/systems", async (c) =>
    c.json(await core.createSystem(c.get("ctx"), await body(c, createSystemInput)), 201),
  );
  api.post("/systems/bulk", async (c) => {
    const { systems } = await body(c, createSystemsInput);
    return c.json(await core.createSystems(c.get("ctx"), systems), 201);
  });
  api.get("/systems/:id", async (c) => c.json(await core.getSystem(c.get("ctx"), idParam(c))));
  api.patch("/systems/:id", async (c) =>
    c.json(await core.updateSystem(c.get("ctx"), idParam(c), await body(c, updateSystemInput))),
  );
  api.delete("/systems/:id", async (c) => {
    await core.deleteSystem(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.post("/systems/:id/owners", async (c) =>
    c.json(await core.addSystemOwner(c.get("ctx"), idParam(c), await body(c, systemOwnerInput)), 201),
  );
  api.delete("/systems/:id/owners/:ownerId", async (c) => {
    await core.removeSystemOwner(c.get("ctx"), idParam(c), idParam(c, "ownerId"));
    return c.body(null, 204);
  });
  api.get("/systems/:id/approval", async (c) => c.json(await core.systemApprovalReach(c.get("ctx"), idParam(c))));
  api.put("/systems/:id/approval", async (c) => {
    await core.setSystemNeedsApproval(c.get("ctx"), idParam(c), await body(c, systemNeedsApprovalInput));
    deps.onJob?.();
    return c.body(null, 204);
  });
  api.get("/systems/:id/updates", async (c) => {
    const { limit } = systemUpdatesQuery.parse(c.req.query());
    return c.json(await core.listSystemUpdates(c.get("ctx"), idParam(c), limit));
  });
  api.post("/systems/:id/updates", async (c) =>
    c.json(await core.postSystemUpdate(c.get("ctx"), idParam(c), await body(c, systemUpdateInput)), 201),
  );
  api.delete("/systems/:id/updates/:updateId", async (c) => {
    await core.deleteSystemUpdate(c.get("ctx"), idParam(c), idParam(c, "updateId"));
    return c.body(null, 204);
  });
  api.get("/systems/:id/logo", async (c) => image(c, await core.getSystemLogo(c.get("ctx"), idParam(c), readPublic)));
  api.put("/systems/:id/logo", async (c) => {
    await core.setSystemLogo(c.get("ctx"), idParam(c), (await body(c, systemLogoInput)).dataUrl);
    return c.body(null, 204);
  });
  api.delete("/systems/:id/logo", async (c) => {
    await core.deleteSystemLogo(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.get("/icons", async (c) => image(c, await core.getIcon(c.get("ctx"), c.req.query("url") ?? "", readPublic)));
  api.get("/starter-catalog", async (c) => c.json(await core.getStarterCatalog(c.get("ctx"))));

  api.get("/vendors", async (c) => c.json(await core.listVendors(c.get("ctx"))));
  api.post("/vendors", async (c) =>
    c.json(await core.createVendor(c.get("ctx"), await body(c, createVendorInput)), 201),
  );
  api.get("/vendors/:id", async (c) => c.json(await core.getVendor(c.get("ctx"), idParam(c))));
  api.patch("/vendors/:id", async (c) =>
    c.json(await core.updateVendor(c.get("ctx"), idParam(c), await body(c, updateVendorInput))),
  );
  api.delete("/vendors/:id", async (c) => {
    await core.deleteVendor(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  // Sending something in emails its reviewers, so there's a limit to how often.
  const mayTell = ({ user }: core.Context) =>
    core.limit(db, `submit:${user.id}`, {
      max: 100,
      minutes: 60,
      message: "You've added or changed a lot of these in the last hour. Wait a while, then try again.",
    });
  api.get("/use-cases", async (c) => c.json(await core.listUseCases(c.get("ctx"))));
  api.post("/use-cases", async (c) => {
    const input = await body(c, createUseCaseInput);
    await mayTell(c.get("ctx"));
    const made = await core.createUseCase(c.get("ctx"), input);
    deps.onJob?.();
    return c.json(made, 201);
  });
  api.get("/use-cases/:id", async (c) => c.json(await core.getUseCase(c.get("ctx"), idParam(c))));
  api.patch("/use-cases/:id", async (c) => {
    const input = await body(c, updateUseCaseInput);
    await mayTell(c.get("ctx"));
    const saved = await core.updateUseCase(c.get("ctx"), idParam(c), input);
    deps.onJob?.();
    return c.json(saved);
  });
  api.delete("/use-cases/:id", async (c) => {
    await core.deleteUseCase(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.post("/use-cases/:id/review", async (c) => {
    await core.reviewUseCase(c.get("ctx"), idParam(c), await body(c, reviewInput));
    deps.onJob?.();
    return c.body(null, 204);
  });

  api.get("/artifacts", async (c) => c.json(await core.listArtifacts(c.get("ctx"))));
  api.post("/artifacts", async (c) => {
    const input = await body(c, createArtifactInput);
    await mayTell(c.get("ctx"));
    const made = await core.createArtifact(c.get("ctx"), input);
    deps.onJob?.();
    return c.json(made, 201);
  });
  api.get("/artifacts/:id", async (c) => c.json(await core.getArtifact(c.get("ctx"), idParam(c))));
  api.patch("/artifacts/:id", async (c) => {
    const input = await body(c, updateArtifactInput);
    await mayTell(c.get("ctx"));
    const saved = await core.updateArtifact(c.get("ctx"), idParam(c), input);
    deps.onJob?.();
    return c.json(saved);
  });
  api.delete("/artifacts/:id", async (c) => {
    await core.deleteArtifact(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.post("/artifacts/:id/review", async (c) => {
    await core.reviewArtifact(c.get("ctx"), idParam(c), await body(c, reviewInput));
    deps.onJob?.();
    return c.body(null, 204);
  });
  api.get("/submissions", async (c) => c.json(await core.listSubmissions(c.get("ctx"))));

  // AI governance. No token decides on a request or changes the council.
  api.get("/ai/tools", async (c) => c.json(await core.listAiTools(c.get("ctx"))));
  api.get("/systems/:id/ai", async (c) => c.json(await core.getAiDetails(c.get("ctx"), idParam(c))));
  api.put("/systems/:id/ai", async (c) =>
    c.json(await core.saveAiProfile(c.get("ctx"), idParam(c), await body(c, aiProfileInput))),
  );
  api.delete("/systems/:id/ai", async (c) => {
    await core.removeAiProfile(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.post("/systems/:id/ai/capabilities", async (c) =>
    c.json(await core.addCapability(c.get("ctx"), idParam(c), await body(c, createCapabilityInput)), 201),
  );
  api.patch("/systems/:id/ai/capabilities/:capabilityId", async (c) => {
    const input = await body(c, updateCapabilityInput);
    return c.json(await core.updateCapability(c.get("ctx"), idParam(c), idParam(c, "capabilityId"), input));
  });
  api.delete("/systems/:id/ai/capabilities/:capabilityId", async (c) => {
    await core.removeCapability(c.get("ctx"), idParam(c), idParam(c, "capabilityId"));
    return c.body(null, 204);
  });
  api.post("/systems/:id/ai/usage", async (c) =>
    c.json(await core.recordAiUsage(c.get("ctx"), idParam(c), await body(c, aiUsageInput)), 201),
  );
  api.delete("/systems/:id/ai/usage/:usageId", async (c) => {
    await core.removeAiUsage(c.get("ctx"), idParam(c), idParam(c, "usageId"));
    return c.body(null, 204);
  });
  api.put("/systems/:id/ai/rollouts/:teamId", async (c) => {
    const { status } = await body(c, aiRolloutInput);
    return c.json(await core.setAiRollout(c.get("ctx"), idParam(c), idParam(c, "teamId"), status));
  });

  api.get("/ai/requests", async (c) => c.json(await core.listAiRequests(c.get("ctx"))));
  api.get("/ai/requests/:id", async (c) => c.json(await core.getAiRequest(c.get("ctx"), idParam(c))));
  api.post("/ai/requests", async (c) => {
    const input = await body(c, createAiRequestInput);
    await mayTell(c.get("ctx"));
    const made = await core.createAiRequest(c.get("ctx"), input);
    deps.onJob?.();
    return c.json(made, 201);
  });
  api.patch("/ai/requests/:id", async (c) => {
    const input = await body(c, updateAiRequestInput);
    await mayTell(c.get("ctx"));
    const sent = await core.updateAiRequest(c.get("ctx"), idParam(c), input);
    deps.onJob?.();
    return c.json(sent);
  });
  api.post("/ai/requests/:id/decision", async (c) => {
    const decided = await core.decideAiRequest(c.get("ctx"), idParam(c), await body(c, decideAiRequestInput));
    deps.onJob?.();
    return c.json(decided);
  });
  api.post("/ai/requests/:id/comments", async (c) => {
    const { comment } = await body(c, commentInput);
    await mayTell(c.get("ctx"));
    const said = await core.commentOnAiRequest(c.get("ctx"), idParam(c), comment);
    deps.onJob?.();
    return c.json(said, 201);
  });
  api.post("/ai/requests/:id/withdraw", async (c) => {
    const { version } = await body(c, withdrawInput);
    return c.json(await core.withdrawAiRequest(c.get("ctx"), idParam(c), version));
  });

  api.get("/ai/council", async (c) => c.json(await core.listCouncil(c.get("ctx"))));
  api.post("/ai/council/stages", confirmed, async (c) =>
    c.json(await core.createStage(c.get("ctx"), await body(c, createStageInput)), 201),
  );
  api.put("/ai/council/order", confirmed, async (c) => {
    await core.orderStages(c.get("ctx"), (await body(c, stageOrderInput)).ids);
    return c.body(null, 204);
  });
  api.patch("/ai/council/stages/:id", confirmed, async (c) =>
    c.json(await core.updateStage(c.get("ctx"), idParam(c), await body(c, updateStageInput))),
  );
  api.delete("/ai/council/stages/:id", confirmed, async (c) => {
    await core.deleteStage(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/incidents", async (c) => c.json(await core.listIncidents(c.get("ctx"))));
  api.post("/incidents", async (c) =>
    c.json(await core.createIncident(c.get("ctx"), await body(c, createIncidentInput)), 201),
  );
  api.get("/incidents/:id", async (c) => c.json(await core.getIncident(c.get("ctx"), idParam(c))));
  api.patch("/incidents/:id", async (c) =>
    c.json(await core.updateIncident(c.get("ctx"), idParam(c), await body(c, updateIncidentInput))),
  );
  api.delete("/incidents/:id", async (c) => {
    await core.deleteIncident(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.put("/incidents/:id/impacts/:systemId", async (c) => {
    const input = await body(c, incidentImpactInput);
    return c.json(await core.setIncidentImpact(c.get("ctx"), idParam(c), idParam(c, "systemId"), input));
  });
  api.delete("/incidents/:id/impacts/:systemId", async (c) => {
    await core.removeIncidentImpact(c.get("ctx"), idParam(c), idParam(c, "systemId"));
    return c.body(null, 204);
  });

  const dataset = (c: HonoContext) => {
    const found = DATASETS.find((d) => d === c.req.param("dataset"));
    if (!found) throw fail(404, "Not found");
    return found;
  };
  api.get("/export/:dataset", async (c) => {
    const name = dataset(c);
    const template = exportQuery.parse(c.req.query()).template === "true";
    const csv = template ? core.templateCsv(c.get("ctx"), name) : await core.exportCsv(c.get("ctx"), name);
    const file = `palouse-${name}-${template ? "template" : new Date().toISOString().slice(0, 10)}.csv`;
    // The mark at the start is how Excel knows to read accents right.
    return c.body(`\ufeff${csv}`, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file}"`,
    });
  });
  api.post("/import/:dataset", async (c) => {
    const ctx = c.get("ctx");
    const name = dataset(c);
    // Before reading the file, so nobody else can keep the server busy with one.
    if (ctx.role !== "admin") throw new core.AppError(403, "Only admins can import");
    await core.limit(db, `import:${ctx.organizationId}`, {
      max: 60,
      minutes: 60,
      message: "Your organization has checked a lot of files in the last hour. Wait a while, then try again.",
    });
    const input = await body(c, importInput);
    const result = await importing(() => core.importCsv(ctx, name, input));
    if (!result) throw new core.AppError(429, "Palouse is busy with other files. Try again in a minute.");
    return c.json(result);
  });

  api.get("/integrations", async (c) => c.json(await core.getIntegrations(c.get("ctx"), entra)));
  // Doesn't ask for a code. Microsoft asks who they are, and an admin there decides what Palouse can read.
  api.post("/integrations/entra/connect", async (c) => {
    const { organizationId, user, role, modules } = c.get("ctx");
    if (!moduleOn(modules, "systems") || !entra.configured) throw fail(404, "Not found");
    if (role !== "admin") throw new core.AppError(403, "Only admins can do this");
    const state = sealConsent({ organizationId, userId: user.id }, config.authSecret);
    return c.json({ url: entra.consentUrl(entraCallback, state) });
  });
  api.get("/integrations/entra/apps", async (c) => {
    const ctx = c.get("ctx");
    // Only an admin's count, so nobody else can use up the limit.
    if (ctx.role === "admin") {
      await core.limit(db, `entra:${ctx.organizationId}`, {
        max: 30,
        minutes: 60,
        message: "Your organization has checked for apps many times in the last hour. Wait a while, then try again.",
      });
    }
    return c.json(await core.findEntraApps(ctx, entra));
  });
  api.delete("/integrations/entra", confirmed, async (c) => {
    await core.disconnectEntra(c.get("ctx"));
    return c.body(null, 204);
  });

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

  api.get("/design-systems", async (c) => c.json(await core.listDesignSystems(c.get("ctx"))));
  api.post("/design-systems", async (c) =>
    c.json(await core.createDesignSystem(c.get("ctx"), await body(c, createDesignSystemInput)), 201),
  );
  api.get("/design-systems/:id", async (c) => c.json(await core.getDesignSystem(c.get("ctx"), idParam(c))));
  api.patch("/design-systems/:id", async (c) =>
    c.json(await core.updateDesignSystem(c.get("ctx"), idParam(c), await body(c, updateDesignSystemInput))),
  );
  api.delete("/design-systems/:id", confirmed, async (c) => {
    await core.deleteDesignSystem(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.put("/design-systems/:id/draft", async (c) =>
    c.json(await core.saveDesignDraft(c.get("ctx"), idParam(c), await body(c, saveDesignDraftInput))),
  );
  api.delete("/design-systems/:id/draft", async (c) => c.json(await core.discardDesignDraft(c.get("ctx"), idParam(c))));
  api.get("/design-systems/:id/versions/:version", async (c) =>
    c.json(await core.getDesignSystemVersion(c.get("ctx"), idParam(c), versionParam(c))),
  );
  api.post("/design-systems/:id/versions", confirmed, async (c) =>
    c.json(await core.publishDesignSystem(c.get("ctx"), idParam(c), await body(c, publishDesignSystemInput)), 201),
  );
  api.post("/design-systems/:id/files", async (c) =>
    c.json(await core.addDesignFile(c.get("ctx"), idParam(c), (await body(c, designFileInput)).dataUrl), 201),
  );
  api.get("/design-systems/:id/files/:fileId", async (c) =>
    image(c, await core.getDesignFile(c.get("ctx"), idParam(c), idParam(c, "fileId"))),
  );
  api.put("/teams/:id/design-system", async (c) => {
    await core.setTeamDesignSystem(c.get("ctx"), idParam(c), await body(c, teamDesignSystemInput));
    return c.body(null, 204);
  });

  api.get("/standards", async (c) => c.json(await core.listStandards(c.get("ctx"))));
  api.post("/standards", async (c) =>
    c.json(await core.createStandard(c.get("ctx"), await body(c, createStandardInput)), 201),
  );
  // Before the ids, or these would be taken for one.
  api.get("/standards/results", async (c) => c.json(await core.listStandardResults(c.get("ctx"))));
  api.post("/standards/preview", async (c) =>
    c.json(await core.previewChecks(c.get("ctx"), await body(c, previewChecksInput))),
  );
  api.get("/standards/:id", async (c) => c.json(await core.getStandard(c.get("ctx"), idParam(c))));
  api.get("/standards/:id/versions/:version", async (c) =>
    c.json(await core.getStandardVersion(c.get("ctx"), idParam(c), versionParam(c))),
  );
  api.post("/standards/:id/versions", async (c) =>
    c.json(await core.publishStandard(c.get("ctx"), idParam(c), await body(c, publishStandardInput)), 201),
  );
  api.delete("/standards/:id", async (c) => {
    await core.deleteStandard(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.get("/build-context", async (c) => {
    // Several systems come as several parameters of that name.
    const { system, ...asked } = c.req.queries();
    const one = Object.fromEntries(Object.entries(asked).map(([key, values]) => [key, values?.[0]]));
    const input = buildContextInput.parse({ ...one, ...(system ? { systems: system } : {}) });
    return c.json(await core.getBuildContext(c.get("ctx"), input));
  });
  api.get("/standard-proposals", async (c) => c.json(await core.listProposals(c.get("ctx"))));
  api.post("/standard-proposals", async (c) =>
    c.json(await core.proposeStandard(c.get("ctx"), await body(c, proposeStandardInput)), 201),
  );
  api.get("/standard-proposals/:id", async (c) => c.json(await core.getProposal(c.get("ctx"), idParam(c))));
  api.post("/standard-proposals/:id/decline", async (c) =>
    c.json(await core.declineProposal(c.get("ctx"), idParam(c), await body(c, declineProposalInput))),
  );
  api.post("/standard-proposals/:id/withdraw", async (c) =>
    c.json(await core.withdrawProposal(c.get("ctx"), idParam(c))),
  );

  api.get("/people", async (c) => c.json(await core.listPeople(c.get("ctx"))));
  api.post("/people", async (c) =>
    c.json(await core.createPerson(c.get("ctx"), await body(c, createPersonInput)), 201),
  );
  api.get("/people/:id", async (c) => c.json(await core.getPerson(c.get("ctx"), idParam(c))));
  api.patch("/people/:id", async (c) =>
    c.json(await core.updatePerson(c.get("ctx"), idParam(c), await body(c, updatePersonInput))),
  );
  api.delete("/people/:id", async (c) => {
    await core.deletePerson(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });
  api.get("/teams", async (c) => c.json(await core.listTeams(c.get("ctx"))));
  api.post("/teams", async (c) => c.json(await core.createTeam(c.get("ctx"), await body(c, createTeamInput)), 201));
  api.get("/teams/:id", async (c) => c.json(await core.getTeam(c.get("ctx"), idParam(c))));
  api.patch("/teams/:id", async (c) =>
    c.json(await core.updateTeam(c.get("ctx"), idParam(c), await body(c, updateTeamInput))),
  );
  api.delete("/teams/:id", async (c) => {
    await core.deleteTeam(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/members", async (c) => c.json(await core.listMembers(c.get("ctx"))));
  api.patch("/members/:id", confirmed, async (c) => {
    const { role } = await body(c, updateMemberInput);
    await core.changeRole(c.get("ctx"), idParam(c), role);
    return c.body(null, 204);
  });
  api.get("/members/:id/apps", async (c) => c.json(await core.memberApps(c.get("ctx"), idParam(c))));
  api.delete("/members/:id", confirmed, async (c) => {
    // Without a body, their apps are left for later.
    const given = c.req.header("content-type") ? await body(c, removeMemberInput) : undefined;
    await core.removeMember(c.get("ctx"), idParam(c), given);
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

  api.get("/connected-agents", async (c) => c.json(await core.listAgents(c.get("ctx"))));
  api.delete("/connected-agents/:id", async (c) => {
    await core.disconnectAgent(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/tokens", async (c) => c.json(await core.listTokens(c.get("ctx"))));
  api.post("/tokens", async (c) => {
    // For everyone, whatever their role: a token keeps working long after they've signed out.
    await checkConfirmed(c.get("signedIn"));
    return c.json(await core.createToken(c.get("ctx"), await body(c, createTokenInput)), 201);
  });
  api.delete("/tokens/:id", async (c) => {
    await core.deleteToken(c.get("ctx"), idParam(c));
    return c.body(null, 204);
  });

  api.get("/audit", async (c) => {
    const { before, about } = auditQuery.parse(c.req.query());
    return c.json(await core.listAudit(c.get("ctx"), { before, about }));
  });
  api.get("/audit/verify", async (c) => c.json(await core.verifyAudit(c.get("ctx"))));

  api.all("*", () => {
    throw fail(404, "Not found");
  });
  app.route("/api/v1", api);

  app.use("/mcp", bodyLimit({ maxSize: 256 * 1024 }));
  app.all("/mcp", async (c) => {
    const answer = await answerAgent(c.req.raw, {
      db,
      auth,
      config,
      openToken: (token) => openToken(c, token),
      check: async ({ ctx, org, twoStep }, who) => {
        if (!allowed(who)) throw new core.AppError(429, BUSY);
        await checkTwoStep(org, { user: ctx.user, twoStep });
      },
      mayTell,
      onJob: deps.onJob,
    });
    answer.headers.set("cache-control", "no-store");
    return answer;
  });

  if (deps.webRoot) serveWeb(app, deps.webRoot);
  answerErrors(app, {
    db,
    clientIp,
    worthSaving,
    known: (error, c) => {
      if (error instanceof EntraError) {
        return c.json({ error: error.message }, error.reason === "unavailable" ? 503 : 409);
      }
      if (!(error instanceof GitHubError)) return undefined;
      return error.reason === "not_found"
        ? c.json({ error: error.message, field: "repo" }, 400)
        : c.json({ error: error.message }, error.reason === "removed" ? 409 : 503);
    },
  });
  return app;
}
