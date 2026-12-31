import { randomUUID } from "node:crypto";
import { schema } from "@palouse/db";
import { DEFAULT_POLICY, policySchema } from "@palouse/policy";
import type { Role } from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, client, join, newOrganization, ownerDb } from "./helpers.ts";

let org: string;
type Person = { call: Client; id: string };
let admin: Person;
let reviewer: Person;
let builder: Person;
const add = async (role: Role, name: string): Promise<Person> => {
  const { call } = await join(org, role, name);
  return { call, id: (await call("GET", "/me")).body.user.id };
};
beforeEach(async () => {
  org = (await newOrganization("Waivers")).id;
  admin = await add("admin", "Ada");
  reviewer = await add("reviewer", "Rey");
  builder = await add("member", "Bo");
});

const newApp = async (riskTier = "business-critical"): Promise<string> =>
  (await builder.call("POST", "/apps", { name: "Invoices", riskTier })).body.id;
/** A finished scan of uploaded code, as the worker leaves it. */
async function scanned(
  appId: string,
  code: string = randomUUID(),
  more: Partial<typeof schema.scan.$inferInsert> = {},
) {
  const [row] = await ownerDb
    .insert(schema.scan)
    .values({
      organizationId: org,
      appId,
      trigger: "manual",
      status: "done",
      folder: "",
      uploadHash: code,
      finishedAt: new Date(),
      ...more,
    })
    .returning({ id: schema.scan.id });
  return row?.id ?? "";
}
const news = async (who: Person) => (await who.call("GET", "/notifications")).body.notifications;
const log = async () => (await admin.call("GET", "/audit")).body;
const statusOf = async (appId: string) => (await builder.call("GET", `/apps/${appId}`)).body.status;
async function found(riskTier = "team", more: Partial<typeof schema.finding.$inferInsert> = {}) {
  const app = await newApp(riskTier);
  const scan = await scanned(app);
  const [row] = await ownerDb
    .insert(schema.finding)
    .values({
      organizationId: org,
      appId: app,
      fingerprint: randomUUID(),
      category: "code",
      severity: "critical",
      confidence: "high",
      ruleId: "palouse/x",
      title: "Anyone can read this",
      message: "m",
      path: "a.ts",
      tools: ["opengrep"],
      state: "open",
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastScanId: scan,
      ...more,
    })
    .returning({ id: schema.finding.id });
  return { app, scan, id: row?.id ?? "" };
}
const accept = { kind: "accepted", reason: "Only staff can reach it", days: 30 };
const harmless = { kind: "not_a_problem", reason: "The value is a sample" };
const ask = (id: string, input: object = accept, who = builder) => who.call("POST", `/findings/${id}/waivers`, input);
const decide = (id: string, who = reviewer, decision = "approve", note = "") =>
  who.call("POST", `/waivers/${id}/decisions`, { decision, note });
const end = (id: string, who = reviewer) => who.call("POST", `/waivers/${id}/end`);
const read = async (id: string, who = builder) => (await who.call("GET", `/findings/${id}`)).body;
const list = async (state: string, appId: string) =>
  (await builder.call("GET", `/findings?appId=${appId}&state=${state}`)).body.findings.length;
const accepted = async (riskTier?: string, input?: object) => {
  const finding = await found(riskTier);
  const waiver = (await ask(finding.id, input)).body.id as string;
  expect((await decide(waiver)).status).toBe(200);
  return { ...finding, waiver };
};
const change = (id: string, to: Partial<typeof schema.finding.$inferInsert>) =>
  ownerDb.update(schema.finding).set(to).where(eq(schema.finding.id, id));

