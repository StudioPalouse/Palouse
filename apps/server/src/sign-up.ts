import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { completeSignUpInput, signUpInput, signUpTokenInput } from "@palouse/schemas";
import { Hono, type Context as HonoContext } from "hono";
import { HTTPException } from "hono/http-exception";
import type { output, ZodType } from "zod";
import { type Auth, createAccount } from "./auth.ts";
import type { config as Config } from "./config.ts";
import { logError } from "./log.ts";
import { joinRequestEmail, sendMail, signUpEmail, signUpUrl } from "./mail.ts";
import { open, seal } from "./sealed.ts";

const HOURS = 24;
const EXPIRED = "This link has expired. Enter your email again to get a new one.";
const fail = (status: 401 | 403 | 404 | 503, message: string) => new HTTPException(status, { message });

/**
 * Creating an organization without an invitation, for a Palouse that's open to sign-ups. The emailed link is
 * the proof that someone works where they say, so nothing about their company is shown before it's opened.
 */
export function signUpRoutes(deps: {
  db: Db;
  auth: Auth;
  config: typeof Config;
  clientIp: (c: HonoContext) => string | undefined;
  signedInAs: (c: HonoContext) => Promise<core.Context["user"] | null>;
  read: <S extends ZodType>(c: HonoContext, schema: S) => Promise<output<S>>;
}) {
  const { db, auth, config, read } = deps;
  const routes = new Hono();
  const emailIn = (token: string) => {
    const found = open<{ email: string }>("sign-up", token, config.authSecret);
    if (!found) throw new core.AppError(404, EXPIRED);
    return found.email;
  };

  routes.get("/", (c) => c.json({ open: config.signUp }));
  routes.use(async (_, next) => {
    if (!config.signUp) throw fail(404, "This Palouse is by invitation only. Ask your admin to invite you.");
    await next();
  });

  routes.post("/", async (c) => {
    const { email } = await read(c, signUpInput);
    if (!core.isWorkEmail(email)) throw new core.AppError(400, core.WORK_EMAIL);
    const message = "That's a lot of tries. Wait an hour, then try again.";
    await core.limit(db, `sign-up:${email}`, { max: 3, minutes: 60, message });
    await core.limit(db, `sign-up-from:${deps.clientIp(c)}`, { max: 20, minutes: 60, message });
    const token = seal("sign-up", { email }, config.authSecret, Date.now() + HOURS * 3_600_000);
    // The answer is the same whether or not there's an account, so it doesn't show who has one.
    await sendMail(signUpEmail({ to: email, url: signUpUrl(config.baseUrl, token), hours: HOURS }), config).catch(
      (error) => {
        logError("mail", error);
        throw fail(503, "The email didn't go out. Try again in a few minutes.");
      },
    );
    return c.body(null, 204);
  });

  routes.post("/preview", async (c) =>
    c.json(await core.previewSignUp(db, emailIn((await read(c, signUpTokenInput)).token))),
  );

  routes.post("/complete", async (c) => {
    const input = await read(c, completeSignUpInput);
    const email = emailIn(input.token);
    const { hasAccount, organizationName } = await core.previewSignUp(db, email);
    // Checked before making an account, so nobody ends up with one that opens nothing.
    if (organizationName) {
      throw new core.AppError(409, `${organizationName} is already on Palouse. Ask to join it instead.`);
    }
    let user = await deps.signedInAs(c);
    if (user && user.email.toLowerCase() !== email) throw fail(403, `Sign out first, then sign up as ${email}`);
    if (!user) {
      if (hasAccount) throw fail(401, `Sign in as ${email} to go on`);
      if (!input.name || !input.password) throw new core.AppError(400, "Enter your name and a password");
      user = await createAccount(auth, { email, name: input.name, password: input.password });
    }
    return c.json(await core.createOrganization(db, user, input.organizationName), 201);
  });

  routes.post("/ask", async (c) => {
    const email = emailIn((await read(c, signUpTokenInput)).token);
    const { organizationName, slug, tell } = await core.askToJoin(db, email);
    for (const to of tell) {
      const mail = joinRequestEmail({ to, email, organization: organizationName, slug, baseUrl: config.baseUrl });
      await sendMail(mail, config).catch((error) => logError("mail", error));
    }
    return c.body(null, 204);
  });
  return routes;
}
