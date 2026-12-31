import { claimScan, finishScan } from "@palouse/core";
import { schema } from "@palouse/db";
import { readScan, TOOLS } from "@palouse/sarif";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, join, newOrganization, ownerDb } from "./helpers.ts";

type Hit = { check: number; name: string | null; path?: string };
type Answer = { ok: boolean; why: string | null };
const FINE: Answer = { ok: true, why: null };
/** What the scanner sends back when it's asked about policies. */
const scanned = (hits: Hit[], standards: Answer[] | null) => ({
  version: 1,
  error: null,
  files: { files: 1, seen: 1, skipped: [] },
  vulnerabilityDataAt: new Date().toISOString(),
  standards,
  tools: TOOLS.map((name) => ({
    ...{ name, version: "1.0.0", ok: true, ms: 1, error: null },
    sarif: {
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { rules: [] } },
          results: (name === "palouse" ? hits : []).map(({ path = "package.json", ...about }) => ({
            ruleId: "palouse-standard",
            message: { text: "The app asks for it." },
            properties: { confidence: "high", severity: "medium", ...about },
            locations: [{ physicalLocation: { artifactLocation: { uri: path } } }],
          })),
        },
      ],
    },
  })),
});

const POLICY = {
  title: "Sign-in",
  guidance: "Use Entra ID.",
  use: [{ name: "Microsoft Entra ID", package: "@azure/msal-react" }],
  checks: [{ kind: "forbid_package", names: ["passport-local", "bcrypt"] }],
};
const HIT: Hit = { check: 0, name: "bcrypt" };

