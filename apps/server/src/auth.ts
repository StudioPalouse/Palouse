import { createOTP } from "@better-auth/utils/otp";
import { withinLimit } from "@palouse/core";
import { type Db, schema } from "@palouse/db";
import type { SafeGet } from "@palouse/safe-fetch";
import { PASSWORD_MIN } from "@palouse/schemas";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { generateRandomString, symmetricEncrypt } from "better-auth/crypto";
import { twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { agentPlugins, agentsCanSignIn } from "./agent-auth.ts";
import type { config as Config } from "./config.ts";
import { describeError, logError } from "./log.ts";
import { actionEmail, type MailConfig, sendMail } from "./mail.ts";

/** Set by the server on every request, replacing anything the visitor sent. */
export const CLIENT_IP_HEADER = "x-palouse-client-ip";

/**
 * Sign-in only. Organizations, roles and invitations live in packages/core, so
 * that every change to them is checked and written to the audit log there.
 */
export function createAuth(
  db: Db,
  config: Pick<typeof Config, "baseUrl" | "authSecret" | "origins" | "rateLimit" | keyof MailConfig>,
  /** The admin portal has its own name, its own cookies and shorter sessions. */
  {
    name = "Palouse",
    cookiePrefix = "better-auth",
    hours = 7 * 24,
    readPublic,
  }: {
    name?: string;
    cookiePrefix?: string;
    hours?: number;
    /** Reads the page an agent keeps about itself. Without this, agents can't sign in here, as in the admin portal. */
    readPublic?: SafeGet;
  } = {},
) {
  const agents = readPublic && agentsCanSignIn(config.baseUrl) ? agentPlugins(db, config.baseUrl, readPublic) : [];
  return betterAuth({
    baseURL: config.baseUrl,
    basePath: "/api/auth",
    secret: config.authSecret,
    trustedOrigins: config.origins,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: {
      enabled: true,
      // Accounts are only created by accepting an invitation.
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        // Quietly, for the same reason: a refusal here would show that the account exists.
        if (!(await withinLimit(db, `reset:${user.id}`, { max: 3, minutes: 60 }))) return;
        const mail = actionEmail({
          to: user.email,
          subject: `Reset your ${name} password`,
          intro: `Someone asked to reset the password for your ${name} account. The link works for one hour.`,
          action: "Choose a new password",
          url: `${config.baseUrl}/reset-password#${token}`,
        });
        // Don't wait or report failure: either would show whether the account exists.
        void sendMail(mail, config).catch((error) => logError("mail", error));
      },
    },
    // Signed in for a week at most by default, even if used every day.
    session: { expiresIn: hours * 3_600, disableSessionRefresh: true },
    // So that reading the database isn't enough to use a reset link.
    verification: { storeIdentifier: "hashed" },
    // Per address. An office often shares one, so leave room for several people at once.
    rateLimit: {
      enabled: config.rateLimit,
      window: 60,
      max: 200,
      customRules: {
        "/sign-in/email": { window: 60, max: 20 },
        "/request-password-reset": { window: 60, max: 5 },
        "/two-factor/*": { window: 60, max: 20 },
      },
    },
    // Codes from an authenticator app, and one-time backup codes. After 10 wrong ones the account waits 15 minutes.
    plugins: [twoFactor({ issuer: name }), ...agents],
    // Would give out tokens signed with the same key as an agent's.
    disabledPaths: ["/token"],
    advanced: { cookiePrefix, ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    telemetry: { enabled: false },
    logger: {
      level: "error",
      // Messages can hold a whole query and its values. The error itself is logged below.
      log: (_level, message) =>
        console.error(`[auth] ${message.split("\n")[0]?.replace(/^Failed query.*/, "Database error")}`),
    },
    onAPIError: {
      errorURL: `${config.baseUrl}/oauth/problem`,
      onError: (error) => {
        const status = (error as { statusCode?: number } | null)?.statusCode;
        if (!status || status >= 500) console.error(`[auth] ${describeError(error)}`);
      },
    },
  });
}
export type Auth = ReturnType<typeof createAuth>;

/** Creates an account with a password, for someone holding a valid invitation. */
export async function createAccount(auth: Auth, input: { email: string; name: string; password: string }) {
  const ctx = await auth.$context;
  const password = await ctx.password.hash(input.password);
  const user = await ctx.internalAdapter.createUser(
    { email: input.email, name: input.name, emailVerified: false },
    { method: "email-password" },
  );
  await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password });
  return { id: user.id, name: user.name, email: user.email };
}

/**
 * Starts setting up two-step sign-in for someone who's signed in. Better Auth asks for the password here,
 * which people have just typed when they sign up. Nothing changes until they enter a code from their phone.
 * Gives back null when it's already on, so an open session can't swap someone's phone for another.
 */
export async function startTwoStep(auth: Auth, db: Db, user: { id: string; email: string }, issuer = "Palouse") {
  const { secretConfig: key } = await auth.$context;
  const secret = generateRandomString(32);
  const backupCodes = Array.from({ length: 10 }, () => {
    const code = generateRandomString(10, "a-z", "0-9", "A-Z");
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
  // Stored the way Better Auth reads it.
  const saved = {
    secret: await symmetricEncrypt({ key, data: secret }),
    backupCodes: await symmetricEncrypt({ key, data: JSON.stringify(backupCodes) }),
  };
  const [row] = await db
    .insert(schema.twoFactor)
    .values({ id: generateRandomString(32), userId: user.id, verified: false, ...saved })
    .onConflictDoUpdate({
      target: schema.twoFactor.userId,
      set: saved,
      setWhere: eq(schema.twoFactor.verified, false),
    })
    .returning({ id: schema.twoFactor.id });
  return row ? { uri: createOTP(secret, { digits: 6, period: 30 }).url(issuer, user.email), backupCodes } : null;
}
