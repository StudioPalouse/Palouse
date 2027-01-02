import { randomUUID } from "node:crypto";
import { schema } from "@palouse/db";
import { DEFAULT_POLICY_YAML } from "@palouse/policy";
import type { Role } from "@palouse/schemas";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, join, newOrganization, ownerDb, server } from "./helpers.ts";

type Person = { call: Client; id: string };
let org: string;
let admin: Person;
let reviewer: Person;
let builder: Person;
const add = async (role: Role, name: string): Promise<Person> => {
  const { call, email } = await join(org, role, name);
  await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, email));
  return { call, id: (await call("GET", "/me")).body.user.id };
};
beforeEach(async () => {
  org = (await newOrganization("Rules")).id;
  admin = await add("admin", "Ada");
  reviewer = await add("reviewer", "Rey");
  builder = await add("member", "Bo");
});

/** An app with a finished scan of an upload, and maybe a finding. */
async function scanned(name: string, severity?: "critical" | "high" | "medium", daysAgo = 0) {
  const { body } = await builder.call("POST", "/apps", { name, riskTier: "team", systems: [] });
  const appId = body.id as string;
  const at = new Date(Date.now() - daysAgo * 86_400_000);
  const [scan] = await ownerDb
    .insert(schema.scan)
    .values({
      ...{ organizationId: org, appId, status: "done", trigger: "manual", folder: "" },
      uploadHash: randomUUID().replaceAll("-", "").repeat(2),
      createdAt: at,
      finishedAt: at,
    })
    .returning({ id: schema.scan.id });
  if (severity) {
    await ownerDb.insert(schema.finding).values({
      ...{ organizationId: org, appId, fingerprint: randomUUID(), category: "code", severity, confidence: "high" },
      ...{ ruleId: "r", title: "t", message: "m", path: "a.ts", tools: ["opengrep"], state: "open" },
      ...{ firstSeenAt: at, lastSeenAt: at, lastScanId: scan?.id ?? "" },
    });
  }
  return appId;
}
/** Team apps can't ship with a high finding, or without a recent scan. */
const STRICTER = DEFAULT_POLICY_YAML.replace(
  'block: [secrets, "severity>=critical", sensitive-systems]\n    warn: ["severity>=high", standards, missing-owner, late-review]',
  'block: [secrets, "severity>=high", stale-scan, sensitive-systems]\n    warn: []',
);
const preview = (yaml: string, who = admin) => who.call("POST", "/policy/preview", { yaml });
const publish = (yaml: string, basedOn: number | null = null, who = admin, note = "Too many got through") =>
  who.call("POST", "/policy/versions", { yaml, note, basedOn });
const live = async () => (await builder.call("GET", "/policy")).body;
const outcome = async (id: string) => (await builder.call("GET", `/apps/${id}`)).body.release.outcome;

describe("a preview", () => {
  it("lists only the apps that would change, and changes nothing", async () => {
    const [high, old] = [await scanned("High", "high"), await scanned("Old", undefined, 40)];
    await scanned("Fine");
    await builder.call("POST", "/apps", { name: "Never scanned", riskTier: "team", systems: [] });
    const retired = await scanned("Retired", "high");
    await builder.call("POST", `/apps/${retired}/retire`);
    await ownerDb.update(schema.app).set({ retiredAt: new Date() }).where(eq(schema.app.id, retired));
    const counts = async () => [
      (await ownerDb.select().from(schema.policyEvaluation).where(eq(schema.policyEvaluation.organizationId, org)))
        .length,
      (await ownerDb.select().from(schema.notification).where(eq(schema.notification.organizationId, org))).length,
      (await ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, org))).length,
      (await ownerDb.select().from(schema.job).where(eq(schema.job.organizationId, org))).length,
    ];
    const before = await counts();
    const { status, body } = await preview(STRICTER);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      valid: true,
      changes: [
        { app: { id: high }, from: "passed", to: "blocked", because: ["Findings that are high or critical"] },
        { app: { id: old }, from: "passed", to: "blocked", because: [expect.any(String)] },
      ],
      unjudged: [{ name: "Never scanned" }],
      same: 1,
    });
    expect(await counts()).toEqual(before);
    expect(await outcome(high)).toBe("passed");
  });
  it("says which line is wrong", async () => {
    const { status, body } = await preview(DEFAULT_POLICY_YAML.replace("block: [secrets", "block: [secretz"));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      valid: false,
      problems: [{ line: 8, message: expect.stringContaining("Not a check") }],
    });
  });
  it("is for admins", async () => {
    for (const who of [reviewer, builder]) expect((await preview(STRICTER, who)).status).toBe(403);
    expect((await admin.call("POST", "/policy/preview", { yaml: "x".repeat(20_001) })).status).toBe(400);
  });
});

