import { schema } from "@palouse/db";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, client, join, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let reviewer: Person;
let lena: Person;
let other: Person;

const idea = {
  name: "Yard Map",
  purpose: "Shows which trailer is in which slot.",
  audience: "About 40 yard staff",
  ownerId: null,
  systems: [{ name: "Warehouse database", classification: "internal" }],
  ticketUrl: null,
};
const ask = async (who: Client, change: object = {}) => {
  const res = await who("POST", "/requests", { ...idea, ...change });
  expect(res.status).toBe(201);
  return res.body;
};
const decide = (who: Client, r: { id: string; version: number }, input: object) =>
  who("POST", `/requests/${r.id}/decision`, { version: r.version, ...input });
const accept = { decision: "accept", riskTier: "team" };
const newsFor = async (who: Client, id: string) =>
  ((await who("GET", "/notifications")).body.notifications as { type: string; request: { id: string } | null }[])
    .filter((n) => n.request?.id === id)
    .map((n) => n.type);
const entries = (id: string) =>
  ownerDb
    .select()
    .from(schema.auditEvent)
    .where(and(eq(schema.auditEvent.organizationId, org.id), eq(schema.auditEvent.entityId, id)))
    .orderBy(schema.auditEvent.seq);

beforeAll(async () => {
  org = await newOrganization("Yard");
  admin = await join(org.id, "admin", "Dana");
  reviewer = await join(org.id, "reviewer", "Marcus");
  lena = await join(org.id, "member", "Lena");
  other = await join(org.id, "member", "Owen");
});

describe("asking for a new app", () => {
  it("goes from a question to an answer to accepted, and tells the right person each time", async () => {
    let r = await ask(lena.call);
    expect(r).toMatchObject({ status: "waiting", isYours: true, requestedBy: "Lena", version: 1 });
    expect(await newsFor(admin.call, r.id)).toEqual(["request_received"]);
    expect(await newsFor(reviewer.call, r.id)).toEqual(["request_received"]);
    expect(await newsFor(lena.call, r.id)).toEqual([]);

    r = (await decide(reviewer.call, r, { decision: "ask", note: "Who updates it?" })).body;
    expect(r.status).toBe("asked");
    expect(await newsFor(lena.call, r.id)).toEqual(["request_asked"]);
    r = (await lena.call("POST", `/requests/${r.id}/answer`, { version: r.version, note: "The drivers do." })).body;
    expect(r.status).toBe("waiting");
    r = (await decide(reviewer.call, r, { ...accept, note: "Keep phone numbers out." })).body;
    expect(r).toMatchObject({ status: "accepted", riskTier: "team" });
    expect(r.events.map((e: { type: string; by: string; note: string }) => [e.type, e.by, e.note])).toEqual([
      ["requested", "Lena", ""],
      ["asked", "Marcus", "Who updates it?"],
      ["answered", "Lena", "The drivers do."],
      ["accepted", "Marcus", "Keep phone numbers out."],
    ]);
    expect(await newsFor(lena.call, r.id)).toEqual(["request_accepted", "request_asked"]);

    const log = await entries(r.id);
    expect(log.map((e) => e.action)).toEqual([
      "request.requested",
      "request.asked",
      "request.answered",
      "request.accepted",
    ]);
    // Nobody could take these out of the log later.
    expect(JSON.stringify(log)).not.toMatch(/Lena|Marcus|drivers|phone numbers|yard staff/);
    expect((await admin.call("GET", "/audit/verify")).body.ok).toBe(true);
  });

  it("needs words for a question and for a no, and the parts of the request", async () => {
    const r = await ask(lena.call);
    expect((await decide(admin.call, r, { decision: "ask", note: " " })).body.error).toBe("Write your question first");
    expect((await decide(admin.call, r, { decision: "decline" })).status).toBe(400);
    expect((await decide(admin.call, r, { decision: "accept" })).status).toBe(400);
    for (const change of [
      { purpose: "" },
      { audience: " " },
      { ticketUrl: "http://tickets.example.com/1" },
      { ticketUrl: "javascript:alert(1)" },
      { ticketUrl: "https://me:pass@tickets.example.com" },
      { purpose: `Use ghp_${"a".repeat(36)}` },
      { status: "accepted" },
    ]) {
      expect((await lena.call("POST", "/requests", { ...idea, ...change })).status).toBe(400);
    }
    const key = { decision: "decline", note: `Use sk_live_${"a".repeat(20)}` };
    expect((await decide(admin.call, r, key)).status).toBe(400);
  });

  it("can be changed and sent again after a no, and keeps what was said", async () => {
    let r = await ask(lena.call);
    r = (await decide(admin.call, r, { decision: "decline", note: "Dock Scheduler does this." })).body;
    const change = { ...idea, purpose: "For trailers, not docks.", version: r.version };
    expect((await other.call("PATCH", `/requests/${r.id}`, change)).status).toBe(404);
    expect((await reviewer.call("PATCH", `/requests/${r.id}`, change)).status).toBe(403);
    r = (await lena.call("PATCH", `/requests/${r.id}`, change)).body;
    expect(r).toMatchObject({ status: "waiting", purpose: "For trailers, not docks." });
    expect(r.events.map((e: { type: string }) => e.type)).toEqual(["requested", "declined", "changed"]);
    expect(r.events[1].note).toBe("Dock Scheduler does this.");
  });
});

