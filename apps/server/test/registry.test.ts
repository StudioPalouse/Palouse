import { schema } from "@palouse/db";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, client, join, newOrganization, ownerDb, PASSWORD, uniqueEmail } from "./helpers.ts";

let orgId: string;
let admin: Client;
let reviewer: Client;
let member: Client;
beforeAll(async () => {
  orgId = (await newOrganization()).id;
  admin = (await join(orgId, "admin", "Ada Admin")).call;
  reviewer = (await join(orgId, "reviewer", "Rae Reviewer")).call;
  member = (await join(orgId, "member", "Mo Member")).call;
});
const add = async (call: Client, extra: object = {}) =>
  (await call("POST", "/apps", { name: "Invoice Matcher", riskTier: "team", ...extra })).body;

describe("apps", () => {
  it("are registered with everything a reviewer needs", async () => {
    const [owner] = (await admin("GET", "/people")).body;
    const team = (await admin("POST", "/teams", { name: "Finance" })).body;
    const app = await add(admin, {
      description: "Matches invoices to loads",
      ownerId: owner.id,
      teamId: team.id,
      builderTool: "power-apps",
      deployedUrl: "https://invoices.example.com",
      deployedAt: "2026-12-09",
      urlAuthorized: true,
      systems: [{ name: "NetSuite", classification: "confidential" }],
    });
    expect((await member("GET", `/apps/${app.id}`)).body).toMatchObject({
      owner: { name: owner.name },
      team: { name: "Finance" },
      sourceKind: "url",
      status: "not_scanned",
      deployedAt: "2026-12-09",
      systems: [{ name: "NetSuite", classification: "confidential" }],
      canEdit: false,
    });
  });

  it("get their own slug when names repeat", async () => {
    const [one, two] = [await add(admin, { name: "Twin" }), await add(admin, { name: "Twin" })];
    expect([one.slug, two.slug]).toEqual(["twin", "twin-2"]);
  });

  it("need permission before their address can be checked", async () => {
    const input = { name: "X", riskTier: "team", deployedUrl: "https://x.example.com" };
    expect((await admin("POST", "/apps", input)).body).toMatchObject({ field: "urlAuthorized" });
    const app = await add(admin);
    expect((await admin("PATCH", `/apps/${app.id}`, { deployedUrl: input.deployedUrl })).status).toBe(400);
  });

  it("refuse addresses that aren't plain web links", async () => {
    for (const deployedUrl of ["javascript:alert(1)", "file:///etc/passwd", "https://user:pw@x.example", "nope"]) {
      const res = await admin("POST", "/apps", { name: "X", riskTier: "team", deployedUrl, urlAuthorized: true });
      expect(res.status, deployedUrl).toBe(400);
    }
  });

  it("can't have their status set by hand", async () => {
    const app = await add(admin);
    expect((await admin("PATCH", `/apps/${app.id}`, { status: "approved" })).status).toBe(400);
  });

  it("can be changed by members only if they added or own them", async () => {
    const theirs = await add(admin);
    expect((await member("PATCH", `/apps/${theirs.id}`, { name: "Mine now" })).status).toBe(403);
    const own = await add(member);
    expect((await member("PATCH", `/apps/${own.id}`, { name: "Renamed" })).body.name).toBe("Renamed");
  });

  it("need a reviewer or admin to lower the risk tier", async () => {
    const app = await add(member, { riskTier: "business-critical" });
    expect((await member("PATCH", `/apps/${app.id}`, { riskTier: "personal" })).status).toBe(403);
    expect((await reviewer("PATCH", `/apps/${app.id}`, { riskTier: "personal" })).status).toBe(200);
    expect((await member("PATCH", `/apps/${app.id}`, { riskTier: "team" })).status).toBe(200);
  });

  it("can be retired and brought back", async () => {
    const app = await add(admin);
    expect((await admin("PATCH", `/apps/${app.id}`, { retired: true })).body.status).toBe("retired");
    expect((await admin("PATCH", `/apps/${app.id}`, { retired: false })).body.status).toBe("not_scanned");
  });
});

