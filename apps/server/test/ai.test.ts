import { aiRequestEmail } from "@palouse/core";
import { schema } from "@palouse/db";
import { assessRisk } from "@palouse/schemas";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.ts";
import { handlers } from "../src/jobs.ts";
import { aiRequestMail } from "../src/mail.ts";
import { type Client, db, githubClient, join, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let asker: Person;
let sam: Person;
let lee: Person;
const turn = (modules: object) => admin.call("PATCH", "/organization", { modules });
beforeEach(async () => {
  org = await newOrganization();
  [admin, asker, sam, lee] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "member", "Asker"),
    join(org.id, "member", "Sam"),
    join(org.id, "member", "Lee"),
  ]);
  await turn({ systems: true, ai: true });
});

const twoStep = (...people: Person[]) =>
  Promise.all(
    people.map((p) =>
      ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, p.email)),
    ),
  );
const memberId = async (who: Person) =>
  (await admin.call("GET", "/members")).body.find((m: { email: string }) => m.email === who.email).id as string;
/** People on the council need two-step sign-in, so this sets it up for them too. */
async function stage(name: string, people: Person[], more: object = {}) {
  await twoStep(...people);
  const memberIds = await Promise.all(people.map(memberId));
  const made = await admin.call("POST", "/ai/council/stages", { name, memberIds, ...more });
  expect(made.status).toBe(201);
  return made.body.id as string;
}
const news = async (who: Person) =>
  (await who.call("GET", "/notifications")).body.notifications.map((n: { type: string }) => n.type);
const stored = () =>
  ownerDb
    .select()
    .from(schema.auditEvent)
    .where(eq(schema.auditEvent.organizationId, org.id))
    .orderBy(schema.auditEvent.seq);
const jobs = () => ownerDb.select().from(schema.job).where(eq(schema.job.organizationId, org.id));
const token = async (who: Person, scope: string): Promise<Client> => {
  await twoStep(who);
  const { body } = await who.call("POST", "/tokens", { name: "x", scope });
  return (method, path, json) => who.call(method, path, json, { cookie: "", authorization: `Bearer ${body.token}` });
};

const LOW = {
  title: "Grammar helper",
  capability: "Suggest wording in drafts",
  businessCase: "Faster writing",
  trainsOnData: "no",
};
const HIGH = { ...LOW, title: "Hiring screener", capability: "Rank candidates", peopleDecisions: true };
const ask = async (who: Person, input: object = LOW) => {
  const sent = await who.call("POST", "/ai/requests", input);
  expect(sent.status).toBe(201);
  return sent.body;
};
const see = async (id: string, who = admin) => (await who.call("GET", `/ai/requests/${id}`)).body;
/** Decides on the request as it is now. */
const decide = async (who: Person, id: string, input: object) =>
  who.call("POST", `/ai/requests/${id}/decision`, { version: (await see(id, who)).version, ...input });
const approve = { decision: "approve" };

describe("the risk level", () => {
  const none = {
    personalData: false,
    confidentialData: false,
    writeAccess: false,
    autonomous: false,
    customerFacing: false,
    peopleDecisions: false,
    trainsOnData: "no" as const,
  };
  it.each([
    ["low", {}],
    ["low", { trainsOnData: "unknown" as const }],
    ["medium", { customerFacing: true }],
    ["medium", { personalData: true }],
    ["medium", { trainsOnData: "yes" as const }],
    ["medium", { writeAccess: true }],
    ["high", { writeAccess: true, autonomous: true }],
    ["high", { personalData: true, trainsOnData: "unknown" as const }],
    ["high", { confidentialData: true, trainsOnData: "yes" as const }],
    ["high", { peopleDecisions: true }],
  ])("is %s for %o", (level, answers) => {
    const found = assessRisk({ ...none, ...answers });
    expect(found.level).toBe(level);
    expect(found.reasons.length).toBeGreaterThan(0);
  });
});