describe("deciding", () => {
  it("is for reviewers and admins, and members only see their own", async () => {
    const r = await ask(lena.call);
    expect((await decide(lena.call, r, accept)).status).toBe(403);
    expect((await other.call("GET", `/requests/${r.id}`)).status).toBe(404);
    expect((await other.call("GET", "/requests")).body).toEqual([]);
    const ids = (await reviewer.call("GET", "/requests")).body.map((x: { id: string }) => x.id);
    expect(ids).toContain(r.id);
    const theirs = (await lena.call("GET", "/requests")).body as { isYours: boolean }[];
    expect(theirs.length).toBeGreaterThan(0);
    expect(theirs.every((x) => x.isYours)).toBe(true);
  });

  it("works on your own request, and the record says so", async () => {
    const r = await ask(reviewer.call, { name: "Shift Swap" });
    expect((await decide(reviewer.call, r, { decision: "ask", note: "Why?" })).status).toBe(409);
    const done = (await decide(reviewer.call, r, accept)).body;
    expect(done.events.at(-1)).toMatchObject({ type: "accepted", own: true });
    expect((await entries(r.id)).at(-1)?.after).toEqual({ riskTier: "team", ownRequest: true });
    expect(await newsFor(reviewer.call, r.id)).toEqual([]);
  });

  it("lets only one of two people win", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await ask(lena.call);
      const both = await Promise.all([
        decide(admin.call, r, accept),
        decide(reviewer.call, r, { decision: "decline", note: "No" }),
      ]);
      expect(both.map((b) => b.status).sort()).toEqual([200, 409]);
      const winner = both.find((b) => b.status === 200)?.body;
      const now = (await admin.call("GET", `/requests/${r.id}`)).body;
      expect(now.status).toBe(winner.status);
      expect(now.events).toHaveLength(2);
      expect(!!now.riskTier).toBe(now.status === "accepted");
    }
  });

  it("isn't about something that changed in the meantime", async () => {
    const r = await ask(lena.call);
    await lena.call("PATCH", `/requests/${r.id}`, {
      ...idea,
      systems: [{ name: "Carrier records", classification: "regulated" }],
      version: r.version,
    });
    expect((await decide(admin.call, r, accept)).status).toBe(409);
  });

  it("is closed to tokens, and so is reading requests", async () => {
    const r = await ask(lena.call);
    const { token } = (await admin.call("POST", "/tokens", { name: "Script", scope: "write" })).body;
    const headers = { authorization: `Bearer ${token}` };
    expect((await client()("GET", `/requests/${r.id}`, undefined, headers)).status).toBe(403);
    const path = `/requests/${r.id}/decision`;
    expect((await client()("POST", path, { version: r.version, ...accept }, headers)).status).toBe(403);
    expect((await admin.call("GET", `/requests/${r.id}`)).body.status).toBe("waiting");
  });

  it("stops showing requests to a reviewer who became a member", async () => {
    const leaving = await join(org.id, "reviewer", "Priya");
    const r = await ask(lena.call);
    expect(await newsFor(leaving.call, r.id)).toEqual(["request_received"]);
    const members = (await admin.call("GET", "/members")).body as { id: string; email: string }[];
    const them = members.find((m) => m.email === leaving.email)?.id;
    await admin.call("PATCH", `/members/${them}`, { role: "member" });
    expect(await newsFor(leaving.call, r.id)).toEqual([]);
    expect((await leaving.call("GET", `/requests/${r.id}`)).status).toBe(404);
  });
});

describe("adding the app that was asked for", () => {
  const add = (who: Client, requestId: string, change: object = {}) =>
    who("POST", "/apps", { name: "Yard Map", riskTier: "team", requestId, ...change });

  it("links the two once, after it was accepted", async () => {
    const r = await ask(lena.call);
    expect((await add(lena.call, r.id)).status).toBe(400);
    const accepted = (await decide(admin.call, r, accept)).body;
    expect((await add(other.call, r.id)).status).toBe(400);
    expect((await add(lena.call, r.id, { riskTier: "personal" })).status).toBe(403);
    const app = await add(lena.call, r.id);
    expect(app).toMatchObject({ status: 201, body: { requestId: r.id } });
    expect((await add(lena.call, r.id)).status).toBe(409);
    const now = (await lena.call("GET", `/requests/${r.id}`)).body;
    expect(now.app).toEqual({ id: app.body.id, name: "Yard Map" });
    expect(now.events.at(-1).type).toBe("added");
    // It's settled now, and an app that wasn't added leaves nothing behind.
    expect((await decide(admin.call, now, { decision: "decline", note: "No" })).status).toBe(409);
    expect((await decide(admin.call, accepted, accept)).status).toBe(409);
    expect((await other.call("GET", `/apps/${app.body.id}`)).body.requestId).toBeNull();
    expect((await reviewer.call("GET", `/apps/${app.body.id}`)).body.requestId).toBe(r.id);
  });

  it("can still be turned down before there's an app", async () => {
    const r = (await decide(admin.call, await ask(lena.call), accept)).body;
    const no = (await decide(reviewer.call, r, { decision: "decline", note: "Budget's gone." })).body;
    expect(no).toMatchObject({ status: "declined", riskTier: null });
    expect((await add(lena.call, r.id)).status).toBe(400);
  });
});