async function setUp(riskTier = "team") {
  const { id } = await newOrganization();
  const [admin, member] = [await join(id, "admin"), await join(id, "member")];
  const appId = (await admin.call("POST", "/apps", { name: "Orders", riskTier })).body.id as string;
  await ownerDb.insert(schema.appSource).values({
    ...{ organizationId: id, appId, repoId: "9", fullName: "a/b", branch: "main", folder: "", private: true },
    provider: "github",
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
  const make = async (more: object = {}) =>
    (await admin.call("POST", "/standards", { ...POLICY, ...more })).body as { id: string; version: number };
  const publish = (standardId: string, more: object, basedOn = 1) =>
    admin.call("POST", `/standards/${standardId}/versions`, { ...POLICY, ...more, basedOn });
  const scan = async (hits: Hit[], answers: Answer[] | null, pull?: number) => {
    await ownerDb.insert(schema.scan).values({
      ...{ organizationId: id, appId, trigger: "manual", repoId: "9", fullName: "a/b", branch: "main", folder: "" },
      ...(pull ? { pull, kind: "pull" as const } : {}),
    });
    const job = await claimScan(db);
    if (!job) throw new Error("Nothing to scan");
    await finishScan(db, job, { commit: "c0ffee", files: 1 }, readScan(scanned(hits, answers), job.checks));
    return { job, scan: (await admin.call("GET", `/scans/${job.id}`)).body };
  };
  const findings = async (state = "open") =>
    (await admin.call("GET", `/findings?appId=${appId}&state=${state}`)).body.findings;
  const rule = async () =>
    (await admin.call("GET", `/apps/${appId}`)).body.release.checks.find(
      (c: { check: string }) => c.check === "standards",
    );
  return { id, admin, member, appId, make, publish, scan, findings, rule };
}

describe("checking policies in a scan", () => {
  it("asks only for the policies that are for the app, and stores what breaks them", async () => {
    const { admin, appId, make, scan, findings, rule } = await setUp();
    const mine = await make();
    await make({ title: "Others", appliesTo: { riskTiers: ["personal"] } });
    await make({ title: "Only words", checks: [] });
    await make({ title: "Personal data", appliesTo: { data: ["regulated"] } });
    const { job, scan: done } = await scan([HIT], [FINE]);
    expect(job.checks).toMatchObject([{ standardId: mine.id, version: 1, kind: "forbid_package" }]);
    // Nobody knows what data it works with, and that isn't left out quietly.
    expect(done.notes.join()).toContain("Personal data");

    const [found, ...more] = await findings();
    expect(more).toEqual([]);
    expect(found).toMatchObject({ category: "standards", severity: "medium", title: "Sign-in: bcrypt", line: null });
    const page = (await admin.call("GET", `/findings/${found.id}`)).body;
    expect(page.message).toBe("The app asks for it.\n\nThe policy says: Use Entra ID.");
    expect(page.standard).toEqual({
      ...{ id: mine.id, version: 1, kind: "forbid_package", names: ["bcrypt"] },
      ...{ title: "Sign-in", live: 1 },
    });
    expect(await rule()).toMatchObject({ result: "warn", findings: 1 });
    const { text } = (await admin.call("GET", `/apps/${appId}/fix-prompt`)).body;
    expect(text).toContain("The policy says: Use Entra ID.");
    expect(text).toContain("Use instead: Microsoft Entra ID (@azure/msal-react)");
  });

  it("takes the severity from the policy", async () => {
    const { make, scan, findings } = await setUp();
    await make({ checks: [{ kind: "require_import", names: ["zod"], severity: "critical" }] });
    await scan([{ check: 0, name: null }], [FINE]);
    expect(await findings()).toMatchObject([{ severity: "critical", title: "Sign-in: missing zod" }]);
  });

  it("never counts a check that has no answer as followed", async () => {
    for (const answers of [[{ ok: false, why: "packages" }], null, [], [FINE, FINE]]) {
      const { make, scan, rule, admin, id } = await setUp("business-critical");
      const { id: standardId } = await make();
      const { scan: done } = await scan([], answers);
      expect(done.notes.join()).toContain("couldn't check this policy");
      expect(await rule()).toMatchObject({ result: "block", findings: 0, unchecked: 1 });
      expect((await admin.call("GET", "/standards/results")).body).toMatchObject([{ standardId, unchecked: true }]);
      expect(id).toBeTruthy();
    }
    const { make, scan, rule } = await setUp();
    await make();
    await scan([], [FINE]);
    expect(await rule()).toMatchObject({ result: "pass" });
    // A finding for a check or a name that nobody asked for says that the answer can't be trusted.
    for (const odd of [
      { check: 5, name: "bcrypt" },
      { check: 0, name: "left-pad" },
      { check: 0, name: null },
    ]) {
      await scan([odd], [FINE]);
      expect(await rule()).toMatchObject({ result: "warn", findings: 0, unchecked: 1 });
    }
  });

  it("keeps a finding while nobody can tell, and resolves it once the code is fixed", async () => {
    const { admin, make, scan, findings } = await setUp();
    await make();
    await scan([HIT], [FINE]);
    await scan([], [{ ok: false, why: "packages" }]);
    expect(await findings()).toHaveLength(1);
    await scan([], [FINE]);
    const [fixed] = await findings("resolved");
    expect((await admin.call("GET", `/findings/${fixed.id}`)).body.events[0].type).toBe("resolved");
  });

  it("says that the policy changed when it's changed, removed or for other apps", async () => {
    const changes = [
      (s: Awaited<ReturnType<typeof setUp>>, id: string) =>
        s.publish(id, { checks: [{ kind: "forbid_package", names: ["passport-local"] }] }),
      (s: Awaited<ReturnType<typeof setUp>>, id: string) => s.publish(id, { checks: [] }),
      (s: Awaited<ReturnType<typeof setUp>>, id: string) => s.publish(id, { appliesTo: { riskTiers: ["personal"] } }),
      (s: Awaited<ReturnType<typeof setUp>>, id: string) => s.admin.call("DELETE", `/standards/${id}`),
    ];
    for (const change of changes) {
      const s = await setUp();
      const { id } = await s.make();
      await s.scan([HIT], [FINE]);
      expect((await change(s, id)).status).toBeLessThan(300);
      const { job } = await s.scan([], (await s.admin.call("GET", "/standards")).body.length ? [FINE] : []);
      const [gone] = await s.findings("resolved");
      const page = (await s.admin.call("GET", `/findings/${gone.id}`)).body;
      expect([page.events[0].type, job.checks.length]).toEqual(["policy_changed", change === changes[0] ? 1 : 0]);
      expect(page.standard.live).toBe(change === changes[3] ? null : 2);
    }
  });

  it("goes on with the same finding when only the words change", async () => {
    const { admin, make, publish, scan, findings } = await setUp();
    const { id } = await make();
    await scan([HIT], [FINE]);
    const [before] = await findings();
    await publish(id, { title: "Signing in" });
    await scan([HIT], [FINE]);
    const [after] = await findings();
    expect(after).toMatchObject({ id: before.id, title: "Signing in: bcrypt" });
    expect((await admin.call("GET", `/findings/${after.id}`)).body.standard.version).toBe(2);
  });
});

describe("checking policies in a pull request", () => {
  it("shows what it adds, and doesn't blame it for a policy that's newer than the last scan", async () => {
    const { make, scan } = await setUp();
    const { id } = await make();
    await scan([], [FINE]);
    const added = (await scan([HIT], [FINE], 7)).scan;
    expect(added.adds.findings).toMatchObject([{ category: "standards", standard: { id, version: 1 } }]);
    expect(added.adds.release.checks).toContainEqual(
      expect.objectContaining({ check: "standards", result: "warn", findings: 1 }),
    );
    await make({ title: "Newer", checks: [{ kind: "forbid_host", names: ["*.example.com"] }] });
    const job = await scan([], [FINE, FINE], 8);
    expect(job.scan.adds.findings).toEqual([]);
    expect(job.scan.notes.join()).toContain("newer than the last scan it's compared with: Newer");
    expect(job.scan.adds.release.checks).toContainEqual(
      expect.objectContaining({ check: "standards", result: "warn", unchecked: 1 }),
    );
  });
});

describe("trying checks before publishing them", () => {
  it("names the apps that would break it, and the ones that nobody knows", async () => {
    const { id, admin, member, appId } = await setUp();
    const [listed, bare] = await Promise.all(
      ["Listed", "Bare"].map(async (name) => (await admin.call("POST", "/apps", { name, riskTier: "team" })).body.id),
    );
    const store = async (to: string, list: object[]) => {
      await ownerDb.insert(schema.scan).values({
        ...{ organizationId: id, appId: to, trigger: "manual", folder: "" },
        ...(to === appId ? { repoId: "9", fullName: "a/b", branch: "main" } : { uploadHash: "a".repeat(64) }),
      });
      const job = await claimScan(db);
      if (!job) throw new Error("Nothing to scan");
      const entry = { ecosystem: "npm", version: "1", path: "package-lock.json", direct: true, dev: false };
      const packages = { list: list.map((p) => ({ ...entry, ...p })) as never, missing: [], cut: false };
      await finishScan(db, job, { commit: null, files: 1 }, { ...readScan(scanned([], []), job.checks), packages });
    };
    await store(appId, [{ name: "@Old/kit" }, { name: "zod", direct: false }]);
    await store(listed, [{ name: "zod" }, { name: "@old/tool", direct: false, dev: true }]);
    const preview = (checks: object[], appliesTo = {}, who = admin) =>
      who.call("POST", "/standards/preview", { checks, appliesTo });
    const forbid = (await preview([{ kind: "forbid_package", names: ["@old/*"] }])).body;
    expect(forbid).toMatchObject({
      ...{ apps: 3, unsure: 0, later: false },
      breaks: [{ app: { id: appId }, what: ["@Old/kit"] }],
      unknown: [{ id: bare, name: "Bare" }],
    });
    // Only something that the app asks for itself counts as having it.
    const require = (await preview([{ kind: "require_package", names: ["zod", "yup"] }])).body;
    expect(require.breaks).toMatchObject([{ app: { id: appId }, what: ["missing zod or yup"] }]);
    const other = (await preview([{ kind: "forbid_host", names: ["a.example.com"] }], { riskTiers: ["personal"] }))
      .body;
    expect(other).toEqual({ apps: 0, unsure: 0, breaks: [], unknown: [], later: true });
    expect((await preview([{ kind: "forbid_package", names: ["x"] }], {}, member)).status).toBe(403);
  });
});

describe("what a check can be", () => {
  it("refuses patterns, addresses and anything it doesn't know", async () => {
    const { admin } = await setUp();
    const send = async (...checks: object[]) =>
      (await admin.call("POST", "/standards", { title: "x", guidance: "y", checks })).status;
    for (const [kind, name] of [
      ["forbid_package", "(a+)+$"],
      ["forbid_package", "*"],
      ["forbid_package", "a*b"],
      ["forbid_host", "https://example.com"],
      ["forbid_host", "*"],
      ["forbid_host", "a.*.com"],
      ["run_script", "x"],
    ]) {
      expect(await send({ kind, names: [name] }), `${kind} ${name}`).toBe(400);
    }
    expect(await send({ kind: "forbid_package", names: [] })).toBe(400);
    expect(await send({ kind: "forbid_package", names: ["a", "A"] })).toBe(400);
    expect(await send({ kind: "forbid_host", names: ["*.example.com", "a.example.com"] })).toBe(201);
  });

  it("limits what all policies name together, because it goes along with every scan", async () => {
    const { admin } = await setUp();
    const names = (n: number) => [...Array(20).keys()].map((i) => `p${n}-${i}`);
    const checks = (from: number) =>
      [...Array(10).keys()].map((i) => ({ kind: "forbid_package", names: names(from + i) }));
    const send = async (more: object) => (await admin.call("POST", "/standards", { ...POLICY, ...more })).status;
    expect(await send({ checks: checks(0) })).toBe(201);
    expect(await send({ checks: checks(10) })).toBe(201);
    expect(await send({ checks: checks(20) })).toBe(409);
    expect(await send({ checks: [] })).toBe(201);
  });
});

it("shows members only their own apps in the results", async () => {
  const { id, member, admin, make, scan } = await setUp();
  const { id: standardId } = await make();
  await scan([HIT], [FINE]);
  expect((await admin.call("GET", "/standards/results")).body).toMatchObject([{ standardId, findings: 1 }]);
  expect((await member.call("GET", "/standards/results")).body).toEqual([]);
  const [stored] = await ownerDb
    .select()
    .from(schema.scan)
    .where(and(eq(schema.scan.organizationId, id), eq(schema.scan.status, "done")));
  expect(stored?.standards).toEqual({
    asked: [{ id: standardId, version: 1, kind: "forbid_package" }],
    unchecked: [],
  });
});
