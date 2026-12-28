import { createHash, randomBytes } from "node:crypto";
import { expect } from "vitest";
import { config } from "../src/config.ts";
import { type Client, server } from "./helpers.ts";

/** Plays an agent that connects to Palouse, from finding out how to sign in to calling a tool. */

export const RESOURCE = `${config.baseUrl}/mcp`;
export const REDIRECT = "http://127.0.0.1:33418/callback";
export const ASK_ALL = "palouse:read palouse:write offline_access";
export type Who = { cookie: string; call: Client };

// biome-ignore lint/suspicious/noExplicitAny: response shapes are what the tests check
type Json = any;
/** Older agents get their one answer as an event. */
export const json = async (res: Response): Promise<Json> => {
  const text = await res.text();
  return JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? (text || "null"));
};

export async function register(more: object = {}) {
  const res = await server.request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test Assistant",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      ...more,
    }),
  });
  return { status: res.status, body: await json(res) };
}

export const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

/** Opens the address an agent sends the browser to. Returns where the browser goes next. */
export async function authorize(
  clientId: string,
  cookie: string,
  challenge: string,
  more: Record<string, string> = {},
) {
  const asked = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: ASK_ALL,
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
    ...more,
  });
  const res = await server.request(`/api/auth/oauth2/authorize?${asked}`, { headers: { cookie } });
  expect([302, 303]).toContain(res.status);
  return new URL(res.headers.get("location") ?? "", config.baseUrl);
}

export async function token(form: Record<string, string>) {
  const res = await server.request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ resource: RESOURCE, ...form }),
  });
  return { status: res.status, body: await json(res) };
}
export const refresh = (c: { clientId: string; tokens: { refresh_token: string } }) =>
  token({ grant_type: "refresh_token", refresh_token: c.tokens.refresh_token, client_id: c.clientId });

/** The whole way: registers, has the person allow it, and trades the code for tokens. */
export async function connect(
  who: Who,
  organizationId: string,
  { access = "read", clientId }: { access?: "read" | "write"; clientId?: string } = {},
) {
  const id: string = clientId ?? (await register()).body.client_id;
  const { verifier, challenge } = pkce();
  const page = await authorize(id, who.cookie, challenge);
  expect(page.pathname).toBe("/oauth/consent");
  const query = page.search.slice(1);
  const answer = await who.call("POST", "/connected-agents/answer", { allow: true, query, organizationId, access });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  const back = new URL(answer.body.url);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("xyz");
  const code = back.searchParams.get("code") ?? "";
  const got = await token({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    client_id: id,
    code_verifier: verifier,
  });
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return { clientId: id, tokens: got.body as { access_token: string; refresh_token: string; scope: string } };
}

export const claims = (jwt: string): Json => JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString());

export async function rpc(bearer: string | null, method = "tools/list", params: object = {}, headers: object = {}) {
  const res = await server.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, headers: res.headers, body: await json(res) };
}
/** Calls one tool. `data` is the result, or the whole answer when it's a problem. */
export async function tool(bearer: string, name: string, args: object = {}) {
  const { status, body } = await rpc(bearer, "tools/call", { name, arguments: args });
  const { content, isError = false } = body.result ?? { isError: true };
  const said = content ? content[0].text : JSON.stringify(body.error);
  let data: Json = said;
  try {
    data = JSON.parse(said);
  } catch {}
  return { status, isError, data: isError ? data : data.result, about: data?.about };
}
export const toolNames = async (bearer: string): Promise<string[]> =>
  (await rpc(bearer)).body.result.tools.map((t: { name: string }) => t.name).sort();
