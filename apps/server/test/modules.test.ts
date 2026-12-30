import { schema } from "@palouse/db";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, join, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let reviewer: Person;
let member: Person;
beforeEach(async () => {
  org = await newOrganization();
  [admin, reviewer, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "reviewer", "Ravi"),
    join(org.id, "member", "Mia"),
  ]);
});

const turn = (systems: boolean, who: { call: Client } = admin) =>
  who.call("PATCH", "/organization", { modules: { systems } });
const modules = async (who = admin) => (await who.call("GET", "/me")).body.organizations[0].modules;
const last = async () => (await admin.call("GET", "/audit")).body[0];
async function addSystem(name: string) {
  const systems = [{ name, classification: "internal" }];
  const app = (await admin.call("POST", "/apps", { name: `Uses ${name}`, riskTier: "team", systems })).body;
  return app.systems[0].id as string;
}
const listed = async (who: { call: Client }, id: string) =>
  (await who.call("GET", "/systems")).body.find((s: { id: string }) => s.id === id);
async function makeOwner(who: Person, systemId: string, kind: "business" | "champion" = "business") {
  const people = (await admin.call("GET", "/people")).body;
  const personId = people.find((p: { email: string }) => p.email === who.email).id;
  expect((await admin.call("POST", `/systems/${systemId}/owners`, { personId, kind })).status).toBe(201);
}

