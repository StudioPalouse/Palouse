import { submissionEmail } from "@palouse/core";
import { schema } from "@palouse/db";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.ts";
import { handlers } from "../src/jobs.ts";
import { submissionMail } from "../src/mail.ts";
import { type Client, db, githubClient, join, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let owner: Person;
let member: Person;
let reviewer: Person;
let system: string;
let other: string;
const turn = (modules: object) => admin.call("PATCH", "/organization", { modules });
const personOf = async (who: Person) =>
  (await admin.call("GET", "/people")).body.find((p: { email: string }) => p.email === who.email).id as string;
const own = async (id: string, who: Person) =>
  admin.call("POST", `/systems/${id}/owners`, { personId: await personOf(who), kind: "business" });
beforeEach(async () => {
  org = await newOrganization();
  [admin, owner, member, reviewer] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "member", "Olive"),
    join(org.id, "member", "Mia"),
    join(org.id, "reviewer", "Ravi"),
  ]);
  await turn({ systems: true, services: true, vendors: true, use_cases: true, artifacts: true, incidents: true });
  system = (await admin.call("POST", "/systems", { name: "Power Platform", isPlatform: true })).body.id;
  other = (await admin.call("POST", "/systems", { name: "NetSuite" })).body.id;
  await own(system, owner);
});

const news = async (who: Person) =>
  (await who.call("GET", "/notifications")).body.notifications.map((n: { type: string }) => n.type);
const stored = () =>
  ownerDb
    .select()
    .from(schema.auditEvent)
    .where(eq(schema.auditEvent.organizationId, org.id))
    .orderBy(schema.auditEvent.seq);
const jobs = () => ownerDb.select().from(schema.job).where(eq(schema.job.organizationId, org.id));
const statuses = (path: string, people: Person[]) =>
  Promise.all(people.map(async (p) => (await p.call("GET", path)).status));
const token = async (who: Person, scope: string): Promise<Client> => {
  // Making a token needs two-step sign-in.
  await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, who.email));
  const { body } = await who.call("POST", "/tokens", { name: "x", scope });
  return (method, path, json) => who.call(method, path, json, { cookie: "", authorization: `Bearer ${body.token}` });
};

const KINDS = [
  { path: "/use-cases", make: (title: string) => ({ title, systemIds: [system] }), field: "title", type: "use_case" },
  { path: "/artifacts", make: (name: string) => ({ name, systemId: system }), field: "name", type: "artifact" },
] as const;