describe("a request for an AI tool", () => {
  it("goes through the stages in order, waits for everyone where it has to, and lists the tool", async () => {
    await stage("Security", [sam]);
    await stage("Legal", [lee, admin], { rule: "all" });
    const { id } = await ask(asker, { ...LOW, vendor: "Wordsmith Labs", expectedUsers: 40, url: "https://w.example" });
    expect(await news(sam)).toEqual(["ai_request_received"]);
    expect(await news(lee)).toEqual([]);

    // Only the people in the stage that's deciding, and an admin isn't one unless they're in it.
    for (const who of [asker, lee, admin]) expect((await decide(who, id, approve)).status).toBe(403);
    const mine = async (who: Person) =>
      (await who.call("GET", "/ai/requests")).body.filter((r: { waitsForYou: boolean }) => r.waitsForYou).length;
    expect([await mine(sam), await mine(lee), await mine(admin)]).toEqual([1, 0, 0]);
    expect((await sam.call("GET", "/overview")).body.aiRequests).toEqual([{ id, name: "Grammar helper" }]);
    expect((await lee.call("GET", "/overview")).body.aiRequests).toEqual([]);

    expect((await decide(sam, id, approve)).status).toBe(200);
    expect(await news(lee)).toEqual(["ai_request_received"]);
    expect((await decide(lee, id, { ...approve, conditions: "No customer data" })).body.status).toBe("in_review");
    expect((await decide(lee, id, approve)).status).toBe(409);
    expect(await see(id, lee)).toMatchObject({ canDecide: false, youApproved: true, stage: "Legal" });
    const done = (await decide(admin, id, approve)).body;
    expect(done).toMatchObject({ status: "approved", conditions: "No customer data" });
    expect(await news(asker)).toEqual(["ai_request_approved"]);

    const system = (await asker.call("GET", `/systems/${done.result.id}`)).body;
    expect(system).toMatchObject({
      name: "Grammar helper",
      details: { vendorName: "Wordsmith Labs", category: "AI", lifecycle: "pilot", url: "https://w.example" },
    });
    const details = (await asker.call("GET", `/systems/${done.result.id}/ai`)).body;
    const nextYear = new Date();
    nextYear.setUTCFullYear(nextYear.getUTCFullYear() + 1);
    expect(details).toMatchObject({
      canEdit: false,
      profile: { riskLevel: "low", expectedUsers: 40, reviewDue: nextYear.toISOString().slice(0, 10) },
      capabilities: [
        { name: "Suggest wording in drafts", ruling: "restricted", notes: "No customer data", requestId: id },
      ],
      requests: [{ id }],
    });
    // Nothing anyone typed about the request is in the log.
    const log = (await stored()).filter((e) => e.entityType === "ai_request");
    expect(log.map((e) => e.action)).toEqual([
      "ai_request.submitted",
      ...Array(3).fill("ai_request.stage_approved"),
      "ai_request.approved",
    ]);
    expect(JSON.stringify(log)).not.toMatch(/Grammar|wording|Faster|customer|Wordsmith|Asker|Sam|Lee/);
    const shown = (await admin.call("GET", "/audit")).body;
    expect(shown.find((e: { action: string }) => e.action === "ai_request.approved")).toMatchObject({
      entityName: "Grammar helper",
      after: { system: "Grammar helper" },
    });
  });

  it("skips the stages meant for more risk", async () => {
    await stage("Triage", [sam]);
    await stage("Executive", [lee], { lowestRisk: "high" });
    const names = (r: { steps: { name: string }[] }) => r.steps.map((s) => s.name);
    expect(names(await ask(asker))).toEqual(["Triage"]);
    const high = await ask(asker, HIGH);
    expect(high.riskLevel).toBe("high");
    expect(names(high)).toEqual(["Triage", "Executive"]);
  });

  it("needs one admin when no stage applies, and nobody decides on their own unless they have to", async () => {
    const { id, steps } = await ask(asker);
    expect(steps).toMatchObject([{ name: "Admin approval", status: "active", reviewers: ["Ada"] }]);
    expect((await decide(asker, id, approve)).status).toBe(403);
    expect((await decide(admin, id, approve)).body.status).toBe("approved");

    // The only admin there is.
    const alone = await ask(admin, HIGH);
    expect(alone.canDecide).toBe(true);
    // With a second one, it's theirs.
    const second = await join(org.id, "admin", "Bo");
    expect(await see(alone.id)).toMatchObject({ canDecide: false, steps: [{ reviewers: ["Bo"] }] });
    expect((await decide(admin, alone.id, approve)).status).toBe(403);
    expect((await decide(second, alone.id, approve)).status).toBe(200);
  });

  it("says so when someone had to decide on their own", async () => {
    const { id } = await ask(admin);
    await decide(admin, id, approve);
    expect((await see(id)).events.at(-1)).toMatchObject({ type: "approved", own: true });
    const log = await stored();
    expect(log.find((e) => e.action === "ai_request.stage_approved")?.after).toMatchObject({ ownRequest: true });
  });

  it("goes to the admins when its stage has nobody else", async () => {
    await stage("Security", [sam]);
    const { id } = await ask(sam);
    expect(await see(id)).toMatchObject({ canDecide: true, steps: [{ name: "Security", reviewers: ["Ada"] }] });
    expect((await decide(sam, id, approve)).status).toBe(403);
    expect(await news(admin)).toEqual(["ai_request_received"]);

    // Someone leaves while it's their turn.
    const other = await ask(asker, HIGH);
    expect((await decide(admin, other.id, approve)).status).toBe(403);
    await admin.call("DELETE", `/members/${await memberId(sam)}`);
    expect((await decide(admin, other.id, approve)).status).toBe(200);
  });

  it("goes to the admins when its stage is deleted", async () => {
    const security = await stage("Security", [sam]);
    const { id } = await ask(asker);
    expect((await admin.call("DELETE", `/ai/council/stages/${security}`)).status).toBe(204);
    expect((await decide(sam, id, approve)).status).toBe(403);
    expect((await decide(admin, id, approve)).body.status).toBe("approved");
  });

  it("can't get stuck when the last person it waits for leaves", async () => {
    await stage("Legal", [sam, lee], { rule: "all" });
    const { id } = await ask(asker);
    await decide(sam, id, approve);
    expect((await decide(sam, id, approve)).status).toBe(409);
    await admin.call("DELETE", `/members/${await memberId(lee)}`);
    expect((await see(id, sam)).canDecide).toBe(true);
    expect((await decide(sam, id, approve)).body.status).toBe("approved");
  });

  it("keeps the stages it passed after a change, and plans the rest again", async () => {
    await stage("First", [sam]);
    await stage("Second", [lee]);
    await stage("Third", [admin], { lowestRisk: "high" });
    const { id } = await ask(asker);
    await decide(sam, id, { ...approve, conditions: "Drafts only" });
    expect((await decide(lee, id, { decision: "request_changes" })).status).toBe(400);
    expect((await decide(lee, id, { decision: "request_changes", comment: "  " })).status).toBe(400);
    expect((await decide(lee, id, { decision: "request_changes", comment: "Which data?" })).status).toBe(200);
    expect(await news(asker)).toEqual(["ai_request_changes"]);
    expect(await see(id, asker)).toMatchObject({ status: "changes_requested", canEdit: true, waitsForYou: true });
    expect((await decide(lee, id, approve)).status).toBe(409);

    const { version } = await see(id);
    const change = { ...LOW, dataDescription: "Public docs only", peopleDecisions: true, version };
    expect((await sam.call("PATCH", `/ai/requests/${id}`, change)).status).toBe(403);
    expect((await asker.call("PATCH", `/ai/requests/${id}`, { ...change, version: 1 })).status).toBe(409);
    const again = await asker.call("PATCH", `/ai/requests/${id}`, change);
    expect(again.body).toMatchObject({ status: "in_review", riskLevel: "high" });
    expect(again.body.steps.map((s: { name: string; status: string }) => [s.name, s.status])).toEqual([
      ["First", "approved"],
      ["Second", "active"],
      ["Third", "waiting"],
    ]);
    // Nobody can decide on what it said before.
    const old = { ...approve, version };
    expect((await lee.call("POST", `/ai/requests/${id}/decision`, old)).status).toBe(409);
    expect((await sam.call("POST", `/ai/requests/${id}/comments`, { comment: "Thanks" })).status).toBe(201);
    expect(await news(asker)).toEqual(["ai_request_comment", "ai_request_changes"]);
    await decide(lee, id, { decision: "reject", comment: "We have one already" });
    const { events, status } = await see(id);
    expect(status).toBe("rejected");
    expect(events.map((e: { type: string }) => e.type)).toEqual([
      "submitted",
      "approved",
      "changes_requested",
      "resubmitted",
      "comment",
      "rejected",
    ]);
    // The stage that was planned again still says what it was called.
    expect(events[2]).toMatchObject({ stage: "Second", comment: "Which data?", by: "Lee" });
    const log = JSON.stringify((await stored()).filter((e) => e.entityType === "ai_request"));
    expect(log).not.toMatch(/Which data|Public docs|Thanks|already|Drafts/);
    expect(log).toContain('"changed":["dataDescription"]');
  });

  it("keeps the conditions of the stages that passed, and drops those that a change undid", async () => {
    await stage("First", [sam]);
    await stage("Second", [lee, admin], { rule: "all" });
    const { id } = await ask(asker);
    await decide(sam, id, { ...approve, conditions: "Drafts only" });
    await decide(lee, id, { ...approve, conditions: "Undone" });
    await decide(admin, id, { decision: "request_changes", comment: "Why?" });
    await asker.call("PATCH", `/ai/requests/${id}`, { ...LOW, version: (await see(id)).version });
    // They have to look at it again.
    expect((await decide(lee, id, approve)).body.status).toBe("in_review");
    expect((await decide(admin, id, { ...approve, conditions: "No names" })).body).toMatchObject({
      status: "approved",
      conditions: "Drafts only\nNo names",
    });
  });

  it("needs someone to look again when a change leaves no stage", async () => {
    await stage("Executive", [sam], { lowestRisk: "high" });
    const { id } = await ask(asker, HIGH);
    await decide(sam, id, { decision: "request_changes", comment: "Leave people out of it" });
    const { version } = await see(id);
    const lower = await asker.call("PATCH", `/ai/requests/${id}`, { ...HIGH, peopleDecisions: false, version });
    expect(lower.body).toMatchObject({ riskLevel: "low", steps: [{ name: "Admin approval", status: "active" }] });
  });

  it("can be withdrawn by whoever asked or an admin", async () => {
    const [one, two] = [await ask(asker), await ask(asker, HIGH)];
    const withdraw = async (who: Person, id: string) =>
      who.call("POST", `/ai/requests/${id}/withdraw`, { version: (await see(id)).version });
    expect((await withdraw(sam, one.id)).status).toBe(403);
    expect((await withdraw(asker, one.id)).body).toMatchObject({ status: "withdrawn", canWithdraw: false });
    expect((await withdraw(asker, one.id)).status).toBe(409);
    expect((await decide(admin, one.id, approve)).status).toBe(409);
    expect((await withdraw(admin, two.id)).status).toBe(200);
  });

  it("is decided once, however many people answer", async () => {
    await stage("Security", [sam, lee, admin]);
    const { id, version } = await ask(asker);
    const tries = await Promise.all(
      [sam, lee, admin].map((w) => w.call("POST", `/ai/requests/${id}/decision`, { ...approve, version })),
    );
    expect(tries.map((t) => t.status).sort()).toEqual([200, 409, 409]);
    expect((await admin.call("GET", "/systems")).body).toHaveLength(1);
  });

  it("uses the system that's there, and never lowers its risk level", async () => {
    const { id: system } = (await admin.call("POST", "/systems", { name: "Work Chat", category: "Chat" })).body;
    await admin.call("PUT", `/systems/${system}/ai`, { riskLevel: "high", expectedUsers: 5, reviewDue: "2030-01-01" });
    expect((await asker.call("POST", "/ai/requests", { ...LOW, kind: "feature" })).status).toBe(400);
    const { id } = await ask(asker, { ...LOW, kind: "feature", systemId: system, expectedUsers: 99 });
    await decide(admin, id, approve);
    // The same name, written another way.
    const named = await ask(asker, { ...LOW, title: "workchat", capability: "Sum up threads" });
    await decide(admin, named.id, approve);
    expect((await admin.call("GET", "/systems")).body).toMatchObject([{ id: system, details: { category: "Chat" } }]);
    expect((await admin.call("GET", `/systems/${system}/ai`)).body).toMatchObject({
      profile: { riskLevel: "high", expectedUsers: 5, reviewDue: "2030-01-01", approvedAt: expect.any(String) },
      capabilities: [
        { name: "Suggest wording in drafts", ruling: "approved" },
        { name: "Sum up threads", ruling: "approved" },
      ],
    });
  });

  it("keeps its decision when the system goes, and can't be approved for one that's gone", async () => {
    const { id: system } = (await admin.call("POST", "/systems", { name: "Work Chat" })).body;
    const input = { ...LOW, kind: "agent", systemId: system };
    const [done, open] = [await ask(asker, input), await ask(asker, { ...input, title: "Second" })];
    await decide(admin, done.id, approve);
    expect((await admin.call("DELETE", `/systems/${system}`)).status).toBe(204);
    expect(await see(done.id)).toMatchObject({ status: "approved", system: null, result: null });
    expect((await decide(admin, open.id, approve)).status).toBe(409);
    expect((await see(open.id)).events).toHaveLength(1);
  });

  it("lets someone on the council who isn't an admin add the vendor", async () => {
    await stage("Security", [sam]);
    const { id } = await ask(asker, { ...LOW, vendor: "Brand New Labs" });
    expect((await decide(sam, id, approve)).body.status).toBe("approved");
    // Only that way.
    expect((await sam.call("POST", "/systems", { name: "X", vendorName: "Other Labs" })).status).toBe(403);
  });

  it("can be read by everyone, and not decided or changed with a token", async () => {
    await stage("Security", [sam]);
    const read = await token(lee, "read");
    const write = await token(sam, "write");
    const mine = await ask(asker);
    expect((await read("GET", "/ai/requests")).body).toHaveLength(1);
    expect((await read("GET", `/ai/requests/${mine.id}`)).body.canDecide).toBe(false);
    expect((await read("GET", "/search?q=grammar")).body).toMatchObject([{ type: "ai_request", id: mine.id }]);
    expect((await read("POST", "/ai/requests", LOW)).status).toBe(403);
    expect((await write("POST", "/ai/requests", HIGH)).status).toBe(201);
    for (const [method, path, json] of [
      ["POST", `/ai/requests/${mine.id}/decision`, { ...approve, version: 1 }],
      ["POST", `/ai/requests/${mine.id}/comments`, { comment: "x" }],
      ["POST", `/ai/requests/${mine.id}/withdraw`, { version: 1 }],
      ["PATCH", `/ai/requests/${mine.id}`, { ...LOW, version: 1 }],
      ["GET", "/ai/council"],
      ["POST", "/ai/council/stages", { name: "x" }],
    ] as const) {
      expect([method, path, (await write(method, path, json)).status]).toEqual([method, path, 403]);
    }
  });

  it("refuses passwords and keys, and has a limit on how many can wait", async () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    for (const field of ["businessCase", "capability", "dataDescription"]) {
      expect((await asker.call("POST", "/ai/requests", { ...LOW, [field]: key })).status).toBe(400);
    }
    const { id } = await ask(asker);
    expect((await asker.call("POST", `/ai/requests/${id}/comments`, { comment: key })).status).toBe(400);
    expect((await decide(admin, id, { ...approve, conditions: key })).status).toBe(400);
    const { requestedBy = "" } =
      (await ownerDb.select().from(schema.aiRequest).where(eq(schema.aiRequest.id, id)))[0] ?? {};
    const row = { organizationId: org.id, title: "x", requestedBy, capability: "x", businessCase: "x" };
    await ownerDb
      .insert(schema.aiRequest)
      .values(Array.from({ length: 49 }, () => ({ ...row, riskLevel: "low" as const })));
    expect((await asker.call("POST", "/ai/requests", LOW)).status).toBe(409);
  });

  it("keeps a history that Palouse itself can't rewrite", async () => {
    const { id } = await ask(asker);
    const mine = eq(schema.aiRequestEvent.requestId, id);
    const { withScope } = await import("@palouse/db");
    const run = (go: Parameters<typeof withScope>[2]) => withScope(db, { organizationId: org.id }, go as never);
    await expect(run((tx) => tx.update(schema.aiRequestEvent).set({ comment: "x" }).where(mine))).rejects.toThrow();
    await expect(run((tx) => tx.delete(schema.aiRequestEvent).where(mine))).rejects.toThrow();
    await expect(run((tx) => tx.delete(schema.aiRequest).where(eq(schema.aiRequest.id, id)))).rejects.toThrow();
  });

  it("emails say only that something is waiting", async () => {
    await stage("Security", [sam]);
    const { id } = await ask(asker);
    const [job] = await jobs();
    expect(job?.type).toBe("ai_request_email");
    const { notificationId = "" } = (job?.payload ?? {}) as { notificationId?: string };
    const about = await aiRequestEmail(db, org.id, notificationId);
    if (!about) throw new Error("Nothing to send");
    expect(about).toMatchObject({ to: sam.email, type: "ai_request_received", organization: "Test Org" });
    const mail = aiRequestMail({ ...about, url: `https://palouse.example${about.path}` });
    expect(mail.text).toContain(`/requests/ai/${id}`);
    expect(JSON.stringify(mail)).not.toMatch(/Grammar|wording|Faster|Asker|Security/);
    // Another organization's worker can't read it.
    expect(await aiRequestEmail(db, (await newOrganization()).id, notificationId)).toBeNull();

    await decide(sam, id, { decision: "reject", comment: "Secret reason" });
    // There's nothing to say to the council once it's decided.
    expect(await aiRequestEmail(db, org.id, notificationId)).toBeNull();
    const last = (await jobs()).find((j) => j.id !== job?.id);
    const { notificationId: answer = "" } = (last?.payload ?? {}) as { notificationId?: string };
    const sent = await aiRequestEmail(db, org.id, answer);
    expect(sent).toMatchObject({ to: asker.email, type: "ai_request_rejected" });
    const run = handlers(db, config, githubClient).ai_request_email;
    await expect(run?.({ ...job, payload: { notificationId } } as never, {} as never)).resolves.toBeUndefined();
    // Nor while the module is off.
    await turn({ ai: false });
    expect(await aiRequestEmail(db, org.id, answer)).toBeNull();
    expect(await news(asker)).toEqual([]);
  });
});

