import { randomUUID } from "node:crypto";
import { schema } from "@palouse/db";
import { DEFAULT_POLICY, policySchema } from "@palouse/policy";
import type { Role } from "@palouse/schemas";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, join, newOrganization, ownerDb } from "./helpers.ts";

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
  org = (await newOrganization("Approvals")).id;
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
const ask = (appId: string, scanId: string, who = builder, note = "Adds partial payments") =>
  who.call("POST", `/apps/${appId}/approvals`, { scanId, note });
const decide = (id: string, who = reviewer, decision = "approve", note = "") =>
  who.call("POST", `/approvals/${id}/decisions`, { decision, note });
const statusOf = async (appId: string) => (await builder.call("GET", `/apps/${appId}`)).body.status;
const stateOf = async (id: string) => (await builder.call("GET", `/approvals/${id}`)).body.state;
const news = async (who: Person) => (await who.call("GET", "/notifications")).body.notifications;
const log = async () => (await admin.call("GET", "/audit")).body;
const asked = async (riskTier?: string) => {
  const app = await newApp(riskTier);
  const code = randomUUID();
  const scan = await scanned(app, code);
  const { status, body } = await ask(app, scan);
  expect(status).toBe(201);
  return { app, code, scan, id: body.id as string };
};
const found = (appId: string, scanId: string, more: Partial<typeof schema.finding.$inferInsert> = {}) =>
  ownerDb.insert(schema.finding).values({
    organizationId: org,
    appId,
    fingerprint: randomUUID(),
    category: "code",
    severity: "high",
    confidence: "high",
    ruleId: "r",
    title: "t",
    message: "m",
    path: "a.ts",
    tools: ["opengrep"],
    state: "open",
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastScanId: scanId,
    ...more,
  });
const publish = async (approval: Record<string, unknown>) => {
  const rules = policySchema.parse(structuredClone(DEFAULT_POLICY));
  rules.tiers["business-critical"].approval = { required: true, count: 1, expires_after: "90d", ...approval };
  const version = 1;
  await ownerDb
    .insert(schema.policyVersion)
    .values({ organizationId: org, version, rules, yaml: "", publishedBy: admin.id, publishedAt: new Date() });
  await ownerDb.insert(schema.policy).values({ organizationId: org, version });
};