describe.each(KINDS)("$path", ({ path, make, field, type }) => {
  const send = async (who: Person, name = "Quiet plan") => (await who.call("POST", path, make(name))).body;
  const review = (who: { call: Client }, id: string, input: object) => who.call("POST", `${path}/${id}/review`, input);

  it("wait for the owner, are hidden when declined, and come back once they're sent again", async () => {
    const sent = await send(member);
    expect(sent).toMatchObject({ review: "pending", isYours: true, canEdit: true, canReview: false, version: 1 });
    // Everyone can see one that waits.
    const everyone = [admin, owner, member, reviewer];
    expect(await statuses(`${path}/${sent.id}`, everyone)).toEqual([200, 200, 200, 200]);
    expect(await news(owner)).toEqual(["submission_received"]);
    expect(await news(admin)).toEqual([]);
    expect((await owner.call("GET", "/submissions")).body).toMatchObject([
      { type, id: sent.id, name: "Quiet plan", submittedBy: "Mia" },
    ]);
    expect((await member.call("GET", "/submissions")).body).toEqual([]);
    expect((await admin.call("GET", "/overview")).body.submissions).toHaveLength(1);

    for (const who of [member, reviewer]) {
      expect((await review(who, sent.id, { decision: "approve", version: 1 })).status).toBe(403);
    }
    expect((await review(owner, sent.id, { decision: "decline", version: 1 })).status).toBe(400);
    expect((await review(owner, sent.id, { decision: "decline", version: 1, note: "  " })).status).toBe(400);
    const declined = await review(owner, sent.id, { decision: "decline", version: 1, note: "Say who pays" });
    expect(declined.status).toBe(204);
    expect(await statuses(`${path}/${sent.id}`, everyone)).toEqual([404, 404, 200, 404]);
    expect((await member.call("GET", `${path}/${sent.id}`)).body.reviewNote).toBe("Say who pays");
    expect(await news(member)).toEqual(["submission_declined"]);
    // Nowhere else either.
    const places = [path, "/search?q=quiet", "/overview", "/submissions", `/systems/${system}`, "/notifications"];
    for (const who of [admin, owner, reviewer]) {
      for (const place of [...places, ...(who === owner ? [] : ["/audit"])]) {
        const res = await who.call("GET", place);
        expect([place, res.status, JSON.stringify(res.body).includes("Quiet plan")]).toEqual([place, 200, false]);
      }
      expect((await who.call("PATCH", `${path}/${sent.id}`, { [field]: "x" })).status).toBe(404);
      expect((await who.call("DELETE", `${path}/${sent.id}`)).status).toBe(404);
      expect((await review(who, sent.id, { decision: "approve", version: 1 })).status).toBe(404);
    }
    expect((await member.call("GET", "/search?q=quiet")).body).toMatchObject([{ type, id: sent.id }]);

    const again = await member.call("PATCH", `${path}/${sent.id}`, { [field]: "Clear plan" });
    expect(again.body).toMatchObject({ review: "pending", reviewNote: null, version: 2 });
    expect((await news(owner))[0]).toBe("submission_received");
    expect((await review(owner, sent.id, { decision: "approve", version: 1 })).status).toBe(409);
    expect((await review(owner, sent.id, { decision: "approve", version: 2 })).status).toBe(204);
    expect((await review(admin, sent.id, { decision: "approve", version: 2 })).status).toBe(409);
    expect(await statuses(`${path}/${sent.id}`, everyone)).toEqual([200, 200, 200, 200]);
    // It isn't the author's to change anymore.
    expect((await member.call("PATCH", `${path}/${sent.id}`, { [field]: "x" })).status).toBe(403);
    expect((await member.call("DELETE", `${path}/${sent.id}`)).status).toBe(403);
    expect((await owner.call("PATCH", `${path}/${sent.id}`, { [field]: "Better plan" })).status).toBe(200);

    const log = (await stored()).filter((e) => e.entityType === type);
    expect(log.map((e) => e.action)).toEqual(
      ["submitted", "declined", "resent", "approved", "updated"].map((a) => `${type}.${a}`),
    );
    expect(JSON.stringify(log)).not.toMatch(/plan|pays|Mia|Olive/);
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({ entityName: "Better plan" });
  });

  it("from an owner or an admin are on the list at once, but not from their token", async () => {
    for (const who of [owner, admin]) expect((await send(who)).review).toBe("approved");
    expect((await send(reviewer)).review).toBe("pending");
    const script = await token(owner, "write");
    const made = await script("POST", path, make("By script"));
    expect([made.status, made.body.review]).toEqual([201, "pending"]);
    for (const [method, rest, json] of [
      ["POST", "/review", { decision: "approve", version: 1 }],
      ["PATCH", "", { [field]: "x" }],
      ["DELETE", ""],
    ] as const) {
      expect((await script(method, `${path}/${made.body.id}${rest}`, json)).status).toBe(403);
    }
    expect((await script("GET", "/submissions")).status).toBe(403);
    expect((await (await token(member, "read"))("GET", path)).body).toHaveLength(4);
    expect((await (await token(member, "read"))("POST", path, make("x"))).status).toBe(403);
  });

  it("tell nobody when whoever sent them could have approved them", async () => {
    for (const who of [owner, admin]) await send(who);
    for (const who of [owner, admin]) expect(await news(who)).toEqual([]);
  });

  it("wait for an admin when nobody who signs in owns the system", async () => {
    await admin.call("DELETE", `/systems/${system}/owners/${await ownerRow()}`);
    const lena = (await admin.call("POST", "/people", { name: "Lena" })).body.id;
    await admin.call("POST", `/systems/${system}/owners`, { personId: lena, kind: "admin" });
    const { id } = await send(member);
    expect(await news(admin)).toEqual(["submission_received"]);
    expect(await news(owner)).toEqual([]);
    expect((await review(owner, id, { decision: "approve", version: 1 })).status).toBe(403);
    expect((await review(admin, id, { decision: "approve", version: 1 })).status).toBe(204);
    expect(await news(member)).toEqual(["submission_approved"]);
  });

  it("can be taken back by whoever sent them, and only by them or a reviewer", async () => {
    const [one, two] = [await send(member), await send(member)];
    expect((await reviewer.call("DELETE", `${path}/${one.id}`)).status).toBe(403);
    expect((await member.call("DELETE", `${path}/${one.id}`)).status).toBe(204);
    // The news about it goes with it.
    expect(await news(owner)).toEqual(["submission_received"]);
    expect((await owner.call("DELETE", `${path}/${two.id}`)).status).toBe(204);
  });

  it("are decided once, however many people answer", async () => {
    const { id } = await send(member);
    const tries = await Promise.all(
      [admin, owner, admin, owner].map((who) => review(who, id, { decision: "approve", version: 1 })),
    );
    expect(tries.map((t) => t.status).sort()).toEqual([204, 409, 409, 409]);
  });

  it("have a limit on how many can wait", async () => {
    const me = (await member.call("GET", "/me")).body.user.id;
    const base = { organizationId: org.id, reviewStatus: "pending", submittedBy: me } as const;
    const rows = Array.from({ length: 25 }, (_, i) => i);
    await ownerDb.insert(schema.useCase).values(rows.map((i) => ({ ...base, title: `u${i}` })));
    await ownerDb.insert(schema.artifact).values(rows.map((i) => ({ ...base, name: `a${i}`, systemId: system })));
    expect((await member.call("POST", path, make("One more"))).status).toBe(409);
    expect((await owner.call("POST", path, make("Fine"))).status).toBe(201);
  });

  it("refuse passwords and keys", async () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    expect((await member.call("POST", path, { ...make("x"), description: key })).status).toBe(400);
    const { id } = await send(member);
    expect((await member.call("PATCH", `${path}/${id}`, { description: key })).status).toBe(400);
    expect((await review(owner, id, { decision: "decline", version: 1, note: key })).status).toBe(400);
  });

  it("email the reviewers without saying what's in them", async () => {
    const { id } = await send(member);
    const [job] = await jobs();
    expect(job?.type).toBe("submission_email");
    const { notificationId = "" } = (job?.payload ?? {}) as { notificationId?: string };
    const about = await submissionEmail(db, org.id, notificationId);
    expect(about).toMatchObject({ to: owner.email, type: "submission_received", organization: "Test Org" });
    if (!about) throw new Error("Nothing to send");
    const mail = submissionMail({ ...about, url: `https://palouse.example${about.path}` });
    expect(mail.text).toContain(`${path}/${id}`);
    expect(JSON.stringify(mail)).not.toMatch(/Quiet|Mia|Olive|Power/);
    // Another organization's worker can't read it.
    expect(await submissionEmail(db, (await newOrganization()).id, notificationId)).toBeNull();
    // There's nothing to say once someone answered.
    await review(admin, id, { decision: "approve", version: 1 });
    expect(await submissionEmail(db, org.id, notificationId)).toBeNull();
    const run = handlers(db, config, githubClient).submission_email;
    await expect(run?.({ ...job, payload: { notificationId } } as never, {} as never)).resolves.toBeUndefined();
  });
});

