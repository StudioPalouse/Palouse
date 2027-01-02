import { schema, withScope } from "@palouse/db";
import { TOKEN_MAX_DAYS, TOKENS_MAX, type TokenScope } from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { TOKEN_ROUTES } from "../src/token-routes.ts";
import { type Client, client, db, join, newOrganization, ownerDb, REQUESTS, server } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let reviewer: Person;
let member: Person;
let appId = "";

/** A script: no cookie, no origin, only the token. */
const script = (token: string, extra: Record<string, string> = {}): Client => {
  return async (method, path, json, headers = {}) => {
    const res = await server.request(`/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
        ...extra,
        ...headers,
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
};
async function tokenOf(who: Person, input: { scope?: TokenScope; name?: string; expiresInDays?: number } = {}) {
  const res = await who.call("POST", "/tokens", { name: "CI", ...input });
  expect(res.status).toBe(201);
  return res.body as { id: string; token: string; ending: string; scope: string; expiresAt: string };
}
const userIdOf = async (email: string) =>
  (await ownerDb.select().from(schema.user).where(eq(schema.user.email, email)))[0]?.id ?? "";

beforeAll(async () => {
  org = await newOrganization("Tokens");
  [admin, reviewer, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "reviewer", "Rey"),
    join(org.id, "member", "Mel"),
  ]);
  await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, member.email));
  appId = (await admin.call("POST", "/apps", { name: "Dock board", riskTier: "business-critical" })).body.id;
});

describe("making a token", () => {
  it("is read-only and lasts 90 days unless asked otherwise, and is stored only as a hash", async () => {
    const made = await tokenOf(member);
    expect(made.token).toMatch(/^palouse_[\w-]{43}$/);
    expect(made.scope).toBe("read");
    const days = (new Date(made.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(90);
    const [row] = await ownerDb.select().from(schema.apiToken).where(eq(schema.apiToken.id, made.id));
    expect(JSON.stringify(row)).not.toContain(made.token.slice(8, 40));
    expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
    const listed = await member.call("GET", "/tokens");
    expect(JSON.stringify(listed.body)).not.toContain(made.token);
    expect(listed.body[0]).toMatchObject({ ending: made.token.slice(-4), isYours: true, owner: "Mel" });
  });

  it("never lasts more than a year", async () => {
    for (const expiresInDays of [0, TOKEN_MAX_DAYS + 1, 1.5]) {
      expect((await member.call("POST", "/tokens", { name: "x", expiresInDays })).status).toBe(400);
    }
    expect((await member.call("POST", "/tokens", { name: "x", scope: "admin" })).status).toBe(400);
  });

  it("needs two-step sign-in and a recent code, for a member too", async () => {
    const plain = await join(org.id, "member");
    expect((await plain.call("POST", "/tokens", { name: "x" })).body.code).toBe("two_step");
    const late = await join(org.id, "member");
    const userId = await userIdOf(late.email);
    await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.id, userId));
    await ownerDb
      .update(schema.session)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(schema.session.userId, userId));
    expect((await late.call("POST", "/tokens", { name: "x" })).body.code).toBe("confirm");
  });

  it("stops at a set number for each person", async () => {
    const busy = await join(org.id, "reviewer");
    const all = await Promise.all(
      Array.from({ length: TOKENS_MAX + 3 }, () => busy.call("POST", "/tokens", { name: "x" })),
    );
    expect(all.filter((r) => r.status === 201)).toHaveLength(TOKENS_MAX);
    expect(all.filter((r) => r.status === 409)).toHaveLength(3);
  });
});

describe("what a token can reach", () => {
  const routes = [
    ...new Set(
      server.routes
        .filter((r) => r.path.startsWith("/api/v1/") && r.method !== "ALL")
        .map((r) => `${r.method} ${r.path.replace("/api/v1", "")}`)
        // GitHub signs what it sends here. A token does nothing, and the answer is 401 with or without one.
        .filter((route) => route !== "POST /hooks/github")
        // The same for everyone, without signing in.
        .filter((route) => route !== "GET /policy/schema.json"),
    ),
  ];

  it("needs no token to read the schema for release rules", async () => {
    const res = await client()("GET", "/policy/schema.json");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: "Palouse release rules", additionalProperties: false });
  });

  it("lists only routes that exist", () => {
    for (const list of Object.values(TOKEN_ROUTES)) expect(list.filter((r) => !routes.includes(r))).toEqual([]);
  });

  it.each(["build-context", "read", "write"] as const)("%s opens its own routes and no others", async (scope) => {
    // An admin's, so that nothing is refused because of the role.
    const call = script((await tokenOf(admin, { scope })).token);
    const opened: string[] = [];
    for (const route of routes) {
      const [method = "", path = ""] = route.split(" ");
      // An id that doesn't exist and an empty body, so nothing changes.
      const res = await call(method, path.replace(/:\w+/g, crypto.randomUUID()), method === "GET" ? undefined : {});
      if (res.status !== 403) opened.push(route);
    }
    expect(opened.sort()).toEqual([...TOKEN_ROUTES[scope]].sort());
  });

  it("can't approve, manage people, publish or make tokens, whatever the scope", () => {
    const open = Object.values(TOKEN_ROUTES).flat().join("\n");
    expect(open).not.toMatch(/token|member|invitation|organization|connection|approv|waive|publish|audit|DELETE/i);
    expect(open).not.toMatch(/(POST|PATCH|PUT) \/(standards|vendors|people|teams)/);
    // Adding a system, saying how it's doing and counting who uses it are open. Changing one, naming owners and adding many aren't.
    expect(open.match(/(POST|PATCH|PUT) \/systems.*/g)).toEqual([
      "POST /systems",
      "POST /systems/:id/updates",
      "POST /systems/:id/ai/usage",
    ]);
  });

  it("has no more rights than the person", async () => {
    const theirs = script((await tokenOf(member, { scope: "write" })).token);
    expect((await theirs("PATCH", `/apps/${appId}`, { name: "Taken" })).status).toBe(403);
    expect((await theirs("POST", "/apps", { name: "Mel's app", riskTier: "team" })).status).toBe(201);
  });

  it("can't lower a risk tier, even for an admin", async () => {
    const call = script((await tokenOf(admin, { scope: "write" })).token);
    expect((await call("PATCH", `/apps/${appId}`, { riskTier: "personal" })).status).toBe(403);
    expect((await call("PATCH", `/apps/${appId}`, { description: "Shows the docks" })).status).toBe(200);
  });

  it("belongs to one organization, whatever the request asks for", async () => {
    const other = await newOrganization("Elsewhere");
    const { token } = await tokenOf(admin);
    const seen = await script(token, { "palouse-organization": other.id })("GET", "/apps");
    expect(seen.body.map((a: { id: string }) => a.id)).toContain(appId);
  });

  it("is used instead of a cookie, never together with one", async () => {
    const headers = { cookie: admin.cookie, origin: "http://localhost:3100" };
    expect((await script("palouse_wrong", headers)("GET", "/apps")).status).toBe(401);
    expect((await script("", headers)("GET", "/apps")).status).toBe(401);
    const { token } = await tokenOf(member, { scope: "read" });
    expect((await script(token, headers)("POST", "/teams", { name: "x" })).status).toBe(403);
  });

  it("works from any address, because there's no cookie for another site to use", async () => {
    const { token } = await tokenOf(admin, { scope: "write" });
    const call = script(token, { origin: "https://elsewhere.example" });
    expect((await call("POST", "/apps", { name: "From elsewhere", riskTier: "team" })).status).toBe(201);
  });

  it("is in the activity log when it's made and removed, without the token", async () => {
    const { id, token } = await tokenOf(admin);
    await admin.call("DELETE", `/tokens/${id}`);
    const { body } = await admin.call("GET", "/audit");
    const actions = body.slice(0, 2).map((e: { action: string }) => e.action);
    expect(actions).toEqual(["token.removed", "token.created"]);
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("says in the activity log that a token did it", async () => {
    const call = script((await tokenOf(admin, { scope: "write", name: "Nightly" })).token);
    await call("POST", "/apps", { name: "Made by a script", riskTier: "team" });
    const { body } = await admin.call("GET", "/audit");
    const entry = body.find((e: { entityName: string }) => e.entityName === "Made by a script");
    expect(entry.actorName).toBe("Ada (token: Nightly)");
    expect((await admin.call("GET", "/audit/verify")).body.ok).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/palouse_[\w-]{43}/);
  });
});

describe("when a token stops working", () => {
  const works = async (token: string) => (await script(token)("GET", "/apps")).status;

  it("is at once when it's removed, and an admin can remove anyone's", async () => {
    const [mine, theirs] = [await tokenOf(member), await tokenOf(member)];
    expect((await reviewer.call("DELETE", `/tokens/${mine.id}`)).status).toBe(404);
    expect(JSON.stringify((await reviewer.call("GET", "/tokens")).body)).not.toContain(mine.id);
    expect(await works(mine.token)).toBe(200);
    expect((await member.call("DELETE", `/tokens/${mine.id}`)).status).toBe(204);
    expect((await admin.call("DELETE", `/tokens/${theirs.id}`)).status).toBe(204);
    expect(await works(mine.token)).toBe(401);
    expect(await works(theirs.token)).toBe(401);
  });

  it("is when it expires", async () => {
    const { id, token } = await tokenOf(member);
    await ownerDb.update(schema.apiToken).set({ expiresAt: new Date() }).where(eq(schema.apiToken.id, id));
    expect(await works(token)).toBe(401);
  });

  it("is when the person is removed, and it stays off if they come back", async () => {
    const leaving = await join(org.id, "reviewer", "Lee");
    const { token } = await tokenOf(leaving);
    const { body: members } = await admin.call("GET", "/members");
    const row = members.find((m: { email: string }) => m.email === leaving.email);
    expect((await admin.call("DELETE", `/members/${row.id}`)).status).toBe(204);
    expect(await works(token)).toBe(401);
    await ownerDb
      .insert(schema.member)
      .values({ organizationId: org.id, userId: await userIdOf(leaving.email), role: "reviewer" });
    expect(await works(token)).toBe(401);
  });

  it("is when their two-step sign-in is reset", async () => {
    const lost = await join(org.id, "reviewer");
    const { token } = await tokenOf(lost);
    const { body: members } = await admin.call("GET", "/members");
    const row = members.find((m: { email: string }) => m.email === lost.email);
    expect((await admin.call("DELETE", `/members/${row.id}/two-step`)).status).toBe(204);
    expect(await works(token)).toBe(401);
  });

  it("is while the organization is suspended or deleted", async () => {
    const other = await newOrganization("Closing");
    const { token } = await tokenOf(await join(other.id, "admin"));
    const set = (values: object) =>
      ownerDb.update(schema.organization).set(values).where(eq(schema.organization.id, other.id));
    await set({ suspendedAt: new Date() });
    expect(await works(token)).toBe(401);
    await set({ suspendedAt: null });
    expect(await works(token)).toBe(200);
    await set({ deletedAt: new Date() });
    expect(await works(token)).toBe(401);
  });

  it("follows a changed role from the next request", async () => {
    const moved = await join(org.id, "admin");
    const { token } = await tokenOf(moved, { scope: "write" });
    const change = () => script(token)("PATCH", `/apps/${appId}`, { description: `At ${Math.random()}` });
    expect((await change()).status).toBe(200);
    const userId = await userIdOf(moved.email);
    await ownerDb.update(schema.member).set({ role: "member" }).where(eq(schema.member.userId, userId));
    expect((await change()).status).toBe(403);
  });

  it("is when the organization starts to need two-step sign-in that the person doesn't have", async () => {
    const plain = await join(org.id, "member");
    const userId = await userIdOf(plain.email);
    const set = (twoFactorEnabled: boolean) =>
      ownerDb.update(schema.user).set({ twoFactorEnabled }).where(eq(schema.user.id, userId));
    await set(true);
    const { token } = await tokenOf(plain);
    await set(false);
    expect(await works(token)).toBe(200);
    await ownerDb.update(schema.organization).set({ requireTwoStep: true }).where(eq(schema.organization.id, org.id));
    expect(await works(token)).toBe(403);
    await ownerDb.update(schema.organization).set({ requireTwoStep: false }).where(eq(schema.organization.id, org.id));
  });
});

describe("limits", () => {
  it("records when a token was last used, but not on every request", async () => {
    const { id, token } = await tokenOf(member);
    const last = async () =>
      (await ownerDb.select().from(schema.apiToken).where(eq(schema.apiToken.id, id)))[0]?.lastUsedAt;
    expect(await last()).toBeNull();
    await script(token)("GET", "/apps");
    const first = await last();
    expect(first).toBeInstanceOf(Date);
    await script(token)("GET", "/apps");
    expect(await last()).toEqual(first);
  });

  it("shows the database only the token that was sent", async () => {
    const { id } = await tokenOf(member);
    const [row] = await ownerDb.select().from(schema.apiToken).where(eq(schema.apiToken.id, id));
    await withScope(db, { tokenHash: row?.hash ?? "" }, async (tx) => {
      expect((await tx.select().from(schema.apiToken)).map((t) => t.id)).toEqual([id]);
      expect(await tx.select().from(schema.app)).toEqual([]);
      expect(await tx.delete(schema.apiToken).returning()).toEqual([]);
    });
    expect(await db.select().from(schema.apiToken)).toEqual([]);
  });

  // Last, because these use up what one network and one token may do in a minute.
  it("slows down one token, and one network that keeps sending wrong ones", async () => {
    const { token } = await tokenOf(member);
    // The count starts over each minute, so stay in this one.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    const many = await Promise.all(Array.from({ length: REQUESTS + 20 }, () => script(token)("GET", "/teams")));
    expect(many.some((r) => r.status === 429)).toBe(true);
    for (let i = 0; i < 70; i++) await script("palouse_wrong")("GET", "/apps");
    expect((await script("palouse_wrong")("GET", "/apps")).status).toBe(429);
    // People who are signed in on the same network aren't affected.
    expect((await member.call("GET", "/apps")).status).toBe(200);
  });
});
