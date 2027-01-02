import { randomUUID } from "node:crypto";
import { type claimScan, finishScan } from "@palouse/core";
import { schema } from "@palouse/db";
import type { Role } from "@palouse/schemas";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, client, db, join, newOrganization, ownerDb } from "./helpers.ts";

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
  org = (await newOrganization("Sensitive systems")).id;
  admin = await add("admin", "Ada");
  reviewer = await add("reviewer", "Rey");
  builder = await add("member", "Bo");
});

const uses = (name = "Payroll", classification = "confidential") => ({ name, classification });
const newApp = async (systems = [uses()], riskTier = "team"): Promise<string> => {
  const { status, body } = await builder.call("POST", "/apps", { name: `App ${randomUUID()}`, riskTier, systems });
  expect(status).toBe(201);
  return body.id;
};
const systemId = async (name = "Payroll"): Promise<string> =>
  (await admin.call("GET", "/systems")).body.find((s: { name: string }) => s.name === name)?.id;
const turn = async (needed = true, name = "Payroll", note = "Say which records it reads") =>
  expect((await admin.call("PUT", `/systems/${await systemId(name)}/approval`, { needed, note })).status).toBe(204);
const app = async (id: string, who = builder) => (await who.call("GET", `/apps/${id}`)).body;
const need = async (id: string, name = "Payroll") =>
  (await app(id)).systems.find((s: { name: string }) => s.name === name)?.approval;
const setSystems = (id: string, systems: object[], who = builder) => who.call("PATCH", `/apps/${id}`, { systems });
const ask = async (id: string, reason = "It pays people", who = builder, name = "Payroll") =>
  who.call("POST", `/apps/${id}/systems/${await systemId(name)}/approval`, { reason });
const decide = (id: string, who = reviewer, decision = "approve", note = "") =>
  who.call("POST", `/system-approvals/${id}/decisions`, { decision, note });
const withdraw = (id: string, who = reviewer, note = "") =>
  who.call("POST", `/system-approvals/${id}/withdraw`, { note });
const approved = async (id: string, name = "Payroll") => {
  const asked = await ask(id, "It pays people", builder, name);
  expect(asked.status).toBe(201);
  expect((await decide(asked.body.id)).status).toBe(200);
  return asked.body.id as string;
};
const news = async (who: Person) => (await who.call("GET", "/notifications")).body.notifications;
const log = async () => (await admin.call("GET", "/audit")).body;
/** A finished scan of a linked repo that saw these packages, without a scanner. */
async function scanSees(appId: string, names: string[], complete = true) {
  const code = { repoId: `r-${appId}`, fullName: "acme/app", branch: "main", folder: "", commit: "c0ffee" };
  const detected = {
    name: "x",
    description: "",
    builder: { value: "unknown" as const, evidence: [] },
    deployedUrl: null,
    systems: [],
  };
  await ownerDb
    .insert(schema.appSource)
    .values({ ...code, organizationId: org, appId, provider: "github", private: false, detected, readAt: new Date() })
    .onConflictDoNothing();
  const [row] = await ownerDb
    .insert(schema.scan)
    .values({
      ...code,
      organizationId: org,
      appId,
      status: "running",
      trigger: "manual",
      attempts: 1,
      leaseUntil: new Date(Date.now() + 600_000),
    })
    .returning({ id: schema.scan.id });
  const job = {
    id: row?.id ?? "",
    organizationId: org,
    appId,
    attempt: 1,
    checks: [],
    unsure: [],
  } as unknown as NonNullable<Awaited<ReturnType<typeof claimScan>>>;
  const list = names.map((name) => ({
    kind: "package" as const,
    name,
    path: "package.json",
    line: null,
    called: false,
  }));
  await finishScan(
    db,
    job,
    { commit: "c0ffee", files: 1 },
    {
      error: null,
      runs: [{ tool: "palouse", version: "1", ok: true, ms: 1, error: null, complete: true }],
      findings: [],
      notes: [],
      files: 1,
      seen: 1,
      skipped: [],
      vulnerabilityDataAt: null,
      signs: { list, complete },
      packages: null,
      source: null,
      review: null,
      standards: null,
      agentFiles: null,
    },
  );
}
async function scanned(appId: string) {
  const row = { trigger: "manual", status: "done", folder: "", uploadHash: randomUUID(), finishedAt: new Date() };
  await ownerDb.insert(schema.scan).values({ organizationId: org, appId, ...row } as never);
}
const evaluations = (appId: string) =>
  ownerDb.select().from(schema.policyEvaluation).where(eq(schema.policyEvaluation.appId, appId));

