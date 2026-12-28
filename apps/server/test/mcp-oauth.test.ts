import * as core from "@palouse/core";
import { schema } from "@palouse/db";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.ts";
import {
  ASK_ALL,
  authorize,
  claims,
  connect,
  json,
  pkce,
  REDIRECT,
  RESOURCE,
  refresh,
  register,
  rpc,
  tool,
  toolNames,
} from "./agents.ts";
import { db, invite, join, newOrganization, ownerDb, server, sites } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let mel: Person;
const twoStep = (who: Person) =>
  ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, who.email));
const userId = async (who: Person) =>
  (await ownerDb.select().from(schema.user).where(eq(schema.user.email, who.email)))[0]?.id ?? "";
const rows = () =>
  ownerDb.select().from(schema.agentConnection).where(eq(schema.agentConnection.organizationId, org.id));

beforeEach(async () => {
  org = await newOrganization("Agents");
  [admin, mel] = await Promise.all([join(org.id, "admin", "Ada"), join(org.id, "member", "Mel")]);
  await twoStep(mel);
  await admin.call("PATCH", "/organization", { modules: { systems: true, ai: true } });
  await admin.call("POST", "/systems", { name: "NetSuite" });
});
afterEach(() => {
  sites.get = () => Promise.reject(new Error("No website in this test"));
});

/** Works now, and neither the token nor a fresh one does afterwards. */
async function stopsAfter(c: Awaited<ReturnType<typeof connect>>, what: () => Promise<unknown>) {
  expect((await rpc(c.tokens.access_token)).status).toBe(200);
  await what();
  expect((await rpc(c.tokens.access_token)).status).toBe(401);
  expect((await refresh(c)).status).toBeGreaterThanOrEqual(400);
}