describe("modules", () => {
  it("start off, and only an admin can turn them on, which is logged", async () => {
    expect(await modules()).toEqual([]);
    for (const who of [reviewer, member]) expect((await turn(true, who)).status).toBe(403);
    expect((await turn(true)).status).toBe(204);
    expect(await modules(member)).toEqual(["systems"]);
    expect(await last()).toMatchObject({
      action: "organization.modules_changed",
      before: { modules: [] },
      after: { modules: ["systems"] },
    });
    const { seq } = await last();
    await turn(true);
    expect((await last()).seq).toBe(seq);
  });

  it("can't be turned on when there's no such thing", async () => {
    await turn(true);
    expect((await admin.call("PATCH", "/organization", { modules: { nonsense: true } })).status).toBe(400);
  });

  it("answer 404 when they're off, and bring their data back when they're on", async () => {
    const id = await addSystem("NetSuite");
    const team = (await admin.call("POST", "/teams", { name: "Finance" })).body.id;
    const person = (await admin.call("POST", "/people", { name: "Lena" })).body.id;
    await turn(true);
    expect((await admin.call("PATCH", `/systems/${id}`, { category: "ERP" })).status).toBe(200);
    await turn(false);
    const closed: [string, string, unknown?][] = [
      ["GET", "/overview"],
      ["GET", "/search?q=net"],
      ["GET", "/export/systems"],
      ["GET", "/export/systems?template=true"],
      ["POST", "/import/systems", { csv: "Name\nX" }],
      ["GET", "/integrations"],
      ["POST", "/integrations/entra/connect"],
      ["GET", "/integrations/entra/apps"],
      ["DELETE", "/integrations/entra"],
      ["GET", "/getting-started"],
      ["POST", "/getting-started/dismiss"],
      ["GET", `/people/${person}`],
      ["PATCH", `/people/${person}`, { name: "X" }],
      ["DELETE", `/people/${person}`],
      ["GET", `/teams/${team}`],
      ["PATCH", `/teams/${team}`, { name: "X" }],
      ["DELETE", `/teams/${team}`],
      ["PATCH", `/systems/${id}`, { category: "X" }],
      ["GET", "/use-cases"],
      ["POST", "/use-cases", { title: "X" }],
      ["GET", `/use-cases/${id}`],
      ["PATCH", `/use-cases/${id}`, { title: "X" }],
      ["DELETE", `/use-cases/${id}`],
      ["POST", `/use-cases/${id}/review`, { decision: "approve", version: 1 }],
      ["GET", "/artifacts"],
      ["POST", "/artifacts", { systemId: id, name: "X" }],
      ["GET", `/artifacts/${id}`],
      ["PATCH", `/artifacts/${id}`, { name: "X" }],
      ["DELETE", `/artifacts/${id}`],
      ["POST", `/artifacts/${id}/review`, { decision: "approve", version: 1 }],
      ["GET", "/submissions"],
      ["GET", "/incidents"],
      ["POST", "/incidents", { title: "X" }],
      ["GET", `/incidents/${id}`],
      ["PATCH", `/incidents/${id}`, { title: "X" }],
      ["DELETE", `/incidents/${id}`],
      ["PUT", `/incidents/${id}/impacts/${id}`, { impact: "affected" }],
      ["DELETE", `/incidents/${id}/impacts/${id}`],
      ["GET", "/ai/tools"],
      ["GET", "/export/ai-inventory"],
      ["POST", "/import/ai-inventory", { csv: "System\nX" }],
      ["GET", `/systems/${id}/ai`],
      ["PUT", `/systems/${id}/ai`, {}],
      ["DELETE", `/systems/${id}/ai`],
      ["POST", `/systems/${id}/ai/capabilities`, { name: "X" }],
      ["PATCH", `/systems/${id}/ai/capabilities/${id}`, { name: "X" }],
      ["DELETE", `/systems/${id}/ai/capabilities/${id}`],
      ["POST", `/systems/${id}/ai/usage`, { day: "2026-11-01", activeUsers: 1 }],
      ["DELETE", `/systems/${id}/ai/usage/${id}`],
      ["PUT", `/systems/${id}/ai/rollouts/${id}`, { status: "adopted" }],
      ["GET", "/ai/requests"],
      ["POST", "/ai/requests", { title: "X", capability: "X", businessCase: "X" }],
      ["GET", `/ai/requests/${id}`],
      ["PATCH", `/ai/requests/${id}`, { title: "X", capability: "X", businessCase: "X", version: 1 }],
      ["POST", `/ai/requests/${id}/decision`, { decision: "approve", version: 1 }],
      ["POST", `/ai/requests/${id}/comments`, { comment: "X" }],
      ["POST", `/ai/requests/${id}/withdraw`, { version: 1 }],
      ["GET", "/ai/council"],
      ["POST", "/ai/council/stages", { name: "X" }],
      ["PATCH", `/ai/council/stages/${id}`, { name: "X" }],
      ["DELETE", `/ai/council/stages/${id}`],
      ["PUT", "/ai/council/order", { ids: [] }],
    ];
    for (const [method, path, json] of closed) {
      expect([method, path, (await admin.call(method, path, json)).status]).toEqual([method, path, 404]);
    }
    // The simple list still works, and so does renaming.
    expect(await listed(admin, id)).toMatchObject({ name: "NetSuite", details: null });
    expect((await reviewer.call("PATCH", `/systems/${id}`, { name: "Oracle NetSuite" })).status).toBe(200);
    await turn(true);
    expect((await listed(admin, id)).details.category).toBe("ERP");
  });

  it("each work without Systems, and share people, teams, search and the home page", async () => {
    const id = await addSystem("NetSuite");
    const set = (modules: object) => admin.call("PATCH", "/organization", { modules });
    expect((await set({ artifacts: true, vendors: true })).status).toBe(204);
    const { counts } = (await admin.call("GET", "/overview")).body;
    expect(counts).toMatchObject({ systems: null, services: null, artifacts: 0, vendors: 0, people: 3 });
    for (const path of ["/artifacts", "/vendors", "/people", "/teams", `/systems/${id}`]) {
      expect((await admin.call("GET", path)).status, path).toBe(200);
    }
    // Nobody keeps the list of systems, so it isn't offered, but what an artifact was built on still has a page.
    for (const path of ["/export/systems", "/services", "/incidents", "/integrations"]) {
      expect((await admin.call("GET", path)).status, path).toBe(404);
    }
    expect(
      (await admin.call("POST", "/artifacts", { systemId: id, name: "Load approvals", type: "flow" })).status,
    ).toBe(201);
    const found = (await admin.call("GET", "/search?q=net")).body.map((h: { type: string }) => h.type);
    expect(found).not.toContain("system");
    expect((await admin.call("GET", "/getting-started")).body.show).toBe(false);
    await set({ artifacts: false, vendors: false });
    expect((await admin.call("GET", "/overview")).status).toBe(404);
  });

  it("are chosen during setup", async () => {
    await ownerDb.update(schema.organization).set({ onboardedAt: null }).where(eq(schema.organization.id, org.id));
    const finish = (json: object) => admin.call("POST", "/organization/onboarding", json);
    const input = { requireTwoStep: false, standards: [] };
    expect((await finish({ ...input, modules: ["nonsense"] })).status).toBe(400);
    expect((await finish({ ...input, modules: ["systems"] })).status).toBeLessThan(300);
    expect(await modules()).toEqual(["systems"]);
  });

  it("let a read token look things up, and no token change them", async () => {
    await turn(true);
    const id = await addSystem("NetSuite");
    const person = (await admin.call("POST", "/people", { name: "Lena" })).body.id;
    const tokenOf = async (scope: string) => {
      const { token } = (await admin.call("POST", "/tokens", { name: "x", scope })).body;
      return (method: string, path: string, json?: unknown) =>
        admin.call(method, path, json, { cookie: "", authorization: `Bearer ${token}` });
    };
    const read = await tokenOf("read");
    const idea = { name: "NetSuite sync", purpose: "p", audience: "x", ownerId: null, systems: [], ticketUrl: null };
    await admin.call("POST", "/requests", idea);
    expect((await admin.call("GET", "/search?q=netsuite")).body).toHaveLength(3);
    // Requests are closed to tokens, so they aren't in what a token finds.
    expect((await read("GET", "/search?q=netsuite")).body).toMatchObject([{ type: "app" }, { type: "system", id }]);
    expect((await read("GET", `/people/${person}`)).status).toBe(200);
    const write = await tokenOf("write");
    expect((await write("PATCH", "/organization", { modules: { systems: false } })).status).toBe(403);
    expect((await write("PATCH", `/people/${person}`, { name: "X" })).status).toBe(403);
    expect((await write("DELETE", `/people/${person}`)).status).toBe(403);
    expect((await write("PATCH", `/systems/${id}`, { category: "X" })).status).toBe(403);
  });
});