describe("a system that needs approval", () => {
  it("asks for a reason, and a yes from someone else", async () => {
    const id = await newApp();
    await scanned(id);
    expect(await need(id)).toBeNull();
    expect((await app(id)).status).toBe("passed");
    expect((await admin.call("GET", `/systems/${await systemId()}/approval`)).body).toEqual({ apps: 1 });
    await turn();
    expect(await need(id)).toEqual({ id: expect.any(String), state: "reason" });
    expect(await app(id)).toMatchObject({
      status: "blocked",
      release: {
        checks: expect.arrayContaining([expect.objectContaining({ check: "sensitive-systems", findings: 1 })]),
      },
    });
    expect((await news(builder))[0]).toMatchObject({ type: "system_approval_needed", detail: "Payroll" });

    const request = (await need(id)).id;
    // Without a reason there's nothing to approve.
    expect((await decide(request)).status).toBe(409);
    expect((await ask(id, " ")).status).toBe(400);
    expect((await ask(id, `Uses ghp_${"a".repeat(36)}`)).status).toBe(400);
    const { status, body } = await ask(id);
    expect(status).toBe(201);
    expect(body).toMatchObject({
      id: request,
      state: "waiting",
      reason: "It pays people",
      systemNote: "Say which records it reads",
      classification: "confidential",
      isYours: true,
      waitsForYou: false,
    });
    expect((await ask(id)).status).toBe(409);
    expect((await news(reviewer))[0]).toMatchObject({ type: "system_approval_requested", systemApprovalId: request });
    expect((await reviewer.call("GET", "/system-approvals")).body).toMatchObject([{ id: request, waitsForYou: true }]);
    expect((await app(id)).status).toBe("blocked");
    expect((await decide(request, builder)).status).toBe(403);

    expect((await decide(request, reviewer, "approve", "Read only")).body).toMatchObject({
      state: "approved",
      decision: { by: "Rey", note: "Read only", self: false },
    });
    expect((await app(id)).status).toBe("passed");
    expect((await news(builder))[0]).toMatchObject({ type: "system_approval_approved" });
    expect((await decide(request)).status).toBe(409);
    const actions = (await log()).map((e: { action: string }) => e.action);
    expect(actions.slice(0, 4)).toEqual([
      "system_approval.approved",
      "system_approval.requested",
      "system_approval.started",
      "system.updated",
    ]);
    expect(JSON.stringify(await log())).not.toMatch(/pays people|Read only|which records/);
    expect((await evaluations(id)).map((e) => [e.reason, e.outcome])).toEqual([
      ["system", "blocked"],
      ["system", "passed"],
    ]);
  });

  it("doesn't let anyone approve their own request, unless an admin allows it", async () => {
    await newApp();
    await turn();
    const own = (await reviewer.call("POST", "/apps", { name: "Rey's", riskTier: "team", systems: [uses()] })).body.id;
    const { body } = await ask(own, "Mine", reviewer);
    expect((await decide(body.id)).status).toBe(403);
    await admin.call("PATCH", "/organization", { selfApproval: true });
    expect((await decide(body.id)).body).toMatchObject({ state: "approved", decision: { self: true } });
    expect((await log())[0].after).toMatchObject({ ownRequest: true });
  });

  it("can be declined, also without a reason, and asked for again", async () => {
    const id = await newApp();
    await turn();
    const first = (await need(id)).id;
    expect((await decide(first, reviewer, "decline")).status).toBe(400);
    expect((await decide(first, reviewer, "decline", "Use the export")).body.state).toBe("declined");
    expect(await need(id)).toEqual({ id: first, state: "declined" });
    const again = (await ask(id, "The export is a day old")).body;
    expect(again).toMatchObject({ state: "waiting", earlier: [{ id: first, decision: { note: "Use the export" } }] });
    expect(again.id).not.toBe(first);
  });

  it("can be withdrawn at any time, with a reason", async () => {
    const id = await newApp();
    await scanned(id);
    await turn();
    const request = await approved(id);
    expect((await withdraw(request)).status).toBe(400);
    expect((await withdraw(request, builder, "x")).status).toBe(403);
    expect((await withdraw(request, reviewer, "It moved to the new one")).body).toMatchObject({
      state: "withdrawn",
      withdrawn: { by: "Rey", note: "It moved to the new one" },
      decision: { decision: "approve" },
    });
    expect((await app(id)).status).toBe("blocked");
    expect((await news(builder))[0]).toMatchObject({ type: "system_approval_withdrawn" });
    expect((await log())[0].action).toBe("system_approval.withdrawn");
    expect((await withdraw(request, reviewer, "x")).status).toBe(409);
    // Someone who asked can take it back while it waits.
    const next = (await ask(id)).body.id;
    expect((await withdraw(next, reviewer, "x")).status).toBe(403);
    expect((await withdraw(next, builder)).body.state).toBe("withdrawn");
  });

  it("asks again when the data gets more sensitive, and not when it gets less", async () => {
    const id = await newApp();
    await turn();
    await approved(id);
    await setSystems(id, [uses("Payroll", "internal")]);
    expect((await need(id)).state).toBe("approved");
    await setSystems(id, [uses("Payroll", "confidential")]);
    expect((await need(id)).state).toBe("approved");
    await setSystems(id, [uses("Payroll", "regulated")]);
    expect((await need(id)).state).toBe("reason");
    // One that waits is about what was asked, so a reviewer can't approve more than they read.
    const { body } = await ask(id);
    await setSystems(id, [uses("Payroll", "internal")]);
    expect((await need(id)).id).toBe(body.id);
    const second = await newApp([uses("Payroll", "internal")]);
    const waiting = (await ask(second)).body.id;
    await setSystems(second, [uses("Payroll", "regulated")]);
    expect((await decide(waiting)).status).toBe(409);
  });

  it("doesn't bring back an old approval when the system is taken off and added again", async () => {
    const id = await newApp();
    await turn();
    const old = await approved(id);
    expect((await setSystems(id, [])).status).toBe(200);
    expect((await reviewer.call("GET", `/system-approvals/${old}`)).body.state).toBe("ended");
    await setSystems(id, [uses()]);
    expect(await need(id)).toMatchObject({ state: "reason" });
    expect((await need(id)).id).not.toBe(old);
  });

  it("keeps answers while the switch is off", async () => {
    const id = await newApp();
    const other = await newApp();
    await turn();
    await approved(id);
    await turn(false);
    expect(await need(id)).toBeNull();
    // What was answered stays to look back on. Nobody has to do anything about the other one now.
    expect((await builder.call("GET", "/system-approvals")).body).toMatchObject([
      { app: { id }, state: "approved", canWithdraw: false },
    ]);
    await turn();
    expect((await need(id)).state).toBe("approved");
    expect((await need(other)).state).toBe("reason");
  });

  it("only lets admins turn it on, and never a token", async () => {
    await newApp();
    const path = `/systems/${await systemId()}/approval`;
    for (const who of [reviewer, builder]) {
      expect((await who.call("PUT", path, { needed: true })).status).toBe(403);
      expect((await who.call("GET", path)).status).toBe(403);
    }
    expect((await admin.call("PATCH", `/systems/${await systemId()}`, { needsApproval: true })).status).toBe(400);
  });

  it("asks for a recent sign-in when the app is business-critical", async () => {
    const id = await newApp([uses()], "business-critical");
    await turn();
    const { body } = await ask(id);
    await ownerDb
      .update(schema.session)
      .set({ createdAt: new Date(0), confirmedAt: new Date(0) })
      .where(eq(schema.session.userId, reviewer.id));
    expect((await decide(body.id)).status).toBe(403);
    expect((await decide(body.id, reviewer, "decline", "No")).status).toBe(200);
  });

  it("shows members only their own apps", async () => {
    const id = await newApp();
    await turn();
    const { body } = await ask(id);
    const other = await add("member", "Mo");
    expect((await other.call("GET", "/system-approvals")).body).toEqual([]);
    expect((await other.call("GET", `/system-approvals/${body.id}`)).status).toBe(404);
    expect((await ask(id, "x", other)).status).toBe(404);
    expect((await app(id, other)).systems[0].approval).toBeNull();
    // Whether a system needs approval is for everyone to know before they build.
    expect((await other.call("GET", "/systems")).body[0].approval).toEqual({
      needed: true,
      note: "Say which records it reads",
    });
  });
});