describe("approving a release", () => {
  it("makes the app approved, tells the people involved and is audited", async () => {
    const { app, id, code } = await asked();
    expect(await statusOf(app)).toBe("needs_review");
    expect((await builder.call("GET", `/apps/${app}`)).body.approval).toMatchObject({ id, state: "waiting" });
    expect((await news(reviewer))[0]).toMatchObject({ type: "release_requested", approvalId: id });
    expect((await news(admin))[0]).toMatchObject({ type: "release_requested" });
    const queue = (await reviewer.call("GET", "/approvals")).body;
    expect(queue).toMatchObject([{ id, waitsForYou: true, isYours: false, state: "waiting", requestedBy: "Bo" }]);

    const { status, body } = await decide(id, reviewer, "approve", "Looks good");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      state: "approved",
      waitsForYou: false,
      release: { outcome: "approved" },
      decisions: [{ by: "Rey", decision: "approve", note: "Looks good", self: false }],
    });
    expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    expect(await statusOf(app)).toBe("approved");
    expect((await news(builder))[0]).toMatchObject({ type: "release_approved", approvalId: id });
    const [entry] = await log();
    expect(entry).toMatchObject({
      action: "release.approved",
      entityId: app,
      after: { approvalId: id, code, approvals: 1, needed: 1, recentSignIn: true },
    });
    // What people wrote stays out of a log that nobody can change.
    expect(JSON.stringify(await log())).not.toMatch(/Looks good|partial payments/);
    const [kept] = await ownerDb
      .select()
      .from(schema.policyEvaluation)
      .where(eq(schema.policyEvaluation.appId, app))
      .orderBy(desc(schema.policyEvaluation.at))
      .limit(1);
    expect(kept).toMatchObject({ reason: "approval", outcome: "approved", facts: { approvals: 1 } });
  });

  it("only counts for the code that was asked about", async () => {
    const { app, id, code } = await asked();
    await scanned(app);
    expect(await stateOf(id)).toBe("outdated");
    expect((await decide(id)).status).toBe(409);

    // The same code again, and then new code after the approval.
    await scanned(app, code);
    expect(await stateOf(id)).toBe("waiting");
    expect((await decide(id)).status).toBe(200);
    expect(await statusOf(app)).toBe("approved");
    const next = await scanned(app);
    expect(await statusOf(app)).toBe("needs_review");
    expect(await stateOf(id)).toBe("outdated");
    const again = (await ask(app, next)).body;
    expect(again.previous).toMatchObject({ code, found: 0 });
  });

  it("ends when it runs out", async () => {
    const { app, id } = await asked();
    await decide(id);
    await ownerDb
      .update(schema.approvalRequest)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(schema.approvalRequest.id, id));
    expect(await stateOf(id)).toBe("expired");
    expect(await statusOf(app)).toBe("needs_review");
  });

  it("doesn't carry over to another risk tier", async () => {
    await publish({});
    const { app, id } = await asked();
    await decide(id);
    await reviewer.call("PATCH", `/apps/${app}`, { riskTier: "team" });
    expect(await stateOf(id)).toBe("outdated");
    expect(await statusOf(app)).toBe("passed");
  });

  it("never gets past what blocks the app", async () => {
    const app = await newApp();
    const scan = await scanned(app);
    await found(app, scan);
    expect(await ask(app, scan)).toMatchObject({ status: 409, body: { error: expect.stringContaining("block") } });

    const other = await asked();
    await found(other.app, other.scan);
    expect((await decide(other.id)).status).toBe(409);
    expect(await statusOf(other.app)).toBe("blocked");
    // Also when the problem turns up after the approval.
    const third = await asked();
    await decide(third.id);
    await found(third.app, third.scan);
    expect(await statusOf(third.app)).toBe("blocked");
  });

  it("refuses a key that someone pastes into a note", async () => {
    const app = await newApp();
    const scan = await scanned(app);
    const pasted = `Use ghp_${"a".repeat(36)}`;
    expect((await ask(app, scan, builder, pasted)).status).toBe(400);
    const { id } = (await ask(app, scan)).body;
    expect((await decide(id, reviewer, "approve", pasted)).status).toBe(400);
    expect(await stateOf(id)).toBe("waiting");
  });

  it("isn't for code whose scan failed, or that nobody has to approve", async () => {
    const app = await newApp();
    const failed = await scanned(app, randomUUID(), { status: "failed" });
    expect((await ask(app, failed)).status).toBe(409);
    const team = await newApp("team");
    expect((await ask(team, await scanned(team))).status).toBe(409);
    // A check of the live address isn't code.
    const address = await scanned(app, randomUUID(), { kind: "url", uploadHash: null, url: "https://x.example" });
    expect((await ask(app, address)).status).toBe(409);
  });
});

