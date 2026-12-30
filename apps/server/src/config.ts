import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL } from "@palouse/review";
import { mailConfig } from "./mail.ts";
import type { FlyConfig } from "./scan-fly.ts";

const env = process.env;
const production = env.NODE_ENV === "production";

function required(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Set ${name}. See .env.example.`);
  return value;
}

const baseUrl = new URL(env.PALOUSE_BASE_URL || "http://localhost:3100").origin;
/** Used to be the default in docker-compose.yml, so anyone could sign their own sessions with it. */
const PUBLIC_SECRET = "local-only-secret-change-me-before-sharing";
const authSecret = env.BETTER_AUTH_SECRET || (production ? "" : "dev-only-secret-dev-only-secret-dev-only");
if (authSecret === PUBLIC_SECRET && !["localhost", "127.0.0.1"].includes(new URL(baseUrl).hostname)) {
  throw new Error(
    "Change BETTER_AUTH_SECRET before other people can reach Palouse. See 'Changing a password' in docs/self-hosting.md.",
  );
}
if (authSecret.length < 32) throw new Error("Set BETTER_AUTH_SECRET to a random string of 32 characters or more");

if (production && env.MIGRATION_DATABASE_URL) {
  throw new Error("Remove MIGRATION_DATABASE_URL from the server. Only the migration step may hold the owner login.");
}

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
    // Apps made before Palouse listened to GitHub don't have one.
    webhookSecret: env.GITHUB_APP_WEBHOOK_SECRET || undefined,
  };
}

/** Palouse's own app at Microsoft, for finding the apps people sign in to. Both or neither, as with GitHub. */
function entraApp() {
  if (!env.PALOUSE_ENTRA_CLIENT_ID && !env.PALOUSE_ENTRA_CLIENT_SECRET) return undefined;
  return { clientId: required("PALOUSE_ENTRA_CLIENT_ID"), clientSecret: required("PALOUSE_ENTRA_CLIENT_SECRET") };
}

/** Self-hosted scans go through a shared folder. Hosted ones each get a Fly machine. */
function scanConfig(env: NodeJS.ProcessEnv): { folder: string } | { fly: FlyConfig } | null {
  if (env.PALOUSE_JOBS_DIR) return { folder: env.PALOUSE_JOBS_DIR };
  if (env.PALOUSE_SCAN_APP) {
    return {
      fly: { app: env.PALOUSE_SCAN_APP, token: required("PALOUSE_SCAN_TOKEN"), image: required("PALOUSE_SCAN_IMAGE") },
    };
  }
  return null;
}

const signUp = env.PALOUSE_SIGN_UP || "invite";
if (signUp !== "invite" && signUp !== "open") throw new Error('Set PALOUSE_SIGN_UP to "open" or "invite"');

export const config = {
  databaseUrl: required("DATABASE_URL"),
  baseUrl,
  /** Other addresses that may sign in, comma separated. Only for checking a deploy before its DNS is ready. */
  origins: [baseUrl, ...(env.PALOUSE_EXTRA_ORIGINS ?? "").split(",").filter(Boolean)],
  authSecret,
  /**
   * Whether anyone with a work email can create an organization, and only work emails can be invited.
   * Off unless asked for, because a company that runs its own Palouse has one organization.
   */
  signUp: signUp === "open",
  port: Number(env.PORT || 3100),
  /** The header a trusted proxy puts the visitor's address in. Leave unset when nothing sits in front of Palouse. */
  clientIpHeader: env.PALOUSE_CLIENT_IP_HEADER || undefined,
  rateLimit: production,
  /** For each person or token. Only the browser tests change it, because they all share one admin. */
  requestsPerMinute: Number(env.PALOUSE_REQUESTS_PER_MINUTE) || 300,
  github: {
    app: githubApp(),
    // Only the browser tests change these, to use a stand-in for GitHub.
    apiUrl: env.GITHUB_API_URL || undefined,
    rawUrl: env.GITHUB_RAW_URL || undefined,
    webUrl: env.GITHUB_WEB_URL || undefined,
  },
  entra: {
    app: entraApp(),
    // Only the browser tests change these, to use a stand-in for Microsoft.
    loginUrl: env.PALOUSE_ENTRA_LOGIN_URL || undefined,
    graphUrl: env.PALOUSE_ENTRA_GRAPH_URL || undefined,
  },
  scan: scanConfig(env),
  /** Where uploaded code waits for its scan. It needs room for 1 GB, and nothing else may use it. */
  uploadsDir: env.PALOUSE_UPLOADS_DIR || join(tmpdir(), "palouse-uploads"),
  /** The AI review. Without a key nobody can turn it on, and with one it's still off until an admin does. */
  review: env.ANTHROPIC_API_KEY
    ? {
        apiKey: env.ANTHROPIC_API_KEY,
        model: env.PALOUSE_REVIEW_MODEL || DEFAULT_MODEL,
        // Only the tests change this.
        baseUrl: env.PALOUSE_REVIEW_URL || undefined,
      }
    : null,
  /** Whether to fetch the icons of the websites that systems link to. */
  siteIcons: env.PALOUSE_SITE_ICONS !== "false",
  /** Stops after this long without visitors or scans. 0 keeps it running. */
  idleMinutes: Number(env.PALOUSE_STOP_WHEN_IDLE_MINUTES) || 0,
  ...mailConfig(env),
};
