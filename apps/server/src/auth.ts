import { type Db, schema } from "@palouse/db";
import { PASSWORD_MIN } from "@palouse/schemas";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { config as Config } from "./config.ts";
import { actionEmail, sendMail } from "./mail.ts";

/** Set by the server on every request, replacing anything the visitor sent. */
export const CLIENT_IP_HEADER = "x-palouse-client-ip";

/**
 * Sign-in only. Organizations, roles and invitations live in packages/core, so
 * that every change to them is checked and written to the audit log there.
 */
export function createAuth(db: Db, config: typeof Config) {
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
        const mail = actionEmail({
          to: user.email,
          subject: "Reset your Palouse password",
          intro: "Someone asked to reset the password for your Palouse account. The link works for one hour.",
          action: "Choose a new password",
          url: `${config.baseUrl}/reset-password#${token}`,
        });
        // Don't wait or report failure: either would show whether the account exists.
        void sendMail(mail, config).catch((error) => console.error("[mail]", error));
      },
    },
    // Per address. An office often shares one, so leave room for several people at once.
    rateLimit: {
      enabled: config.rateLimit,
      window: 60,
      max: 200,
      customRules: {
        "/sign-in/email": { window: 60, max: 20 },
        "/request-password-reset": { window: 60, max: 5 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    telemetry: { enabled: false },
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