describe("accepting a finding for now", () => {
  it("stops it from blocking, tells the people involved and is audited", async () => {
    const { app, id } = await found();
    expect(await statusOf(app)).toBe("blocked");
    const { status, body } = await ask(id);
    expect(status).toBe(201);
    expect(body).toMatchObject({ state: "waiting", isYours: true, waitsForYou: false, days: 30, expiresAt: null });
    // Asking changes nothing yet.
    expect(await statusOf(app)).toBe("blocked");
    expect(await list("open", app)).toBe(1);
    expect((await news(reviewer))[0]).toMatchObject({ type: "waiver_requested", findingId: id });
    expect((await reviewer.call("GET", "/waivers")).body).toMatchObject([{ id: body.id, waitsForYou: true }]);

    const done = (await decide(body.id, reviewer, "approve", "Fine until the move")).body;
    expect(done).toMatchObject({
      state: "approved",
      decision: { by: "Rey", note: "Fine until the move", self: false },
    });
    const left = Date.parse(done.expiresAt) - Date.now();
    expect(left).toBeGreaterThan(29.9 * 86_400_000);
    expect(left).toBeLessThanOrEqual(30 * 86_400_000);
    expect(await statusOf(app)).not.toBe("blocked");
    expect(await list("open", app)).toBe(0);
    expect(await list("waived", app)).toBe(1);
    expect((await read(id)).state).toBe("waived");
    expect((await builder.call("GET", `/apps/${app}`)).body.openFindings?.critical ?? 0).toBe(0);
    expect((await news(builder))[0]).toMatchObject({ type: "waiver_approved", findingId: id });
    expect((await log())[0]).toMatchObject({
      action: "waiver.approved",
      entityId: app,
      after: { waiverId: body.id, findingId: id, rule: "palouse/x", severity: "critical", kind: "accepted", days: 30 },
    });
    expect(JSON.stringify(await log())).not.toMatch(/Only staff|until the move/);
  });

  it("opens again when the time is over", async () => {
    const { app, id, waiver } = await accepted();
    await ownerDb
      .update(schema.waiver)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(schema.waiver.id, waiver));
    expect(await statusOf(app)).toBe("blocked");
    expect(await list("open", app)).toBe(1);
    const now = await read(id);
    expect(now).toMatchObject({ state: "open", canAsk: true });
    expect(now.waivers[0].state).toBe("expired");
    const next = (await ask(id)).body.id;
    expect((await decide(next)).status).toBe(200);
    expect(await list("waived", app)).toBe(1);
  });

  it("doesn't cover a finding that got more serious", async () => {
    const { app, id } = await found("team", { severity: "low" });
    expect((await decide((await ask(id)).body.id)).status).toBe(200);
    await change(id, { severity: "critical" });
    expect(await statusOf(app)).toBe("blocked");
    expect((await read(id)).state).toBe("open");
  });

  it("never lasts longer than the release rules allow", async () => {
    const { id } = await found();
    expect((await ask(id, { ...accept, days: 91 })).status).toBe(400);
    const waiting = (await ask(id, { ...accept, days: 90 })).body.id;
    const rules = policySchema.parse(structuredClone(DEFAULT_POLICY));
    rules.settings.waiver_max_age = "7d";
    await ownerDb.insert(schema.policyVersion).values({
      organizationId: org,
      version: 1,
      rules,
      yaml: "",
      publishedBy: admin.id,
      publishedAt: new Date(),
    });
    await ownerDb.insert(schema.policy).values({ organizationId: org, version: 1 });
    expect((await decide(waiting)).status).toBe(409);
    expect((await read(id)).longestWaiver).toBe(7);
  });

  it("can't be stored without an end", async () => {
    const { waiver } = await accepted();
    await expect(
      ownerDb.update(schema.waiver).set({ expiresAt: null }).where(eq(schema.waiver.id, waiver)),
    ).rejects.toThrow();
  });

  it("can be ended early by a reviewer, and taken back by whoever asked", async () => {
    const { app, waiver } = await accepted();
    expect((await end(waiver, builder)).status).toBe(403);
    expect((await end(waiver)).body.state).toBe("ended");
    expect(await statusOf(app)).toBe("blocked");
    expect((await end(waiver)).status).toBe(409);

    const { id } = await found();
    const waiting = (await ask(id)).body.id;
    expect((await end(waiting)).status).toBe(403);
    expect((await end(waiting, builder)).body.state).toBe("withdrawn");
    expect((await decide(waiting)).status).toBe(409);
  });
});

describe("saying that a finding is not a problem", () => {
  it("has no end, and is listed on its own", async () => {
    const { app, id } = await accepted("team", harmless);
    expect(await read(id)).toMatchObject({ state: "false_positive", waivers: [{ days: null, expiresAt: null }] });
    expect(await list("false_positive", app)).toBe(1);
    expect(await list("waived", app)).toBe(0);
    expect(await statusOf(app)).not.toBe("blocked");
    expect((await ask((await found()).id, { ...harmless, days: 5 })).status).toBe(400);
  });

  it("settles what the AI review ruled out too", async () => {
    const { app, id } = await found("team", { state: "ruled_out" });
    expect(await statusOf(app)).toBe("blocked");
    expect((await decide((await ask(id, harmless)).body.id)).status).toBe(200);
    expect(await statusOf(app)).not.toBe("blocked");
    expect(await read(id)).toMatchObject({ state: "false_positive", undecided: false });
    expect(await list("ruled_out", app)).toBe(0);
  });
});

