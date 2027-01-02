import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { newInvitationToken } from "@palouse/core";
import { createDb, schema } from "@palouse/db";
import { createEntra, createGitHub } from "@palouse/ingest";
import type { SafeGet } from "@palouse/safe-fetch";
import { needsTwoStep, type Role } from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { createServer } from "../src/app.ts";
import { createAuth } from "../src/auth.ts";
import { config } from "../src/config.ts";
import { createUploads } from "../src/uploads.ts";
import { startFakeGitHub } from "./fake-github.ts";
import { startFakeMicrosoft } from "./fake-microsoft.ts";

export const db = createDb(config.databaseUrl);
/** What one person or token may ask for in a minute. */
export const REQUESTS = 400;
/** Connects as the database owner. Only for setting up tests and simulating tampering. */
export const ownerDb = createDb(process.env.TEST_OWNER_URL ?? "", 2);
/** What a website answers when Palouse looks for its icon, or reads an agent's page about itself. Nothing does unless a test says so. */
export const sites: { get: SafeGet } = { get: () => Promise.reject(new Error("No website in this test")) };
export const auth = createAuth(db, config, { readPublic: (...args) => sites.get(...args) });
export const github = await startFakeGitHub();
export const githubClient = createGitHub(github.config);
export const microsoft = await startFakeMicrosoft();
export const entraClient = createEntra(microsoft.config);
/** Nothing runs scans unless a test says what should. All test files share one queue. */
export const scans: { onScan: () => void } = { onScan: () => {} };
/** The same for checks of live addresses. */
export const checks: { onCheck: () => void } = { onCheck: () => {} };
/** What the stand-in for GitHub signs its messages with. */
export const HOOK_SECRET = "only-for-tests";
export const uploadsDir = await mkdtemp(path.join(tmpdir(), "palouse-uploads-"));
export const uploads = createUploads(uploadsDir);
export const server = createServer({
  db,
  auth,
  config: {
    ...config,
    // The cross-tenant tests ask for every route there is, within a few seconds and as the same person.
    requestsPerMinute: REQUESTS,
    github: { ...github.config, app: { ...github.config.app, webhookSecret: HOOK_SECRET } },
    signUp: true,
    review: { apiKey: "not-real", model: "test-model", baseUrl: undefined },
  },
  github: githubClient,
  entra: entraClient,
  onScan: () => scans.onScan(),
  onCheck: () => checks.onCheck(),
  uploads,
  readPublic: (...args) => sites.get(...args),
});

export const PASSWORD = "correct horse battery";
export const uniqueEmail = () => `p${randomBytes(5).toString("hex")}@example.com`;

export type Client = ReturnType<typeof client>;
export function client(cookie = "", organizationId?: string) {
  return async (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) => {
    const res = await server.request(path.startsWith("/api") ? path : `/api/v1${path}`, {
      method,
      headers: {
        cookie,
        origin: config.baseUrl,
        ...(organizationId ? { "palouse-organization": organizationId } : {}),
        ...(json === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    const text = await res.text();
    const isText = /^(image\/|text\/plain)/.test(res.headers.get("content-type") ?? "");
    // biome-ignore lint/suspicious/noExplicitAny: response shapes are what the tests check
    return { status: res.status, headers: res.headers, body: (isText ? text : text ? JSON.parse(text) : null) as any };
  };
}

/** For answers that aren't JSON, such as a CSV file. */
export const readText = async (who: { cookie: string }, organizationId: string, path: string) => {
  const headers = { cookie: who.cookie, "palouse-organization": organizationId };
  const res = await server.request(`/api/v1${path}`, { headers });
  return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
};

export async function invite(organizationId: string, email: string, role: Role) {
  const { token, tokenHash, expiresAt } = newInvitationToken();
  await ownerDb.insert(schema.invitation).values({ organizationId, email, role, tokenHash, expiresAt });
  return token;
}

export async function signIn(email: string, password = PASSWORD) {
  const res = await client()("POST", "/api/auth/sign-in/email", { email, password });
  return {
    status: res.status,
    cookie: res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  };
}

export async function join(organizationId: string, role: Role, name = "Test Person") {
  const email = uniqueEmail();
  const token = await invite(organizationId, email, role);
  const accepted = await client()("POST", "/invitations/accept", { token, name, password: PASSWORD });
  if (accepted.status !== 200) throw new Error(`Could not join: ${JSON.stringify(accepted.body)}`);
  const { cookie } = await signIn(email);
  // A shortcut to keep the tests quick. two-step.test.ts sets it up the real way.
  if (needsTwoStep({ role, requireTwoStep: false, onCouncil: false }))
    await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, email));
  return { email, cookie, call: client(cookie, organizationId) };
}

/** An agent that someone in the organization connected. mcp-oauth.test.ts does it the real way. */
export async function agentFor(organizationId: string, name: string) {
  const [who] = await ownerDb.select().from(schema.member).where(eq(schema.member.organizationId, organizationId));
  const clientId = randomUUID();
  await ownerDb.insert(schema.oauthClient).values({ id: clientId, clientId, name, redirectUris: [] });
  const agent = { organizationId, userId: who?.userId ?? "", clientId, name, access: "read" } as const;
  const [made] = await ownerDb.insert(schema.agentConnection).values(agent).returning();
  return made?.id ?? "";
}

export async function newOrganization(name = "Test Org") {
  const id = randomUUID();
  await ownerDb.insert(schema.organization).values({ id, name, slug: `org-${id}`, onboardedAt: new Date() });
  return { id, name };
}