describe("what a scan finds", () => {
  const seen = async (id: string) => (await app(id)).seen.systems;

  it("asks before a person confirmed it, and needs a person to say how sensitive it is", async () => {
    await newApp([uses("Stripe")]);
    await turn(true, "Stripe");
    const id = await newApp([]);
    await scanSees(id, ["stripe"]);
    expect(await seen(id)).toMatchObject([{ name: "Stripe", approval: { state: "reason" } }]);
    expect((await app(id)).status).toBe("blocked");
    expect((await news(builder))[0]).toMatchObject({ type: "system_approval_needed" });
    expect((await ask(id, "x", builder, "Stripe")).status).toBe(409);
    const before = (await seen(id))[0].approval.id;
    await builder.call("POST", `/apps/${id}/seen-systems/add`, { key: "stripe", classification: "regulated" });
    expect(await need(id, "Stripe")).toEqual({ id: before, state: "reason" });
    await approved(id, "Stripe");
    // The next scan finds the same, and changes nothing.
    await scanSees(id, ["stripe"]);
    expect(await need(id, "Stripe")).toEqual({ id: before, state: "approved" });
    // It's still on the app when the code stops using it, until a person takes it off.
    await scanSees(id, []);
    expect(await need(id, "Stripe")).toEqual({ id: before, state: "approved" });
  });

  it("doesn't let its builder say that it isn't used", async () => {
    await newApp([uses("Stripe")]);
    const id = await newApp([]);
    await scanSees(id, ["stripe"]);
    const no = (who: Person) => who.call("POST", `/apps/${id}/seen-systems/dismiss`, { key: "stripe" });
    expect((await no(builder)).status).toBe(200);
    expect(await seen(id)).toEqual([]);
    // Turning it on asks about it again, and counts it.
    expect((await admin.call("GET", `/systems/${await systemId("Stripe")}/approval`)).body).toEqual({ apps: 2 });
    await turn(true, "Stripe");
    expect(await seen(id)).toMatchObject([{ name: "Stripe" }]);
    expect((await no(builder)).status).toBe(403);
    await builder.call("POST", `/apps/${id}/seen-systems/add`, { key: "stripe", classification: "internal" });
    expect((await setSystems(id, [])).status).toBe(403);
    expect(await need(id, "Stripe")).not.toBeNull();
    expect((await setSystems(id, [], reviewer)).status).toBe(200);
    expect(await seen(id)).toEqual([]);
  });
});

