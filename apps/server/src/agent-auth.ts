import { AsyncLocalStorage } from "node:async_hooks";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import type { SafeGet } from "@palouse/safe-fetch";
import { APIError } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import type { Auth } from "./auth.ts";

/**
 * How assistants and coding agents sign in, following OAuth 2.1 as MCP asks for it. Better Auth does the protocol.
 * What an agent may reach is ours: see agent-connections.ts in packages/core.
 */

export const READ = "palouse:read";
export const WRITE = "palouse:write";
/** In every token, and names the connection it belongs to. */
export const CONNECTION = "palouse_connection";
export const mcpAddress = (baseUrl: string) => `${baseUrl}/mcp`;

/** Agents refuse to sign in over plain http, except to the computer they're on. */
export function agentsCanSignIn(baseUrl: string) {
  const { protocol, hostname } = new URL(baseUrl);
  return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** The connection that the person on the page is allowing, for as long as that request runs. */
const allowing = new AsyncLocalStorage<string>();

const MINUTE = 60;
export const agentPlugins = (db: Db, baseUrl: string, read: SafeGet) => [
  jwt({ disableSettingJwtHeader: true }),
  mcp({
    resource: mcpAddress(baseUrl),
    loginPage: "/sign-in",
    consentPage: "/oauth/consent",
    // Nothing about who the person is: an agent has no use for it.
    scopes: [READ, WRITE, "offline_access"],
    // Long enough to sign in with a code from a phone on the way.
    signedQueryExpiresIn: 30 * MINUTE,
    accessTokenExpiresIn: 60 * MINUTE,
    refreshTokenExpiresIn: 30 * 24 * 60 * MINUTE,
    // For agents that can't point to a page about themselves yet. Whoever they are, a person has to allow them.
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultApplicationType: "infer",
    // Hosted assistants send everyone's requests from a few addresses.
    rateLimit: { token: { window: MINUTE, max: 300 }, authorize: { window: MINUTE, max: 60 } },
    postLogin: {
      // The organization is chosen on the page where the agent is allowed, so nobody is ever sent to this one.
      page: "/oauth/consent",
      shouldRedirect: () => false,
      // Only a person who has just pressed Allow has a connection here. Without one, the page always asks.
      consentReferenceId: () => allowing.getStore() ?? "not-allowed-yet",
    },
    // Runs for every token, also when an agent asks for a fresh one.
    customAccessTokenClaims: async ({ user, referenceId }) => {
      if (!user || !(await core.agentIsConnected(db, referenceId, user.id))) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_grant",
          error_description: "This agent isn't connected to Palouse anymore",
        });
      }
      return { [CONNECTION]: referenceId };
    },
  }),
  cimd({
    metadataProfile: "mcp-2026-07-28",
    // The address comes from whoever is asking, so it's read like any other address from outside.
    fetchClientMetadataResource: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const accept = new Headers(init?.headers).get("accept") ?? "application/json";
      const page = await read(url, { redirects: 0, maxBytes: 64 * 1024, accept });
      // A Response with one of these can't have a body.
      const body = [204, 205, 304].includes(page.status) ? null : new Uint8Array(page.body);
      return new Response(body, { status: page.status, headers: { "content-type": page.contentType } });
    },
  }),
];

/** The only addresses of Better Auth's that agents need. The page where someone allows one goes through our own API. */
const ROUTES = new Set([
  "GET /oauth2/authorize",
  "POST /oauth2/token",
  "POST /oauth2/register",
  "POST /oauth2/revoke",
  "GET /jwks",
]);
const pathOf = (request: Request) => new URL(request.url).pathname.replace("/api/auth", "");
export const isAgentRoute = (request: Request) => ROUTES.has(`${request.method} ${pathOf(request)}`);

/**
 * What an agent may say about itself when it registers. Left out are the addresses that Better Auth would then send
 * requests to by itself, past the one guarded client.
 */
const REGISTRATION = [
  ...["client_name", "client_uri", "redirect_uris", "scope", "grant_types", "response_types", "application_type"],
  ...["token_endpoint_auth_method", "software_id", "software_version", "dpop_bound_access_tokens"],
];