describe("the AI council", () => {
  it("is changed only by admins with a recent code, and everyone can see it", async () => {
    for (const who of [asker, sam]) {
      expect((await who.call("POST", "/ai/council/stages", { name: "Mine" })).status).toBe(403);
    }
    const [one, two] = [await stage("One", [sam]), await stage("Two", [])];
    expect((await admin.call("PUT", "/ai/council/order", { ids: [two] })).status).toBe(409);
    expect((await admin.call("PUT", "/ai/council/order", { ids: [two, two] })).status).toBe(409);
    expect((await admin.call("PUT", "/ai/council/order", { ids: [two, one] })).status).toBe(204);
    expect((await asker.call("GET", "/ai/council")).body).toMatchObject([
      { name: "Two", members: [] },
      { name: "One", rule: "any", lowestRisk: "low", members: [{ name: "Sam" }] },
    ]);
    const change = { name: "First", rule: "all", memberIds: [await memberId(lee)] };
    expect((await admin.call("PATCH", `/ai/council/stages/${one}`, change)).status).toBe(200);
    expect((await admin.call("GET", "/ai/council")).body[1]).toMatchObject({
      name: "First",
      members: [{ name: "Lee" }],
    });

    const log = (await stored()).filter((e) => e.action.startsWith("ai_stage") || e.action.startsWith("ai_council"));
    expect(log.map((e) => e.action)).toEqual([
      "ai_stage.created",
      "ai_stage.created",
      "ai_council.reordered",
      "ai_stage.updated",
    ]);
    expect(JSON.stringify(log)).not.toMatch(/Sam|Lee|First/);
    const [shown] = (await admin.call("GET", "/audit")).body;
    expect(shown).toMatchObject({ entityName: "First", before: { members: ["Sam"] }, after: { members: ["Lee"] } });

    // An open laptop isn't enough.
    const [ada] = await ownerDb.select().from(schema.user).where(eq(schema.user.email, admin.email));
    const hourAgo = new Date(Date.now() - 3_600_000);
    await ownerDb
      .update(schema.session)
      .set({ createdAt: hourAgo, confirmedAt: hourAgo })
      .where(eq(schema.session.userId, ada?.id ?? ""));
    expect((await admin.call("POST", "/ai/council/stages", { name: "Late" })).status).toBe(403);
    expect((await admin.call("DELETE", `/ai/council/stages/${one}`)).status).toBe(403);
  });

  it("needs two-step sign-in from its members, while AI governance is on", async () => {
    const seat = async () => (await sam.call("GET", "/me")).body.organizations[0].onCouncil;
    expect(await seat()).toBe(false);
    const memberIds = [await memberId(sam)];
    await admin.call("POST", "/ai/council/stages", { name: "Security", memberIds });
    expect(await seat()).toBe(true);
    expect((await sam.call("GET", "/systems")).status).toBe(403);
    expect((await lee.call("GET", "/systems")).status).toBe(200);
    await twoStep(sam);
    expect((await sam.call("GET", "/systems")).status).toBe(200);
    await turn({ ai: false });
    expect(await seat()).toBe(false);
  });

  it("only has people from its own organization, and loses them when they leave", async () => {
    const outsider = await join((await newOrganization()).id, "admin");
    const theirs = (await outsider.call("GET", "/members")).body[0].id;
    expect((await admin.call("POST", "/ai/council/stages", { name: "X", memberIds: [theirs] })).status).toBe(400);
    expect((await admin.call("GET", "/ai/council")).body).toEqual([]);
    await stage("Security", [sam, lee]);
    await admin.call("DELETE", `/members/${await memberId(sam)}`);
    expect((await admin.call("GET", "/ai/council")).body[0].members).toMatchObject([{ name: "Lee" }]);
  });
});