describe("combining two systems", () => {
  const combine = async (from: string, to: string) =>
    expect((await admin.call("PATCH", `/systems/${await systemId(from)}`, { name: to, combine: true })).status).toBe(
      200,
    );

  it("keeps the stricter setting, and asks apps that nobody approved", async () => {
    const had = await newApp([uses("Payroll")]);
    const without = await newApp([uses("Pay")]);
    const both = await newApp([uses("Payroll"), uses("Pay", "regulated")]);
    await turn();
    for (const id of [had, both]) await approved(id);
    await combine("Payroll", "Pay");
    expect((await admin.call("GET", "/systems")).body).toMatchObject([
      { name: "Pay", approval: { needed: true, note: "Say which records it reads" } },
    ]);
    expect((await need(had, "Pay")).state).toBe("approved");
    expect((await need(without, "Pay")).state).toBe("reason");
    // Only one of the two was approved for this app.
    expect((await need(both, "Pay")).state).toBe("reason");
  });

  it("keeps a yes when both had one", async () => {
    const id = await newApp([uses("Payroll"), uses("Pay", "regulated")]);
    await turn();
    await turn(true, "Pay", "");
    await approved(id);
    const kept = await approved(id, "Pay");
    await combine("Payroll", "Pay");
    expect(await need(id, "Pay")).toEqual({ id: kept, state: "approved" });
  });
});

it("the database refuses an approval that nobody gave", async () => {
  const id = await newApp();
  await turn();
  const mine = and(eq(schema.systemApproval.appId, id));
  await expect(ownerDb.update(schema.systemApproval).set({ state: "approved" }).where(mine)).rejects.toThrow();
});

it("a token sees that approval is needed, and can't give, ask for or end it", async () => {
  const id = await newApp();
  await turn();
  const { body: made } = await reviewer.call("POST", "/tokens", { name: "script", scope: "write" });
  const bearer = { authorization: `Bearer ${made.token}` };
  const call = client("", org);
  const token = (method: string, path: string, body?: object) => call(method, path, body, bearer);
  expect((await token("GET", `/apps/${id}`)).body.systems[0].approval).toMatchObject({ state: "reason" });
  expect((await token("GET", "/systems")).body[0].approval.needed).toBe(true);
  const request = (await ask(id)).body.id;
  for (const [method, path, body] of [
    ["POST", `/system-approvals/${request}/decisions`, { decision: "approve" }],
    ["POST", `/system-approvals/${request}/withdraw`, { note: "x" }],
    ["POST", `/apps/${id}/systems/${await systemId()}/approval`, { reason: "x" }],
    ["PUT", `/systems/${await systemId()}/approval`, { needed: false }],
  ] as const) {
    expect((await token(method, path, body)).status).toBe(403);
  }
  expect((await token("PATCH", `/apps/${id}`, { systems: [] })).status).toBe(200);
});