describe("publishing", () => {
  it("counts for every app at once, and everyone can read it", async () => {
    const high = await scanned("High", "high");
    const { status, body } = await publish(STRICTER);
    expect(status).toBe(201);
    expect(body).toMatchObject({ version: 1, publishedBy: "Ada", note: "Too many got through" });
    expect(await outcome(high)).toBe("blocked");
    expect(await live()).toMatchObject({ version: 1, yaml: STRICTER });
    const [kept] = await ownerDb
      .select()
      .from(schema.policyEvaluation)
      .where(and(eq(schema.policyEvaluation.appId, high), eq(schema.policyEvaluation.reason, "rules")))
      .orderBy(desc(schema.policyEvaluation.at));
    expect(kept).toMatchObject({ policyVersion: 1, outcome: "blocked" });
    const [entry] = (await admin.call("GET", "/audit")).body;
    expect(entry).toMatchObject({ action: "policy.published", before: { version: null }, after: { version: 1 } });
    // What someone wrote stays out of a log that nobody can change.
    expect(JSON.stringify(entry)).not.toContain("Too many");
  });
  it("never overwrites what someone else published", async () => {
    const [one, two] = await Promise.all([publish(STRICTER), publish(`# Mine\n${STRICTER}`)]);
    expect([one.status, two.status].sort()).toEqual([201, 409]);
    expect((await admin.call("GET", "/policy/versions")).body).toHaveLength(1);
    expect((await publish(DEFAULT_POLICY_YAML, null)).status).toBe(409);
    const { yaml } = await live();
    expect((await publish(yaml, 1)).body.error).toContain("already the live rules");
    expect((await publish(DEFAULT_POLICY_YAML, 1)).body.version).toBe(2);
  });
  it("keeps every version, and goes back by publishing again", async () => {
    await publish(STRICTER);
    await publish(DEFAULT_POLICY_YAML, 1);
    const old = (await builder.call("GET", "/policy/versions/1")).body;
    await publish(old.yaml, 2);
    expect((await builder.call("GET", "/policy/versions")).body.map((v: { version: number }) => v.version)).toEqual([
      3, 2, 1,
    ]);
    expect(await live()).toMatchObject({ version: 3, yaml: STRICTER });
    expect((await builder.call("GET", "/policy/versions/0")).body).toMatchObject({
      version: null,
      yaml: DEFAULT_POLICY_YAML,
    });
    for (const no of ["9", "x", "-1", "99999999999"]) {
      expect((await builder.call("GET", `/policy/versions/${no}`)).status).toBe(404);
    }
  });
  it("needs an admin, a recent sign-in, a reason and rules without mistakes or secrets", async () => {
    for (const who of [reviewer, builder]) expect((await publish(STRICTER, null, who)).status).toBe(403);
    expect((await publish(STRICTER, null, admin, " ")).status).toBe(400);
    expect((await publish("version: 1")).status).toBe(400);
    expect((await publish(`# ghp_${"a".repeat(36)}\n${STRICTER}`)).status).toBe(400);
    const hourAgo = new Date(Date.now() - 3_600_000);
    await ownerDb
      .update(schema.session)
      .set({ createdAt: hourAgo, confirmedAt: null })
      .where(eq(schema.session.userId, admin.id));
    expect((await publish(STRICTER)).body).toMatchObject({ code: "confirm" });
    expect((await live()).version).toBeNull();
  });
  it("is closed to tokens", async () => {
    const { token } = (await admin.call("POST", "/tokens", { name: "x", scope: "write" })).body;
    for (const path of ["preview", "versions"]) {
      const res = await server.request(`/api/v1/policy/${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ yaml: STRICTER, note: "x", basedOn: null }),
      });
      expect(res.status).toBe(403);
    }
  });
});