const oauthError = (status: number, error: string, error_description: string) =>
  Response.json({ error, error_description }, { status, headers: { "cache-control": "no-store" } });

/** `ip` goes in the header that Better Auth's own limits read. */
type Visitor = { ip: string | undefined; ipHeader: string };
function headersFor(from: Headers, keep: string[], { ip, ipHeader }: Visitor) {
  const headers = new Headers();
  for (const name of keep) {
    const value = from.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (ip) headers.set(ipHeader, ip);
  return headers;
}

export async function handleAgentAuth(request: Request, auth: Auth, baseUrl: string, visitor: Visitor) {
  const path = pathOf(request);
  const url = `${baseUrl}/api/auth${path}${new URL(request.url).search}`;
  // The browser comes here with the person's session. An agent's own requests never carry one.
  const person = path === "/oauth2/authorize";
  const keep = person
    ? ["cookie", "accept", "user-agent", "sec-fetch-mode"]
    : ["authorization", "content-type", "accept", "user-agent", "dpop"];
  const headers = headersFor(request.headers, keep, visitor);
  if (request.method === "GET") return auth.handler(new Request(url, { headers }));
  let body = await request.text();
  if (path === "/oauth2/register") {
    let said: unknown;
    try {
      said = JSON.parse(body);
    } catch {
      said = null;
    }
    if (!said || typeof said !== "object") return oauthError(400, "invalid_client_metadata", "Send JSON");
    body = JSON.stringify(Object.fromEntries(Object.entries(said).filter(([key]) => REGISTRATION.includes(key))));
  }
  return auth.handler(new Request(url, { method: "POST", headers, body }));
}

/** Where agents find out how to sign in. Only lists what we've opened. */
export async function agentMetadata(request: Request, auth: Auth, baseUrl: string) {
  const { pathname } = new URL(request.url);
  const response = await auth.handler(new Request(`${baseUrl}${pathname}`));
  if (!response.ok) return null;
  const { introspection_endpoint, userinfo_endpoint, end_session_endpoint, ...rest } = await response.json();
  // Public, the same for everyone, and read by agents that run in a browser.
  return Response.json(rest, { headers: { "access-control-allow-origin": "*", "cache-control": "max-age=300" } });
}

/** What the agent asked for, from the address of the page. Better Auth checks its signature before it counts. */
export function readAsked(query: string) {
  const asked = new URLSearchParams(query);
  return {
    clientId: asked.get("client_id") ?? "",
    redirectUri: asked.get("redirect_uri") ?? "",
    scopes: (asked.get("scope") ?? "").split(" ").filter(Boolean),
  };
}

/** Passes on the person's answer. Returns where their browser goes next, and whether the agent got its code. */
export async function passOnAnswer(
  auth: Auth,
  baseUrl: string,
  cookies: Headers,
  visitor: Visitor,
  answer: { query: string } & ({ allow: false } | { allow: true; scopes: string[]; ref: string }),
): Promise<{ url: string; allowed: boolean }> {
  const headers = headersFor(cookies, ["cookie", "user-agent"], visitor);
  headers.set("origin", baseUrl);
  headers.set("content-type", "application/json");
  const send = () =>
    auth.handler(
      new Request(`${baseUrl}/api/auth/oauth2/consent`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          accept: answer.allow,
          oauth_query: answer.query,
          ...(answer.allow ? { scope: answer.scopes.join(" ") } : {}),
        }),
      }),
    );
  const response = await (answer.allow ? allowing.run(answer.ref, send) : send());
  const said = (await response.json().catch(() => null)) as { url?: unknown } | null;
  if (!response.ok || typeof said?.url !== "string") {
    throw new core.AppError(400, "That took too long, or the link is broken. Go back to the agent and start again.");
  }
  const to = URL.parse(said.url);
  const allowed = answer.allow && !!to?.searchParams.has("code") && !to.searchParams.has("error");
  return { url: said.url, allowed };
}