describe("who can decide about a finding", () => {
  it("isn't a member, or whoever asked", async () => {
    const { app, id } = await found();
    const own = (await ask(id, accept, reviewer)).body;
    expect(own).toMatchObject({ waitsForYou: false });
    expect((await decide(own.id, builder)).status).toBe(403);
    expect((await decide(own.id)).status).toBe(403);
    expect(await statusOf(app)).toBe("blocked");
    expect((await decide(own.id, admin)).status).toBe(200);
  });

  it("can be whoever asked once an admin allows it, and the log says so", async () => {
    const { id } = await found();
    const own = (await ask(id, accept, reviewer)).body.id;
    await ownerDb.insert(schema.organizationSettings).values({ organizationId: org, selfApproval: true });
    expect((await decide(own)).body.decision.self).toBe(true);
    expect((await log())[0]).toMatchObject({ action: "waiver.approved", after: { ownRequest: true } });
  });

  it("takes a recent sign-in for a business-critical app, but not to decline", async () => {
    const { id } = await found("business-critical");
    const waiting = (await ask(id)).body.id;
    const hourAgo = new Date(Date.now() - 3_600_000);
    await ownerDb
      .update(schema.session)
      .set({ createdAt: hourAgo, confirmedAt: hourAgo })
      .where(eq(schema.session.userId, reviewer.id));
    expect(await decide(waiting)).toMatchObject({ status: 403, body: { code: "confirm" } });
    expect((await decide(waiting, reviewer, "decline", "Fix it first")).body.state).toBe("declined");
    expect((await news(builder))[0]).toMatchObject({ type: "waiver_declined" });
  });

  it("is never a token", async () => {
    const { id } = await found();
    const waiting = (await ask((await found()).id)).body.id;
    const { body } = await admin.call("POST", "/tokens", { name: "CI", scope: "write" });
    expect(body.token).toBeTruthy();
    const bearer = { authorization: `Bearer ${body.token}` };
    const token = client("", org);
    for (const [method, path, json] of [
      ["GET", "/waivers", undefined],
      ["POST", `/findings/${id}/waivers`, accept],
      ["POST", `/waivers/${waiting}/decisions`, { decision: "approve" }],
      ["POST", `/waivers/${waiting}/end`, undefined],
    ] as const) {
      expect([path, (await token(method, path, json, bearer)).status]).toEqual([path, 403]);
    }
  });
});

describe("asking about a finding", () => {
  it("happens once at a time, with a reason and no keys in it", async () => {
    const { id } = await found();
    expect((await ask(id, { ...accept, reason: " " })).status).toBe(400);
    expect((await ask(id, { ...accept, reason: `Use ghp_${"a".repeat(36)}` })).status).toBe(400);
    const both = await Promise.all([ask(id), ask(id, harmless)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const { waivers } = await read(id);
    expect((await decide(waivers[0].id, reviewer, "decline")).status).toBe(400);
  });

  it("isn't for something that's fixed, and a fix before the answer closes it", async () => {
    const { id } = await found();
    const waiting = (await ask(id)).body.id;
    await change(id, { state: "resolved" });
    expect((await ask(id)).status).toBe(409);
    expect((await decide(waiting)).status).toBe(409);
    expect((await reviewer.call("GET", "/waivers")).body[0]).toMatchObject({ state: "outdated", waitsForYou: false });
  });

  it("isn't possible for someone who can't see the app", async () => {
    const { id } = await found();
    const other = await add("member", "Mo");
    expect((await ask(id, accept, other)).status).toBe(404);
    await ask(id);
    expect((await other.call("GET", "/waivers")).body).toEqual([]);
  });

  it("only lets one person's answer count", async () => {
    const { id } = await found();
    const waiting = (await ask(id)).body.id;
    const both = await Promise.all([decide(waiting), decide(waiting, admin, "decline", "No")]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});