describe("a system's details", () => {
  let id: string;
  beforeEach(async () => {
    await turn(true);
    id = await addSystem("NetSuite");
  });

  it("start with sensible values when a scan or a form adds the system", async () => {
    expect(await listed(member, id)).toMatchObject({
      canRename: false,
      details: {
        kind: "system",
        lifecycle: "active",
        criticality: "medium",
        isPlatform: false,
        description: "",
        support: null,
        owners: [],
        canEdit: false,
      },
    });
  });

  it("are changed by admins, and the log leaves out what people typed", async () => {
    const team = (await admin.call("POST", "/teams", { name: "Finance" })).body.id;
    const input = {
      description: "Call Jo on 555-0100",
      vendorName: "Oracle",
      criticality: "critical",
      support: { kind: "email", contact: "help@ridgeline.example" },
      supportTeamId: team,
    };
    expect((await admin.call("PATCH", `/systems/${id}`, input)).status).toBe(200);
    const { supportTeamId, ...rest } = input;
    expect((await listed(admin, id)).details).toMatchObject({ ...rest, supportTeam: { id: team, name: "Finance" } });
    const event = await last();
    expect(event).toMatchObject({
      action: "system.updated",
      before: { criticality: "medium", supportTeam: null },
      after: { criticality: "critical", supportTeam: "Finance", supportKind: "email" },
    });
    expect(event.after.vendor).toBe("Oracle");
    expect([...event.after.changed].sort()).toEqual(["description", "supportContact"]);
    // The vendor's name is looked up when someone reads the log. Only its id is stored.
    const kept = await ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, org.id));
    expect(JSON.stringify(kept)).not.toMatch(/555-0100|help@|Oracle/);
    expect((await admin.call("PATCH", `/systems/${id}`, { support: null })).status).toBe(200);
    expect((await listed(admin, id)).details.support).toBeNull();
  });

  it("refuse what isn't valid", async () => {
    const bad = [
      {},
      { lifecycle: "old" },
      { url: "javascript:alert(1)" },
      { support: { kind: "form", contact: "help@ridgeline.example" } },
      { combine: true },
      { name: "Other", combine: true, category: "x" },
      { nameKey: "x" },
    ];
    for (const json of bad) expect((await admin.call("PATCH", `/systems/${id}`, json)).status).toBe(400);
    expect((await admin.call("PATCH", `/systems/${id}`, { kind: "service" })).status).toBe(404);
  });

  it("can be changed by the system's owners, for that system only", async () => {
    const other = await addSystem("Snowflake");
    expect((await member.call("PATCH", `/systems/${id}`, { category: "ERP" })).status).toBe(403);
    expect((await reviewer.call("PATCH", `/systems/${id}`, { category: "ERP" })).status).toBe(403);
    await makeOwner(member, id, "champion");
    expect(await listed(member, id)).toMatchObject({ canRename: true, details: { canEdit: true } });
    expect((await listed(member, id)).details.owners).toMatchObject([{ name: "Mia", kind: "champion" }]);
    expect((await member.call("PATCH", `/systems/${id}`, { category: "ERP", name: "Oracle NetSuite" })).status).toBe(
      200,
    );
    expect((await listed(member, id)).name).toBe("Oracle NetSuite");
    expect((await member.call("PATCH", `/systems/${other}`, { category: "Data" })).status).toBe(403);
    expect((await member.call("PATCH", `/systems/${other}`, { name: "Mine" })).status).toBe(403);
    expect((await member.call("PATCH", `/systems/${id}`, { name: "Snowflake", combine: true })).status).toBe(403);
  });

  it("aren't an owner's to change once they're removed, or the module is off", async () => {
    await makeOwner(member, id);
    await turn(false);
    expect((await member.call("PATCH", `/systems/${id}`, { name: "Mine" })).status).toBe(403);
    expect((await listed(member, id)).canRename).toBe(false);
    await turn(true);
    const { body } = await admin.call("GET", "/members");
    const { id: membership } = body.find((m: { email: string }) => m.email === member.email);
    await admin.call("DELETE", `/members/${membership}`);
    expect((await member.call("PATCH", `/systems/${id}`, { name: "Mine" })).status).toBe(403);
  });

  it("move along when two systems are combined, and fill only the blanks", async () => {
    const other = await addSystem("NetSuite ERP");
    await admin.call("PATCH", `/systems/${id}`, { category: "ERP" });
    await admin.call("PATCH", `/systems/${other}`, {
      category: "Finance",
      vendorName: "Oracle",
      support: { kind: "form", contact: "https://help.example/new" },
    });
    await makeOwner(member, id);
    await makeOwner(member, other);
    await makeOwner(reviewer, other);
    expect((await reviewer.call("PATCH", `/systems/${other}`, { name: "NetSuite", combine: true })).status).toBe(200);
    expect(await listed(admin, other)).toBeUndefined();
    const { details, apps } = await listed(admin, id);
    expect(apps).toHaveLength(2);
    expect(details).toMatchObject({
      category: "ERP",
      vendorName: "Oracle",
      support: { kind: "form", contact: "https://help.example/new" },
    });
    expect(details.owners.map((o: { name: string }) => o.name)).toEqual(["Mia", "Ravi"]);
  });
});