describe("who can approve", () => {
  it("isn't whoever asked, unless an admin allows it, and then the log says so", async () => {
    const app = await newApp();
    const scan = await scanned(app);
    const { id } = (await ask(app, scan, admin)).body;
    expect((await admin.call("GET", `/approvals/${id}`)).body).toMatchObject({ waitsForYou: false, cannot: "yours" });
    expect((await decide(id, admin)).status).toBe(403);
    expect((await decide(id, admin, "decline", "No")).status).toBe(403);

    expect((await reviewer.call("PATCH", "/organization", { selfApproval: true })).status).toBe(403);
    expect((await admin.call("PATCH", "/organization", { selfApproval: true })).status).toBe(204);
    expect((await log())[0]).toMatchObject({
      action: "organization.self_approval_changed",
      before: { selfApproval: false },
      after: { selfApproval: true },
    });
    const { status, body } = await decide(id, admin);
    expect(status).toBe(200);
    expect(body.decisions).toMatchObject([{ self: true }]);
    expect((await log())[0]).toMatchObject({ action: "release.approved", after: { ownRequest: true } });
  });

  it("isn't a member, not even the app's owner", async () => {
    const { id } = await asked();
    expect((await decide(id, builder)).status).toBe(403);
    const other = await add("member", "Other");
    expect((await other.call("GET", `/approvals/${id}`)).status).toBe(404);
    expect((await other.call("GET", "/approvals")).body).toEqual([]);
    expect((await decide(id, other)).status).toBe(403);
  });

  it("says so when nobody else could", async () => {
    const { id } = await asked();
    expect((await builder.call("GET", `/approvals/${id}`)).body.alone).toBe(false);
    await ownerDb
      .update(schema.member)
      .set({ role: "member" })
      .where(and(eq(schema.member.organizationId, org), eq(schema.member.userId, reviewer.id)));
    const app = await newApp();
    const mine = (await ask(app, await scanned(app), admin)).body;
    expect(mine.alone).toBe(true);
  });

  it("needs a recent sign-in for a business-critical app, for reviewers and admins", async () => {
    const { id } = await asked();
    const hourAgo = new Date(Date.now() - 3_600_000);
    for (const who of [reviewer, admin]) {
      await ownerDb
        .update(schema.session)
        .set({ createdAt: hourAgo, confirmedAt: hourAgo })
        .where(eq(schema.session.userId, who.id));
      expect(await decide(id, who)).toMatchObject({ status: 403, body: { code: "confirm" } });
    }
    expect(await stateOf(id)).toBe("waiting");
    // Saying no is always safe.
    expect((await decide(id, reviewer, "decline", "Not yet")).status).toBe(200);
  });

  it("isn't an API token, and a token can't ask or look either", async () => {
    const { app, scan, id } = await asked();
    const { body } = await admin.call("POST", "/tokens", { name: "CI", scope: "write" });
    const { client } = await import("./helpers.ts");
    const bearer = { authorization: `Bearer ${body.token}` };
    const token = client("", org);
    expect(body.token).toBeTruthy();
    for (const [method, path, json] of [
      ["GET", "/approvals", undefined],
      ["GET", `/approvals/${id}`, undefined],
      ["POST", `/apps/${app}/approvals`, { scanId: scan }],
      ["POST", `/approvals/${id}/decisions`, { decision: "approve" }],
      ["POST", `/approvals/${id}/withdraw`, undefined],
    ] as const) {
      expect([path, (await token(method, path, json, bearer)).status]).toEqual([path, 403]);
    }
    expect(await stateOf(id)).toBe("waiting");
  });
});