async function ownerRow() {
  const { owners } = (await admin.call("GET", `/systems/${system}`)).body.details;
  return owners[0].id;
}

describe("use cases", () => {
  it("can be reviewed by an owner of any system they name, and keep links that are hidden from the editor", async () => {
    const hidden = (await member.call("POST", "/artifacts", { name: "Draft bot", systemId: system })).body;
    const made = await member.call("POST", "/use-cases", {
      title: "Invoices",
      systemIds: [other, system],
      artifactIds: [hidden.id],
    });
    await owner.call("POST", `/artifacts/${hidden.id}/review`, { decision: "decline", version: 1, note: "No" });
    expect((await owner.call("GET", `/use-cases/${made.body.id}`)).body).toMatchObject({
      artifacts: [],
      canReview: true,
    });
    await owner.call("PATCH", `/use-cases/${made.body.id}`, { systemIds: [system], artifactIds: [] });
    const mine = (await member.call("GET", `/use-cases/${made.body.id}`)).body;
    expect(mine.artifacts).toMatchObject([{ name: "Draft bot" }]);
    expect(mine.systems).toMatchObject([{ name: "Power Platform" }]);
    // Nobody can link one they can't see, and the answer is the same as for one that isn't there.
    const link = await owner.call("PATCH", `/use-cases/${made.body.id}`, { artifactIds: [hidden.id] });
    expect(link.status).toBe(400);
  });

  it("are approved at once for an owner of one of their systems", async () => {
    const made = await owner.call("POST", "/use-cases", { title: "Invoices", systemIds: [other, system] });
    expect(made.body.review).toBe("approved");
  });

  it("tell the next owner when a waiting one moves to their system", async () => {
    await own(other, reviewer);
    const { id } = (await member.call("POST", "/use-cases", { title: "Invoices", systemIds: [system] })).body;
    expect(await news(reviewer)).toEqual([]);
    await member.call("PATCH", `/use-cases/${id}`, { systemIds: [system, other] });
    expect(await news(reviewer)).toEqual(["submission_received"]);
    expect(await news(owner)).toEqual(["submission_received"]);
  });

  it("stay with their owner: nobody can edit themselves out of an approved one", async () => {
    const { id } = (await owner.call("POST", "/use-cases", { title: "Invoices", systemIds: [system] })).body;
    expect((await owner.call("PATCH", `/use-cases/${id}`, { systemIds: [other] })).status).toBe(403);
    expect((await owner.call("PATCH", `/use-cases/${id}`, { systemIds: [system, other] })).status).toBe(200);
  });

  it("show on their team's page, and stay when the team goes", async () => {
    const team = (await admin.call("POST", "/teams", { name: "Finance" })).body.id;
    const { id } = (await admin.call("POST", "/use-cases", { title: "Invoices", teamId: team })).body;
    expect((await member.call("GET", `/teams/${team}`)).body.useCases).toMatchObject([{ id, name: "Invoices" }]);
    expect((await admin.call("DELETE", `/teams/${team}`)).status).toBe(204);
    expect((await admin.call("GET", `/use-cases/${id}`)).body.team).toBeNull();
  });
});