describe("search and the overview", () => {
  const find = async (who: Person, q: string) =>
    (await who.call("GET", `/search?q=${encodeURIComponent(q)}`)).body.map(
      (h: { type: string; name: string }) => `${h.type}: ${h.name}`,
    );
  const idea = (name: string) => ({ name, purpose: "p", audience: "x", ownerId: null, systems: [], ticketUrl: null });
  beforeEach(() => turn(true));

  it("find records by name, vendor or title, and take odd characters as they are", async () => {
    const id = await addSystem("NetSuite");
    await admin.call("PATCH", `/systems/${id}`, { vendorName: "Oracle" });
    await admin.call("POST", "/people", { name: "Lena", title: "Oracle lead" });
    await admin.call("POST", "/teams", { name: "Oracle admins" });
    expect(await find(member, "oracle")).toEqual(["system: NetSuite", "person: Lena", "team: Oracle admins"]);
    expect(await find(member, "net suite")).toContain("system: NetSuite");
    for (const q of ["%%", "__", "\\\\", "x", ""]) expect(await find(member, q)).toEqual([]);
    expect((await member.call("GET", `/search?q=${"x".repeat(101)}`)).status).toBe(400);
  });

  it("show members only the requests and findings they may open", async () => {
    await admin.call("POST", "/requests", idea("Dock planner"));
    await member.call("POST", "/requests", idea("Dock tracker"));
    expect(await find(member, "dock")).toEqual(["request: Dock tracker"]);
    expect(await find(reviewer, "dock")).toEqual(["request: Dock planner", "request: Dock tracker"]);

    const app = (await admin.call("POST", "/apps", { name: "Rates", riskTier: "team" })).body.id;
    const base = { organizationId: org.id, appId: app };
    const [scan] = await ownerDb
      .insert(schema.scan)
      .values({ ...base, status: "done", trigger: "manual", repoId: "1", fullName: "a/b", branch: "main", folder: "" })
      .returning();
    await ownerDb.insert(schema.finding).values({
      ...base,
      fingerprint: "f",
      category: "code",
      severity: "high",
      confidence: "high",
      ruleId: "r",
      title: "Dock door left open",
      message: "m",
      path: "a.ts",
      tools: ["opengrep"],
      state: "open",
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastScanId: scan?.id ?? "",
    });
    expect(await find(reviewer, "dock door")).toEqual(["finding: Dock door left open"]);
    expect(await find(member, "dock door")).toEqual([]);

    const seen = async (who: Person) => (await who.call("GET", "/overview")).body;
    const theirs = await seen(member);
    expect(theirs).toMatchObject({ counts: { apps: 1, findings: 0 }, waiting: [], activity: null });
    expect(theirs.appsWithoutOwner).toMatchObject({ total: 1, first: [{ name: "Rates" }] });
    const all = await seen(reviewer);
    expect(all.counts.findings).toBe(1);
    expect(all.waiting.map((r: { name: string }) => r.name).sort()).toEqual(["Dock planner", "Dock tracker"]);
    expect(all.activity).toHaveLength(5);
  });
});
