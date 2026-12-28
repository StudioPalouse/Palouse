import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { addStaffInput, customerChange, customersQuery, type Me, memberChange } from "@palouse/schemas";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { type Auth, createAuth, startTwoStep } from "./auth.ts";
import { CONFIRM, handleAuth } from "./auth-routes.ts";
import type { config as Config } from "./config.ts";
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
} from "./http.ts";
import { atMost, worthRecording } from "./limits.ts";
import { logError } from "./log.ts";
import { sendMail, staffAddedEmail, twoStepOffEmail } from "./mail.ts";

const NAME = "Palouse Admin";
const TWO_STEP = { error: "Set up two-step sign-in first. Everyone needs it here.", code: "two_step" };

/** Sign-in for staff. `accounts` has to look at the staff schema, or customers' accounts would open the portal. */
export const createStaffAuth = (accounts: Db, config: Parameters<typeof createAuth>[1]) =>
  createAuth(accounts, config, { name: NAME, cookiePrefix: "palouse-admin", hours: 12 });

type Env = { Variables: { user: core.Context["user"]; sessionId: string; twoStep: boolean; staff: core.StaffContext } };

/**
 * The admin portal: every organization on the hosted Palouse, for the people who run it. It's a server of its own
 * with its own database login, so the one that customers reach never has a way to see across organizations.
 */
export function createAdminServer(deps: {
  /** Customers' data, as palouse_staff. */
  db: Db;
  /** Staff accounts: the same login, looking at the staff schema. */
  accounts: Db;
  auth: Auth;
  config: typeof Config & {
    /** Where customers open Palouse, for links in emails to them. */
    customerUrl: string;
  };
  webRoot?: string;
}) {
  const { db, accounts, auth, config } = deps;
  const clientIp = clientIpFrom(config);
  const worthSaving = worthRecording();
  const withinReach = atMost(60);
  const app = baseServer<Env>(db, config);
  app.all("/api/auth/*", (c) =>
    handleAuth(c.req.raw, clientIp(c), { db: accounts, auth, config, withinReach, worthSaving }),
  );

  const api = new Hono<Env>();
  const allowed = atMost(300);
  api.use(fromOurPages(config));
  // The sign-in page asks. Nobody can sign up here.
  api.get("/sign-up", (c) => c.json({ open: false }));

  api.use(async (c, next) => {
    const found = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!found) throw fail(401, "Sign in first");
    const user = { id: found.user.id, name: found.user.name, email: found.user.email };
    if (!allowed(user.id)) {
      throw new core.AppError(429, "That's a lot of requests at once. Wait a minute, then try again.");
    }
    c.set("user", user);
    c.set("sessionId", found.session.id);
    c.set("twoStep", !!found.user.twoFactorEnabled);
    await next();
  });
  api.get("/me", (c) =>
    c.json({
      user: { ...c.get("user"), twoStep: c.get("twoStep"), twoStepSkipUntil: null },
      organizations: [],
      suspended: [],
      aiReviewAvailable: false,
      agentsCanSignIn: false,
    } satisfies Me),
  );
  api.post("/me/two-step", async (c) => {
    const user = c.get("user");
    const setup = await startTwoStep(auth, accounts, user, NAME);
    await core.recordSecurityEvent(accounts, {
      type: "two_step_started",
      ok: !!setup,
      userId: user.id,
      ip: clientIp(c),
      userAgent: c.req.header("user-agent"),
    });
    if (!setup) throw new core.AppError(409, "Two-step sign-in is already on. Change your phone on the account page.");
    return c.json(setup);
  });

  // Nobody can put it off here: this is a way in to every customer's account.
  api.use(async (c, next) => {
    if (!c.get("twoStep")) throw new SignInStep(TWO_STEP);
    c.set("staff", { db, accounts, user: c.get("user") });
    await next();
  });
  /** For every change. An open laptop shouldn't be enough to make one. */
  const confirmed = createMiddleware<Env>(async (c, next) => {
    if (!(await core.confirmedRecently(accounts, c.get("sessionId")))) throw new SignInStep(CONFIRM);
    await next();
  });

  api.get("/customers", async (c) =>
    c.json(await core.listCustomers(c.get("staff"), customersQuery.parse(c.req.query()).q)),
  );
  api.get("/customers/:id", async (c) => c.json(await core.getCustomer(c.get("staff"), idParam(c))));
  api.post("/customers/:id/changes", confirmed, async (c) => {
    await core.changeCustomer(c.get("staff"), idParam(c), await body(c, customerChange));
    return c.body(null, 204);
  });
  api.post("/customers/:id/members/:memberId/changes", confirmed, async (c) => {
    const input = await body(c, memberChange);
    const { email } = await core.changeMember(c.get("staff"), idParam(c), idParam(c, "memberId"), input);
    if (input.change === "reset_two_step") {
      const mail = twoStepOffEmail({ to: email, by: "Palouse Support", baseUrl: config.customerUrl });
      await sendMail(mail, config).catch((error) => logError("mail", error));
    }
    return c.body(null, 204);
  });

  api.get("/actions", async (c) => c.json(await core.listStaffActions(c.get("staff"))));
  api.get("/jobs", async (c) => c.json(await core.listStaffJobs(c.get("staff"))));
  api.get("/staff", async (c) => c.json(await core.listStaff(c.get("staff"))));
  api.post("/staff", confirmed, async (c) => {
    const input = await body(c, addStaffInput);
    await core.addStaff(c.get("staff"), input);
    const mail = staffAddedEmail({ to: input.email, by: c.get("user").name, baseUrl: config.baseUrl });
    // Access doesn't depend on this email. They can ask for a password link themselves.
    const { sent } = await sendMail(mail, config).catch((error) => {
      logError("mail", error);
      return { sent: false };
    });
    return c.json({ sent }, 201);
  });
  api.delete("/staff/:id", confirmed, async (c) => {
    await core.removeStaff(c.get("staff"), c.req.param("id"));
    return c.body(null, 204);
  });

  api.all("*", () => {
    throw fail(404, "Not found");
  });
  app.route("/api/v1", api);
  if (deps.webRoot) serveWeb(app, deps.webRoot);
  answerErrors(app, { db: accounts, clientIp, worthSaving });
  return app;
}