describe("artifacts", () => {
  it("are on their owner's page, and on the Overview while they have none", async () => {
    const lena = (await admin.call("POST", "/people", { name: "Lena" })).body.id;
    const make = async (name: string, more = {}) =>
      (await admin.call("POST", "/artifacts", { name, systemId: system, ...more })).body.id;
    await make("Hers", { ownerId: lena });
    const nobodys = await make("Nobody's");
    await make("Gone", { status: "retired" });
    expect((await member.call("GET", `/people/${lena}`)).body.artifacts).toMatchObject([{ name: "Hers" }]);
    const without = async () => (await member.call("GET", "/overview")).body.artifactsWithoutOwner;
    expect(await without()).toEqual({ total: 1, first: [{ id: nobodys, name: "Nobody's" }] });
    await turn({ artifacts: false });
    expect(await without()).toEqual({ total: 0, first: [] });
    expect((await member.call("GET", `/people/${lena}`)).body.artifacts).toBeNull();
  });

  const add = async (who: Person, json: object = {}) =>
    (await who.call("POST", "/artifacts", { name: "Approvals", systemId: system, ...json })).body;

  it("only move to a system their editor owns, unless they're still waiting", async () => {
    const { id } = await add(owner);
    expect((await owner.call("PATCH", `/artifacts/${id}`, { systemId: other })).status).toBe(403);
    expect((await admin.call("PATCH", `/artifacts/${id}`, { systemId: other })).status).toBe(200);
    const waiting = await add(member);
    expect((await owner.call("PATCH", `/artifacts/${waiting.id}`, { systemId: other })).status).toBe(403);
    const moved = await member.call("PATCH", `/artifacts/${waiting.id}`, { systemId: other });
    expect(moved.body).toMatchObject({ review: "pending", system: { name: "NetSuite" } });
    expect(await news(admin)).toEqual(["submission_received"]);
  });

  it("can be registered as an app once, by someone who can change them", async () => {
    const { id } = await add(member);
    const register = (who: Person) =>
      who.call("POST", "/apps", { name: "Approvals app", riskTier: "team", artifactId: id });
    expect((await register(admin)).status).toBe(409);
    await owner.call("POST", `/artifacts/${id}/review`, { decision: "approve", version: 1 });
    expect((await register(member)).status).toBe(403);
    const app = (await register(owner)).body;
    expect((await member.call("GET", `/artifacts/${id}`)).body.app).toEqual({ id: app.id, name: "Approvals app" });
    expect((await register(admin)).status).toBe(409);
    // What was refused left no app behind.
    expect((await admin.call("GET", "/apps")).body).toHaveLength(1);
    const script = await token(owner, "write");
    const late = await add(owner, { name: "Second" });
    const byToken = { name: "X", riskTier: "team", artifactId: late.id };
    expect((await script("POST", "/apps", byToken)).status).toBe(403);
  });

  it("lose their owner when that person is deleted", async () => {
    const lena = (await admin.call("POST", "/people", { name: "Lena" })).body.id;
    const { id } = await add(owner, { ownerId: lena });
    expect((await admin.call("DELETE", `/people/${lena}`)).status).toBe(204);
    expect((await admin.call("GET", `/artifacts/${id}`)).body.owner).toBeNull();
  });

  it("on a service are hidden while services are off", async () => {
    const service = (await admin.call("POST", "/systems", { name: "Help desk", kind: "service" })).body.id;
    const { id } = await add(admin, { systemId: service });
    await turn({ services: false });
    expect((await admin.call("GET", `/artifacts/${id}`)).status).toBe(404);
    expect((await admin.call("GET", "/search?q=approvals")).body).toEqual([]);
    await turn({ services: true });
    expect((await admin.call("GET", `/artifacts/${id}`)).status).toBe(200);
  });

  it("keep their system from being deleted, and a hidden one isn't named", async () => {
    const waiting = await add(member);
    const refused = await admin.call("DELETE", `/systems/${system}`);
    expect(refused.status).toBe(409);
    expect(refused.body.message ?? refused.body.error).toContain("Approvals");
    await turn({ artifacts: false });
    const off = await admin.call("DELETE", `/systems/${system}`);
    expect([off.status, JSON.stringify(off.body).includes("Approvals")]).toEqual([409, false]);
    await turn({ artifacts: true });
    await owner.call("POST", `/artifacts/${waiting.id}/review`, { decision: "decline", version: 1, note: "No" });
    await admin.call("POST", "/use-cases", { title: "Invoices", systemIds: [system] });
    // A declined one can't stand in the way of something an admin can't see.
    expect((await admin.call("DELETE", `/systems/${system}`)).status).toBe(204);
    expect((await member.call("GET", "/artifacts")).body).toEqual([]);
    expect((await admin.call("GET", "/use-cases")).body).toMatchObject([{ title: "Invoices", systems: [] }]);
  });
});