describe("deciding", () => {
  it("counts each reviewer once, and waits for as many as the rules want", async () => {
    await publish({ count: 2 });
    const { app, id } = await asked();
    expect((await decide(id)).body).toMatchObject({ state: "waiting", cannot: "decided", waitsForYou: false });
    expect((await decide(id)).status).toBe(409);
    expect(await statusOf(app)).toBe("needs_review");
    expect((await decide(id, admin)).body.state).toBe("approved");
    expect(await statusOf(app)).toBe("approved");
  });

  it("can't end mixed when two reviewers answer at once", async () => {
    const { app, id } = await asked();
    const answers = await Promise.all([decide(id), decide(id, admin, "decline", "No")]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const { state, decisions } = (await builder.call("GET", `/approvals/${id}`)).body;
    expect(decisions).toHaveLength(1);
    expect(state).toBe(decisions[0].decision === "approve" ? "approved" : "declined");
    expect(await statusOf(app)).toBe(state === "approved" ? "approved" : "needs_review");
  });

  it("needs a reason to decline, and then they can ask again", async () => {
    const { app, scan, id } = await asked();
    expect((await decide(id, reviewer, "decline", "  ")).status).toBe(400);
    expect((await decide(id, reviewer, "decline", "Fix the totals")).body.state).toBe("declined");
    expect(await statusOf(app)).toBe("needs_review");
    expect((await news(builder))[0]).toMatchObject({ type: "release_declined" });
    expect((await decide(id, admin)).status).toBe(409);
    expect((await ask(app, scan)).status).toBe(201);
  });

  it("takes one request at a time for the same code, and it can be withdrawn", async () => {
    const { app, scan, code, id } = await asked();
    expect((await ask(app, scan)).status).toBe(409);
    // A new scan of the same code doesn't open a second one either.
    const rescan = await scanned(app, code);
    expect((await ask(app, rescan)).status).toBe(409);
    const both = await asked().then(({ app: a }) => a);
    const fresh = await scanned(both);
    const twice = await Promise.all([ask(both, fresh), ask(both, fresh, admin)]);
    expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);

    expect((await reviewer.call("POST", `/approvals/${id}/withdraw`)).status).toBe(404);
    expect((await builder.call("POST", `/approvals/${id}/withdraw`)).body.state).toBe("withdrawn");
    expect((await decide(id)).status).toBe(409);
    expect((await ask(app, rescan)).status).toBe(201);
  });

  it("covers a pull request on its own", async () => {
    const app = await newApp();
    const main = await scanned(app);
    const pull = await scanned(app, "", {
      kind: "pull",
      trigger: "pull_request",
      pull: 7,
      uploadHash: null,
      repoId: "101",
      fullName: "ridgeline/x",
      branch: "main",
      commit: "abc1234",
    });
    // Not linked to that repo, so there's nothing to release from it.
    expect((await ask(app, pull)).status).toBe(409);
    await ownerDb.insert(schema.appSource).values({
      organizationId: org,
      appId: app,
      provider: "github",
      repoId: "101",
      fullName: "ridgeline/x",
      private: true,
      branch: "main",
      folder: "",
      commit: "c0ffee",
      detected: {
        name: "x",
        description: "",
        builder: { value: "unknown", evidence: [] },
        deployedUrl: null,
        systems: [],
      },
      readAt: new Date(),
    });
    // The rules haven't said anything about it yet.
    expect((await ask(app, pull)).status).toBe(409);
    const { tiers, settings } = policySchema.parse(DEFAULT_POLICY);
    const at = new Date(Date.now() - 1_000);
    await ownerDb.insert(schema.policyEvaluation).values({
      organizationId: org,
      appId: app,
      scanId: pull,
      reason: "pull_request",
      rules: { tier: tiers["business-critical"], settings },
      facts: { at: at.toISOString(), scan: { result: "done", finishedAt: at.toISOString() }, findings: [] },
      outcome: "needs_approval",
      checks: [],
      at,
    });
    const { status, body } = await ask(app, pull);
    expect(status).toBe(201);
    expect(body).toMatchObject({ pull: 7, code: "abc1234", uploaded: false });
    expect((await decide(body.id)).body).toMatchObject({ state: "approved", release: { outcome: "approved" } });
    expect((await builder.call("GET", `/scans/${pull}`)).body.adds).toMatchObject({
      release: { outcome: "approved" },
      approval: { id: body.id, state: "approved" },
    });
    // The app itself is still unapproved, and GitHub hears about the pull request.
    expect(await statusOf(app)).not.toBe("approved");
    const jobs = await ownerDb.select().from(schema.job).where(eq(schema.job.type, "report_github_check"));
    expect(JSON.stringify(jobs)).toContain(pull);
    expect(main).toBeTruthy();
  });
});

