const env = process.env;
const production = env.NODE_ENV === "production";

function required(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Set ${name}. See .env.example.`);
  return value;
}

const baseUrl = new URL(env.PALOUSE_BASE_URL || "http://localhost:3100").origin;
const authSecret = env.BETTER_AUTH_SECRET || (production ? "" : "dev-only-secret-dev-only-secret-dev-only");
if (authSecret.length < 32) throw new Error("Set BETTER_AUTH_SECRET to a random string of 32 characters or more");

/** All or nothing, so a half-finished setup fails at startup instead of when someone clicks Connect. */
function githubApp() {
  if (!env.GITHUB_APP_SLUG) return undefined;
  const key = required("GITHUB_APP_PRIVATE_KEY");
  return {
    slug: env.GITHUB_APP_SLUG,
    clientId: required("GITHUB_APP_CLIENT_ID"),
    clientSecret: required("GITHUB_APP_CLIENT_SECRET"),
    // Base64 keeps a many-line key on one line in .env files and secret stores.
    privateKey: key.includes("-----BEGIN") ? key : Buffer.from(key, "base64").toString("utf8"),
  };
}

export const config = {
  databaseUrl: required("DATABASE_URL"),
  baseUrl,
  /** Other addresses that may sign in, comma separated. Only for checking a deploy before its DNS is ready. */
  origins: [baseUrl, ...(env.PALOUSE_EXTRA_ORIGINS ?? "").split(",").filter(Boolean)],
  authSecret,
  port: Number(env.PORT || 3100),
  /** The header a trusted proxy puts the visitor's address in. Leave unset when nothing sits in front of Palouse. */
  clientIpHeader: env.PALOUSE_CLIENT_IP_HEADER || undefined,
  rateLimit: production,
  resendApiKey: env.RESEND_API_KEY || undefined,
  github: {
    app: githubApp(),
    // Only the browser tests change these, to use a stand-in for GitHub.
    apiUrl: env.GITHUB_API_URL || undefined,
    rawUrl: env.GITHUB_RAW_URL || undefined,
    webUrl: env.GITHUB_WEB_URL || undefined,
  },
  mailFrom: env.MAIL_FROM || "Palouse <palouse@example.com>",
};