describe("finding out how to sign in", () => {
  it("starts from the refusal, and only lists what's open", async () => {
    const refused = await rpc(null);
    expect(refused.status).toBe(401);
    const [, address = ""] = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate") ?? "") ?? [];
    const resource = await json(await server.request(new URL(address).pathname));
    expect(resource.resource).toBe(RESOURCE);
    const issuer = new URL(resource.authorization_servers[0]);
    const res = await server.request(`/.well-known/oauth-authorization-server${issuer.pathname}`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const about = await json(res);
    expect(about.issuer).toBe(issuer.href.replace(/\/$/, ""));
    expect(about.code_challenge_methods_supported).toEqual(["S256"]);
    expect(about.client_id_metadata_document_supported).toBe(true);
    expect(about.scopes_supported.sort()).toEqual(ASK_ALL.split(" ").sort());
    for (const [key, url] of Object.entries(about)) {
      if (!key.endsWith("_endpoint") && key !== "jwks_uri") continue;
      const { pathname } = new URL(url as string);
      const method = ["authorization_endpoint", "jwks_uri"].includes(key) ? "GET" : "POST";
      expect((await server.request(pathname, { method })).status, key).not.toBe(404);
    }
  });

  it("keeps everything else of the sign-in library closed", async () => {
    expect((await server.request("/.well-known/something-else")).status).toBe(404);
    const closed = ["POST oauth2/consent", "POST oauth2/continue", "GET token", "POST oauth2/introspect"];
    closed.push(
      "GET oauth2/userinfo",
      "GET oauth2/get-clients",
      "POST oauth2/create-client",
      "GET oauth2/get-consents",
    );
    for (const one of closed) {
      const [method = "", path = ""] = one.split(" ");
      expect((await mel.call(method, `/api/auth/${path}`, method === "POST" ? {} : undefined)).status, one).toBe(404);
    }
  });
});

describe("registering", () => {
  it("leaves out addresses that the sign-in library would send requests to by itself", async () => {
    const { status, body } = await register({
      backchannel_logout_uri: "https://example.com/out",
      client_uri: "https://example.com",
    });
    expect(status).toBe(201);
    const [row] = await ownerDb
      .select()
      .from(schema.oauthClient)
      .where(eq(schema.oauthClient.clientId, body.client_id));
    expect(JSON.stringify(row)).not.toContain("example.com/out");
    const keys = await register({
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: "https://example.com/keys",
    });
    expect(keys.status).toBe(400);
  });

  it("reads an agent's page about itself only through the guarded client", async () => {
    const id = "https://assistant.example/agent.json";
    const read: string[] = [];
    sites.get = async (url) => {
      read.push(url);
      const body = Buffer.from(JSON.stringify({ client_id: id, client_name: "Helper", redirect_uris: [REDIRECT] }));
      return { status: 200, url, contentType: "application/json", body } as Awaited<ReturnType<typeof sites.get>>;
    };
    const page = await authorize(id, mel.cookie, pkce().challenge);
    expect(page.pathname).toBe("/oauth/consent");
    expect(read).toEqual([id]);
    const asking = await mel.call("POST", "/connected-agents/asking", { query: page.search.slice(1) });
    expect(asking.body).toEqual({ name: "Helper", website: "assistant.example", returnsTo: null, asksToWrite: true });
  });
});

describe("connecting", () => {
  it("belongs to the organization the person picked, and only reads unless they said otherwise", async () => {
    const other = await newOrganization("Other");
    await mel.call("POST", "/invitations/accept", { token: await invite(other.id, mel.email, "member") });
    const c = await connect(mel, org.id);
    const said = claims(c.tokens.access_token);
    expect(said.sub).toBe(await userId(mel));
    expect([said.aud].flat()).toContain(RESOURCE);
    expect(JSON.stringify(said)).not.toContain(mel.email);
    expect(c.tokens.scope.split(" ")).not.toContain("palouse:write");
    expect((await tool(c.tokens.access_token, "list_systems")).data.items).toEqual([
      expect.objectContaining({ name: "NetSuite" }),
    ]);
    expect(await toolNames(c.tokens.access_token)).not.toContain("request_ai_tool");
    const [row] = await rows();
    expect(row).toMatchObject({ access: "read", name: "Test Assistant", clientId: c.clientId });
    expect(row?.lastUsedAt).toBeTruthy();
  });

  it("can't write in core when it only reads, whatever the token says", async () => {
    const c = await connect(admin, org.id);
    const opened = await core.openAgent(db, {
      ref: claims(c.tokens.access_token).palouse_connection,
      userId: await userId(admin),
      clientId: c.clientId,
      canWrite: true,
    });
    expect(opened?.ctx.readOnly).toBe(true);
    if (!opened) return;
    await expect(core.createSystem(opened.ctx, { name: "Nope" } as never)).rejects.toMatchObject({ status: 403 });
    await expect(core.updateOrganization(opened.ctx, { name: "Nope" } as never)).rejects.toMatchObject({ status: 403 });
  });

  it("writes when the person allowed it, under their name and the agent's", async () => {
    const c = await connect(mel, org.id, { access: "write" });
    expect(await toolNames(c.tokens.access_token)).toContain("request_ai_tool");
    const audit = (await admin.call("GET", "/audit")).body;
    expect(audit[0]).toMatchObject({ action: "agent.connected" });
    const no = ["personalData", "confidentialData", "writeAccess", "autonomous", "customerFacing", "peopleDecisions"];
    const made = await tool(c.tokens.access_token, "request_ai_tool", {
      ...Object.fromEntries(no.map((question) => [question, false])),
      ...{ title: "Lane Screener", capability: "Rank carriers", businessCase: "Saves two hours a day" },
    });
    expect(made.isError, JSON.stringify(made.data)).toBe(false);
    const [entry] = (await admin.call("GET", `/audit?about=${made.data.id}`)).body;
    expect(entry.action).toBe("ai_request.submitted");
    expect(entry.actorName).toMatch(/^Mel \(agent: .+\)$/);
  });

  it("asks again every time, and choosing less counts for tokens that are already out", async () => {
    const first = await connect(mel, org.id, { access: "write" });
    await connect(mel, org.id, { clientId: first.clientId });
    expect(await rows()).toHaveLength(1);
    expect(await toolNames(first.tokens.access_token)).not.toContain("request_ai_tool");
  });

  it("keeps the organization when it asks for a fresh token", async () => {
    const c = await connect(mel, org.id);
    const { status, body } = await refresh(c);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(claims(body.access_token).palouse_connection).toBe(claims(c.tokens.access_token).palouse_connection);
    expect((await rpc(body.access_token)).status).toBe(200);
  });

  it("sends the person to sign in first, and back to the agent when they say no", async () => {
    const { client_id } = (await register()).body;
    expect((await authorize(client_id, "", pkce().challenge)).pathname).toBe("/sign-in");
    const page = await authorize(client_id, mel.cookie, pkce().challenge);
    const no = await mel.call("POST", "/connected-agents/answer", { allow: false, query: page.search.slice(1) });
    const back = new URL(no.body.url);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(await rows()).toEqual([]);
  });

  it("refuses another organization, a changed address, and someone without two-step sign-in", async () => {
    const { client_id } = (await register()).body;
    const query = (await authorize(client_id, mel.cookie, pkce().challenge)).search.slice(1);
    const say = (who: Person, more: object) =>
      who.call("POST", "/connected-agents/answer", { allow: true, query, organizationId: org.id, ...more });
    const elsewhere = await newOrganization("Not theirs");
    expect((await say(mel, { organizationId: elsewhere.id })).status).toBe(403);
    expect((await say(mel, { query: query.replace("xyz", "abc") })).status).toBe(400);
    const plain = await join(org.id, "member", "Plain");
    expect((await say(plain, {})).status).toBe(403);
    expect(await rows()).toEqual([]);
  });

  it("doesn't let an API token connect or disconnect agents", async () => {
    const { token } = (await admin.call("POST", "/tokens", { name: "x", scope: "write" })).body;
    const headers = { cookie: "", authorization: `Bearer ${token}` };
    expect((await admin.call("GET", "/connected-agents", undefined, headers)).status).toBe(403);
    expect((await admin.call("POST", "/connected-agents/answer", {}, headers)).status).toBe(403);
  });
});

describe("stopping", () => {
  it("ends at once when the person disconnects it", async () => {
    const c = await connect(mel, org.id);
    const [mine] = (await mel.call("GET", "/connected-agents")).body;
    expect(mine).toMatchObject({ name: "Test Assistant", access: "read", isYours: true });
    await stopsAfter(c, () => mel.call("DELETE", `/connected-agents/${mine.id}`));
    expect((await mel.call("GET", "/connected-agents")).body).toEqual([]);
  });

  it("ends when an admin resets their two-step sign-in, and not when they only sign out", async () => {
    const c = await connect(mel, org.id);
    await ownerDb.delete(schema.session).where(eq(schema.session.userId, await userId(mel)));
    expect((await refresh(c)).status).toBe(200);
    const { body } = await admin.call("GET", "/members");
    const { id } = body.find((m: { email: string }) => m.email === mel.email);
    await stopsAfter(c, async () =>
      expect((await admin.call("DELETE", `/members/${id}/two-step`)).status).toBeLessThan(300),
    );
  });

  it("ends when they leave, or the organization is suspended or deleted", async () => {
    await stopsAfter(await connect(mel, org.id), async () =>
      ownerDb
        .delete(schema.member)
        .where(and(eq(schema.member.organizationId, org.id), eq(schema.member.userId, await userId(mel)))),
    );
    for (const change of [{ suspendedAt: new Date() }, { deletedAt: new Date() }]) {
      const c = await connect(admin, org.id);
      const set = (to: object) => ownerDb.update(schema.organization).set(to).where(eq(schema.organization.id, org.id));
      await stopsAfter(c, () => set(change));
      await set({ suspendedAt: null, deletedAt: null });
    }
  });

  it("lets admins see and disconnect everyone's, and others only their own", async () => {
    const c = await connect(mel, org.id);
    const other = await join(org.id, "member", "Other");
    const [seen] = (await admin.call("GET", "/connected-agents")).body;
    expect(seen).toMatchObject({ owner: "Mel", isYours: false });
    expect((await other.call("GET", "/connected-agents")).body).toEqual([]);
    expect((await other.call("DELETE", `/connected-agents/${seen.id}`)).status).toBe(404);
    await stopsAfter(c, () => admin.call("DELETE", `/connected-agents/${seen.id}`));
  });
});

describe("what's refused at the door", () => {
  it("refuses tokens that Palouse didn't make, and a person's session", async () => {
    const { tokens } = await connect(mel, org.id);
    const [head, , signature] = tokens.access_token.split(".");
    const body = Buffer.from(JSON.stringify({ ...claims(tokens.access_token), palouse_connection: "x" }));
    expect((await rpc([head, body.toString("base64url"), signature].join("."))).status).toBe(401);
    expect((await rpc("not-a-token")).status).toBe(401);
    expect((await rpc("palouse_nope")).status).toBe(401);
    expect((await rpc(null, "tools/list", {}, { cookie: mel.cookie })).status).toBe(401);
  });

  it("only takes a POST, and nothing from another website", async () => {
    const { tokens } = await connect(mel, org.id);
    const headers = { authorization: `Bearer ${tokens.access_token}` };
    for (const method of ["GET", "DELETE"]) {
      const res = await server.request("/mcp", { method, headers });
      expect([res.status, res.headers.get("allow")]).toEqual([405, "POST"]);
    }
    expect((await rpc(tokens.access_token, "tools/list", {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await rpc(tokens.access_token, "tools/list", {}, { origin: config.baseUrl })).status).toBe(200);
  });

  it("isn't a way into the rest of the API", async () => {
    const { tokens } = await connect(admin, org.id, { access: "write" });
    const headers = { cookie: "", authorization: `Bearer ${tokens.access_token}` };
    expect((await admin.call("GET", "/systems", undefined, headers)).status).toBe(401);
  });
});