describe("combining two systems", () => {
  it("moves use cases, artifacts and what incidents mean for them", async () => {
    const used = (await admin.call("POST", "/use-cases", { title: "Both", systemIds: [system, other] })).body.id;
    const one = (await admin.call("POST", "/use-cases", { title: "One", systemIds: [system] })).body.id;
    const made = (await admin.call("POST", "/artifacts", { name: "Flow", systemId: system })).body.id;
    const both = (await admin.call("POST", "/incidents", { title: "Both" })).body.id;
    const only = (await admin.call("POST", "/incidents", { title: "Only" })).body.id;
    const set = (id: string, on: string, json: object) => admin.call("PUT", `/incidents/${id}/impacts/${on}`, json);
    await set(both, system, { impact: "affected", notes: "Reset the keys", vendorResponse: "Patched" });
    await set(both, other, { impact: "mitigated", vendorResponse: "Kept" });
    await set(only, system, { impact: "affected" });
    const merged = await admin.call("PATCH", `/systems/${system}`, { name: "NetSuite", combine: true });
    expect(merged.status).toBe(200);
    const page = (await admin.call("GET", `/systems/${other}`)).body;
    expect(page.useCases.map((u: { id: string }) => u.id).sort()).toEqual([used, one].sort());
    expect(page.artifacts).toMatchObject([{ id: made }]);
    expect(page.incidents).toHaveLength(2);
    expect((await admin.call("GET", `/incidents/${both}`)).body.impacts).toMatchObject([
      { system: { id: other }, impact: "mitigated", vendorResponse: "Kept", notes: "Reset the keys" },
    ]);
    const left = await ownerDb
      .select()
      .from(schema.useCaseSystem)
      .where(and(eq(schema.useCaseSystem.organizationId, org.id), eq(schema.useCaseSystem.systemId, system)));
    expect(left).toEqual([]);
  });
});