describe("approving an app with no source", () => {
  const systems = [{ name: "NetSuite", classification: "confidential" }];
  const hosted = async (riskTier = "business-critical"): Promise<string> =>
    (
      await builder.call("POST", "/apps", {
        name: "Expenses",
        riskTier,
        deployedUrl: "https://expenses.example.com",
        urlAuthorized: true,
        systems,
      })
    ).body.id;
  const askFor = (app: string) => builder.call("POST", `/apps/${app}/approvals`, { note: "A Power App" });
  const change = (app: string, to: object) => builder.call("PATCH", `/apps/${app}`, to);
  const approved = async () => {
    const app = await hosted();
    const { status, body } = await askFor(app);
    expect(status).toBe(201);
    expect((await decide(body.id)).status).toBe(200);
    expect(await statusOf(app)).toBe("approved");
    return { app, id: body.id as string };
  };

  it("is about its address and systems, and says so in the log", async () => {
    const app = await hosted();
    expect(await statusOf(app)).toBe("needs_review");
    const { body } = await askFor(app);
    const details = { deployedUrl: "https://expenses.example.com", systems };
    expect(body).toMatchObject({ state: "waiting", scanId: null, uploaded: false, pull: null, details });
    expect((await askFor(app)).status).toBe(409);
    expect((await reviewer.call("GET", "/approvals")).body).toMatchObject([
      { id: body.id, waitsForYou: true, details },
    ]);
    expect((await decide(body.id)).body).toMatchObject({ state: "approved", release: { outcome: "approved" } });
    expect(await statusOf(app)).toBe("approved");
    expect((await log())[0]).toMatchObject({ action: "release.approved", after: { noSource: true } });
  });

  it.each([
    ["another address", { deployedUrl: "https://other.example.com", urlAuthorized: true }],
    ["more sensitive data", { systems: [{ name: "NetSuite", classification: "regulated" }] }],
    ["another system", { systems: [...systems, { name: "Slack", classification: "internal" }] }],
  ])("ends with %s", async (_, to) => {
    const { app, id } = await approved();
    expect((await change(app, to)).status).toBe(200);
    expect(await statusOf(app)).toBe("needs_review");
    expect(await stateOf(id)).toBe("outdated");
    const [kept] = await ownerDb
      .select()
      .from(schema.policyEvaluation)
      .where(eq(schema.policyEvaluation.appId, app))
      .orderBy(desc(schema.policyEvaluation.at))
      .limit(1);
    expect(kept).toMatchObject({ reason: "details", outcome: "needs_approval" });
    // The next reviewer sees what was approved before.
    expect((await askFor(app)).body.previous).toMatchObject({ details: { systems } });
  });

  it("stays after a change that isn't about either", async () => {
    const { app } = await approved();
    await change(app, { description: "Adds up expenses", name: "Expense reports" });
    expect(await statusOf(app)).toBe("approved");
  });

  it("stops counting when there's code, also when its scan fails", async () => {
    const { app, id } = await approved();
    const waiting = await hosted();
    const other = (await askFor(waiting)).body.id;
    for (const each of [app, waiting]) await scanned(each, randomUUID(), { status: "failed" });
    expect(await statusOf(app)).toBe("scan_failed");
    expect(await stateOf(id)).toBe("outdated");
    expect((await decide(other)).status).toBe(409);
    expect((await askFor(app)).status).toBe(409);
  });

  it("isn't possible while a scan runs, or for a tier that needs no approval", async () => {
    const app = await hosted();
    await scanned(app, randomUUID(), { status: "running", finishedAt: null });
    expect((await askFor(app)).status).toBe(409);
    const team = await hosted("team");
    expect(await statusOf(team)).toBe("not_scanned");
    expect((await askFor(team)).status).toBe(409);
  });

  it("doesn't get past a problem that was found at the address", async () => {
    const { app } = await approved();
    const check = await scanned(app, "", { kind: "url", uploadHash: null, url: "https://expenses.example.com" });
    await found(app, check, { severity: "critical", path: "https://expenses.example.com/app.js" });
    expect(await statusOf(app)).toBe("blocked");
  });
});