describe("the list of AI tools", () => {
  let tool: string;
  let sales: string;
  beforeEach(async () => {
    tool = (await admin.call("POST", "/systems", { name: "Work Chat" })).body.id;
    sales = (await admin.call("POST", "/teams", { name: "Sales" })).body.id;
    await admin.call("POST", "/teams", { name: "Finance" });
  });
  const list = async () => (await asker.call("GET", "/ai/tools")).body;

  it("keeps what a tool may be used for, how much it's used, and which teams have it", async () => {
    const usage = (day: string, activeUsers: number) => ({ day, activeUsers, licensedSeats: 100 });
    expect((await admin.call("POST", `/systems/${tool}/ai/usage`, usage("2026-11-01", 5))).status).toBe(400);
    expect((await list()).tools).toEqual([]);
    const profile = { riskLevel: "medium", expectedUsers: 200, notes: "Private words", reviewDue: "2020-01-01" };
    expect((await sam.call("PUT", `/systems/${tool}/ai`, profile)).status).toBe(403);
    expect((await admin.call("PUT", `/systems/${tool}/ai`, profile)).status).toBe(200);
    const add = (who: Person, json: object) => who.call("POST", `/systems/${tool}/ai/capabilities`, json);
    await add(admin, { name: "Chat in meetings" });
    const { body } = await add(admin, { name: "Agents that change records", ruling: "prohibited" });

    // Its owner can, and so can the council. Nobody else.
    const people = (await admin.call("GET", "/people")).body;
    const personId = people.find((p: { email: string }) => p.email === sam.email).id;
    await admin.call("POST", `/systems/${tool}/owners`, { personId, kind: "business" });
    await stage("Security", [lee]);
    const roll = (who: Person, status: string) => who.call("PUT", `/systems/${tool}/ai/rollouts/${sales}`, { status });
    expect((await asker.call("POST", `/systems/${tool}/ai/usage`, usage("2026-10-01", 1))).status).toBe(403);
    expect((await roll(asker, "adopted")).status).toBe(403);
    expect((await add(asker, { name: "x" })).status).toBe(403);
    for (const [who, day, n] of [
      [sam, "2026-10-01", 20],
      [lee, "2026-11-01", 50],
      [sam, "2026-11-01", 60],
    ] as const) {
      expect((await who.call("POST", `/systems/${tool}/ai/usage`, usage(day, n))).status).toBe(201);
    }
    await roll(sam, "piloting");
    expect((await roll(sam, "adopted")).status).toBe(200);

    expect(await list()).toMatchObject({
      tools: [
        {
          id: tool,
          name: "Work Chat",
          overdue: true,
          adoption: 0.6,
          capabilities: { approved: 1, restricted: 0, prohibited: 1 },
          teams: { adopted: 1, piloting: 0 },
          usage: { day: "2026-11-01", activeUsers: 60, licensedSeats: 100 },
        },
      ],
      summary: { capabilities: 1, openRequests: 0, daysToDecide: null, adoption: 0.6, overdue: 1 },
    });
    const details = (await asker.call("GET", `/systems/${tool}/ai`)).body;
    expect(details.usage).toMatchObject([{ activeUsers: 60 }, { activeUsers: 20 }]);
    expect(details.rollouts).toMatchObject([
      { team: { name: "Finance" }, status: "not_started", adoptedAt: null },
      { team: { name: "Sales" }, status: "adopted", adoptedAt: expect.any(String) },
    ]);

    const [first] = body.capabilities;
    const path = `/systems/${tool}/ai/capabilities/${first.id}`;
    expect((await asker.call("PATCH", path, { ruling: "approved" })).status).toBe(403);
    expect((await sam.call("PATCH", path, { ruling: "restricted", notes: "Ask first" })).status).toBe(200);
    expect((await sam.call("DELETE", path)).status).toBe(204);
    expect((await sam.call("DELETE", path)).status).toBe(404);
    expect((await sam.call("DELETE", `/systems/${tool}/ai/usage/${details.usage[0].id}`)).status).toBe(204);
    expect((await list()).tools[0].adoption).toBe(0.2);

    const log = (await stored()).filter((e) => e.action.startsWith("ai_tool"));
    expect(log.map((e) => e.action.slice(8))).toEqual([
      "added",
      ...["capability_added", "capability_added", "usage_recorded", "usage_recorded", "usage_recorded"],
      ...["rollout_changed", "rollout_changed", "capability_updated", "capability_removed", "usage_removed"],
    ]);
    expect(JSON.stringify(log)).not.toMatch(/Private|meetings|records|Ask first/);

    // Taking it off the list and putting it back keeps the rest.
    expect((await sam.call("DELETE", `/systems/${tool}/ai`)).status).toBe(204);
    expect((await asker.call("GET", `/systems/${tool}/ai`)).body).toMatchObject({ profile: null, capabilities: [] });
    expect((await list()).tools).toEqual([]);
    await sam.call("PUT", `/systems/${tool}/ai`, {});
    expect((await asker.call("GET", `/systems/${tool}/ai`)).body.capabilities).toHaveLength(1);
  });

  it("lets a token record usage, for someone who may", async () => {
    await admin.call("PUT", `/systems/${tool}/ai`, {});
    const usage = { day: "2026-11-01", activeUsers: 3 };
    const send = async (who: Person, scope: string) =>
      (await (await token(who, scope))("POST", `/systems/${tool}/ai/usage`, usage)).status;
    expect(await send(admin, "write")).toBe(201);
    expect(await send(asker, "write")).toBe(403);
    expect(await send(sam, "read")).toBe(403);
    const write = await token(admin, "write");
    expect((await write("PUT", `/systems/${tool}/ai`, {})).status).toBe(403);
    expect((await write("PUT", `/systems/${tool}/ai/rollouts/${sales}`, { status: "adopted" })).status).toBe(403);
    expect((await write("GET", "/ai/tools")).body.tools).toHaveLength(1);
  });

  it("comes along when two systems are combined, and careful answers win", async () => {
    const twin = (await admin.call("POST", "/systems", { name: "Work Chat Pro" })).body.id;
    const { id } = await ask(asker, { ...LOW, kind: "feature", systemId: twin });
    await admin.call("PUT", `/systems/${tool}/ai`, { riskLevel: "low", reviewDue: "2030-05-01", conditions: "One" });
    const other = { riskLevel: "high", reviewDue: "2029-05-01", conditions: "Two", expectedUsers: 7 };
    await admin.call("PUT", `/systems/${twin}/ai`, other);
    for (const [on, n] of [
      [tool, 1],
      [twin, 2],
    ] as const) {
      await admin.call("POST", `/systems/${on}/ai/usage`, { day: "2026-11-01", activeUsers: n });
      await admin.call("POST", `/systems/${on}/ai/capabilities`, { name: `Use ${n}` });
    }
    await admin.call("POST", `/systems/${twin}/ai/usage`, { day: "2026-10-01", activeUsers: 9 });
    await admin.call("PUT", `/systems/${twin}/ai/rollouts/${sales}`, { status: "adopted" });
    const done = await admin.call("PATCH", `/systems/${twin}`, { name: "Work Chat", combine: true });
    expect(done.status).toBe(200);
    const details = (await admin.call("GET", `/systems/${tool}/ai`)).body;
    expect(details).toMatchObject({
      profile: { riskLevel: "high", reviewDue: "2029-05-01", conditions: "One\nTwo", expectedUsers: 7 },
      capabilities: [{ name: "Use 1" }, { name: "Use 2" }],
      usage: [{ activeUsers: 1 }, { activeUsers: 9 }],
      requests: [{ id, system: { id: tool } }],
    });
    expect(details.rollouts[1].status).toBe("adopted");
  });

  it("loses a team that's deleted, and goes when its system does", async () => {
    await admin.call("PUT", `/systems/${tool}/ai`, {});
    await admin.call("PUT", `/systems/${tool}/ai/rollouts/${sales}`, { status: "adopted" });
    await admin.call("POST", `/systems/${tool}/ai/usage`, { day: "2026-11-01", activeUsers: 1 });
    const { id } = await ask(asker, { ...LOW, teamId: sales });
    expect((await admin.call("DELETE", `/teams/${sales}`)).status).toBe(204);
    expect((await see(id)).team).toBeNull();
    expect((await list()).tools[0].teams).toEqual({ adopted: 0, piloting: 0 });
    expect((await admin.call("DELETE", `/systems/${tool}`)).status).toBe(204);
    const left = await ownerDb
      .select()
      .from(schema.aiUsage)
      .where(and(eq(schema.aiUsage.organizationId, org.id), eq(schema.aiUsage.systemId, tool)));
    expect(left).toEqual([]);
  });

  it("goes out to a spreadsheet and comes back", async () => {
    const send = (csv: string, apply = false) => admin.call("POST", "/import/ai-inventory", { csv, apply });
    const file =
      'System,Risk level,Review due,Expected users,Conditions\nwork chat,Low,2027-03-31,"1,200",Drafts only\nNope,High,,,\nWork Chat,Extreme,,,\nWork Chat,,soon,,\nWork Chat,,,many,\n';
    const preview = await send(file);
    expect(preview.body.rows.map((r: { action: string }) => r.action)).toEqual(["create", ...Array(4).fill("error")]);
    expect(preview.body.rows[1].error).toMatch(/no system called "Nope"/);
    expect((await list()).tools).toEqual([]);
    expect((await send("Risk level\nLow")).body.message ?? "").toBeDefined();
    expect((await send(file.split("\n").slice(0, 2).join("\n"), true)).body.applied).toBe(true);
    // Blank cells leave what's there alone.
    const again = await send("Tool,Risk level,Conditions\nWork Chat,Medium,\n", true);
    expect(again.body.rows).toMatchObject([{ action: "update", changes: ["Risk level"] }]);
    expect((await send("Tool,Risk level\nWork Chat,Medium\n")).body.rows[0].action).toBe("unchanged");
    expect((await admin.call("GET", `/systems/${tool}/ai`)).body.profile).toMatchObject({
      riskLevel: "medium",
      reviewDue: "2027-03-31",
      expectedUsers: 1200,
      conditions: "Drafts only",
    });
  });
});