describe("systems", () => {
  let call: Client;
  beforeAll(async () => {
    call = (await join((await newOrganization()).id, "admin")).call;
  });
  const use = (name: string, classification = "internal") => ({ name, classification });
  const names = async () => (await call("GET", "/systems")).body.map((s: { name: string }) => s.name);

  it("are one record however the name is typed", async () => {
    const a = await add(call, { name: "A", systems: [use("NetSuite"), use("net suite", "regulated")] });
    const b = await add(call, { name: "B", systems: [use("Netsuite")] });
    expect(a.systems).toMatchObject([{ name: "NetSuite", classification: "regulated" }]);
    expect(b.systems[0].id).toBe(a.systems[0].id);
    const [system] = (await call("GET", "/systems")).body;
    expect(system.apps.map((x: { name: string }) => x.name)).toEqual(["A", "B"]);
    await call("PATCH", `/apps/${b.id}`, { retired: true });
    expect((await call("GET", "/systems")).body[0].apps).toHaveLength(1);
  });

  it("can be renamed, and combined without losing apps or sensitivity", async () => {
    const app = await add(call, { name: "C", systems: [use("NetSuite"), use("NetSuite ERP", "confidential")] });
    const list = (await call("GET", "/systems")).body;
    const id = (name: string) => list.find((s: { name: string }) => s.name === name).id;
    expect((await call("PATCH", `/systems/${id("NetSuite ERP")}`, { name: "Netsuite" })).status).toBe(409);
    const combined = await call("PATCH", `/systems/${id("NetSuite ERP")}`, { name: "Netsuite", combine: true });
    expect(combined.body).toEqual({ id: id("NetSuite") });
    expect(await names()).toEqual(["NetSuite"]);
    expect((await call("GET", `/apps/${app.id}`)).body.systems).toMatchObject([
      { name: "NetSuite", classification: "confidential" },
    ]);
    await call("PATCH", `/systems/${id("NetSuite")}`, { name: "Oracle NetSuite" });
    expect(await names()).toEqual(["Oracle NetSuite"]);
    expect((await call("GET", "/audit/verify")).body.ok).toBe(true);
  });

  it("are renamed by reviewers and admins only, and need a real name", async () => {
    const app = await add(admin, { systems: [use("Workday")] });
    expect((await member("PATCH", `/systems/${app.systems[0].id}`, { name: "X" })).status).toBe(403);
    expect((await admin("POST", "/apps", { name: "X", riskTier: "team", systems: [use("--")] })).status).toBe(400);
  });

  it("don't clash when many apps add the same ones at once", async () => {
    const apps = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        add(call, { name: `P${i}`, systems: i % 2 ? [use("Zed"), use("Alpha")] : [use("Alpha"), use("Zed")] }),
      ),
    );
    expect(new Set(apps.flatMap((a) => a.systems.map((s: { id: string }) => s.id))).size).toBe(2);
  });
});

describe("members", () => {
  it("are managed by admins only", async () => {
    for (const call of [reviewer, member]) {
      expect((await call("GET", "/invitations")).status).toBe(403);
      expect((await call("POST", "/invitations", { email: uniqueEmail(), role: "admin" })).status).toBe(403);
      const [someone] = (await call("GET", "/members")).body;
      expect((await call("PATCH", `/members/${someone.id}`, { role: "admin" })).status).toBe(403);
      expect((await call("DELETE", `/members/${someone.id}`)).status).toBe(403);
    }
  });

  it("always include an admin, even when two leave at once", async () => {
    const org = (await newOrganization()).id;
    const [one, two] = [(await join(org, "admin")).call, (await join(org, "admin")).call];
    const people: { id: string }[] = (await one("GET", "/members")).body;
    const results = await Promise.all(people.map((m, i) => (i ? one : two)("DELETE", `/members/${m.id}`)));
    expect(results.filter((r) => r.status === 204)).toHaveLength(1);
    const left = await ownerDb.select().from(schema.member).where(eq(schema.member.organizationId, org));
    expect(left.map((m) => m.role)).toEqual(["admin"]);
  });

  it("lose access as soon as they're removed", async () => {
    const leaver = await join(orgId, "member");
    const { id } = (await admin("GET", "/members")).body.find((m: { email: string }) => m.email === leaver.email);
    expect((await admin("DELETE", `/members/${id}`)).status).toBe(204);
    expect((await leaver.call("GET", "/apps")).status).toBe(403);
  });

  it("take over records already listed under their email", async () => {
    const org = (await newOrganization()).id;
    const boss = (await join(org, "admin")).call;
    const email = uniqueEmail();
    const person = (await boss("POST", "/people", { name: "Lena", email })).body;
    const { sent, link } = (await boss("POST", "/invitations", { email, role: "member" })).body;
    expect(sent).toBe(false);
    const token = new URL(link).hash.slice(1);
    await client()("POST", "/invitations/accept", { token, name: "Lena F", password: PASSWORD });
    const people = (await boss("GET", "/people")).body;
    expect(people.filter((p: { email: string }) => p.email === email)).toEqual([{ ...person, access: "member" }]);
  });
});

describe("audit log", () => {
  it("records what changed, and nothing when nothing did", async () => {
    const app = await add(admin, { name: "Audited" });
    await admin("PATCH", `/apps/${app.id}`, { name: "Audited", riskTier: "business-critical" });
    await admin("PATCH", `/apps/${app.id}`, { riskTier: "business-critical" });
    const events = (await admin("GET", "/audit")).body.filter((e: { entityId: string }) => e.entityId === app.id);
    expect(events.map((e: { action: string }) => e.action)).toEqual(["app.updated", "app.registered"]);
    expect(events[0]).toMatchObject({
      actorName: "Ada Admin",
      before: { riskTier: "team" },
      after: { riskTier: "business-critical" },
    });
  });

  it("is closed to members", async () => {
    expect((await member("GET", "/audit")).status).toBe(403);
  });

  it("stays in one chain under parallel changes, and shows tampering", async () => {
    await Promise.all(Array.from({ length: 15 }, (_, i) => admin("POST", "/teams", { name: `Team ${i}` })));
    const check = (await admin("GET", "/audit/verify")).body;
    expect(check.ok).toBe(true);
    expect(check.count).toBeGreaterThan(15);
    const event = and(eq(schema.auditEvent.organizationId, orgId), eq(schema.auditEvent.seq, 3));
    await ownerDb.update(schema.auditEvent).set({ actorName: "Nobody" }).where(event);
    expect((await admin("GET", "/audit/verify")).body).toEqual({ ok: false, brokenAt: 3 });
  });
});