describe("incidents", () => {
  const add = async (json: object = {}) => (await admin.call("POST", "/incidents", { title: "Breach", ...json })).body;
  const vendorWith = async (...names: string[]) => {
    const vendorId = (await admin.call("POST", "/vendors", { name: "Oracle" })).body.id;
    for (const name of names) await admin.call("POST", "/systems", { name, vendorName: "Oracle" });
    return vendorId as string;
  };

  it("are added, changed and deleted by admins only", async () => {
    const { id } = await add();
    for (const who of [owner, member, reviewer]) {
      expect((await who.call("POST", "/incidents", { title: "x" })).status).toBe(403);
      expect((await who.call("PATCH", `/incidents/${id}`, { title: "x" })).status).toBe(403);
      expect((await who.call("DELETE", `/incidents/${id}`)).status).toBe(403);
      expect((await who.call("GET", `/incidents/${id}`)).body.canEdit).toBe(false);
    }
    expect((await admin.call("POST", "/incidents", { title: "x", occurredOn: "June 3" })).status).toBe(400);
    expect((await admin.call("DELETE", `/incidents/${id}`)).status).toBe(204);
    expect(JSON.stringify((await stored()).filter((e) => e.entityType === "incident"))).not.toContain("Breach");
  });

  it("start with the vendor's systems that are in use", async () => {
    const vendorId = await vendorWith("Payroll", "Old payroll");
    const old = (await admin.call("GET", "/systems")).body.find((s: { name: string }) => s.name === "Old payroll").id;
    await admin.call("PATCH", `/systems/${old}`, { lifecycle: "retired" });
    const made = await add({ vendorId });
    expect(made).toMatchObject({ systems: 1, unknown: 1, affected: 0, status: "investigating", severity: "medium" });
    expect(made.impacts).toMatchObject([{ system: { name: "Payroll" }, impact: "unknown" }]);
    expect((await member.call("GET", `/vendors/${vendorId}`)).body.incidents).toMatchObject([{ name: "Breach" }]);
    expect((await member.call("GET", "/overview")).body.incidents).toHaveLength(1);
    // The incident stays when the vendor goes.
    expect((await admin.call("DELETE", `/vendors/${vendorId}`)).status).toBe(204);
    expect((await admin.call("GET", `/incidents/${made.id}`)).body.vendor).toBeNull();
  });

  it("let an owner say what one means for their own system, and no other", async () => {
    const { id } = await add();
    const set = (who: Person, on: string, json: object = { impact: "affected", notes: "Call Jo" }) =>
      who.call("PUT", `/incidents/${id}/impacts/${on}`, json);
    expect((await set(member, system)).status).toBe(403);
    expect((await set(reviewer, system)).status).toBe(403);
    expect((await set(owner, other)).status).toBe(403);
    expect((await set(owner, system)).body).toMatchObject({ systems: 1, affected: 1, impacts: [{ canEdit: true }] });
    await set(owner, system, { impact: "mitigated" });
    expect((await admin.call("GET", `/systems/${system}`)).body.incidents).toMatchObject([
      { name: "Breach", impact: "mitigated" },
    ]);
    const log = (await stored()).filter((e) => e.action === "incident.impact_set");
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ before: { impact: "affected" }, after: { impact: "mitigated" } });
    expect(JSON.stringify(log)).not.toContain("Call Jo");
    expect((await member.call("DELETE", `/incidents/${id}/impacts/${system}`)).status).toBe(403);
    expect((await owner.call("DELETE", `/incidents/${id}/impacts/${system}`)).status).toBe(204);
    expect((await owner.call("DELETE", `/incidents/${id}/impacts/${system}`)).status).toBe(404);
  });

  it("remember when they were resolved, until they're opened again", async () => {
    const { id } = await add();
    const change = async (json: object) => (await admin.call("PATCH", `/incidents/${id}`, json)).body.resolvedAt;
    const at = await change({ status: "resolved" });
    expect(at).not.toBeNull();
    expect(await change({ title: "Bigger breach" })).toBe(at);
    expect((await admin.call("GET", "/overview")).body.incidents).toEqual([]);
    expect(await change({ status: "monitoring" })).toBeNull();
  });
});
