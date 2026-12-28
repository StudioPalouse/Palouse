import { schema } from "@palouse/db";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { client, join, newOrganization, ownerDb, PASSWORD, uniqueEmail } from "./helpers.ts";

type Someone = Awaited<ReturnType<typeof join>>;
let orgId: string;
let admin: Someone;
let member: Someone;
beforeAll(async () => {
  orgId = (await newOrganization()).id;
  admin = await join(orgId, "admin");
  member = await join(orgId, "member");
  await admin.call("PATCH", "/organization", { modules: { systems: true } });
});
const addPerson = async (input: object) => (await admin.call("POST", "/people", input)).body;
const addTeam = async (name: string) => (await admin.call("POST", "/teams", { name })).body.id as string;
const last = async () => (await admin.call("GET", "/audit")).body[0];

describe("people", () => {
  it("can own systems before they join, and keep them when they do", async () => {
    const email = uniqueEmail();
    const dana = await addPerson({ name: "Dana Ortiz", email });
    const systems = [{ name: "CRM", classification: "internal" }];
    const app = (await admin.call("POST", "/apps", { name: "Leads", riskTier: "team", ownerId: dana.id, systems }))
      .body;
    const system = app.systems[0].id;
    await ownerDb
      .insert(schema.systemOwner)
      .values({ organizationId: orgId, systemId: system, personId: dana.id, kind: "business" });
    const page = async (who: Someone) => (await who.call("GET", `/people/${dana.id}`)).body;
    expect(await page(member)).toMatchObject({
      access: "none",
      systems: [{ id: system, name: "CRM", kind: "business" }],
      apps: [{ id: app.id, name: "Leads" }],
    });

    const { link } = (await admin.call("POST", "/invitations", { email: email.toUpperCase(), role: "member" })).body;
    expect((await page(admin)).access).toBe("invited");
    // Invitations are for admins to see.
    expect((await page(member)).access).toBe("none");

    const token = new URL(link).hash.slice(1);
    await client()("POST", "/invitations/accept", { token, name: "Dana O.", password: PASSWORD });
    expect(await page(admin)).toMatchObject({ access: "member", name: "Dana Ortiz", systems: [{ id: system }] });
    expect((await admin.call("PATCH", `/people/${dana.id}`, { email: uniqueEmail() })).status).toBe(409);
    expect((await admin.call("PATCH", `/people/${dana.id}`, { title: "Sales lead" })).status).toBe(200);
  });

  it("are added by name by anyone, and changed by admins only", async () => {
    const team = await addTeam("Billing");
    const { status, body } = await member.call("POST", "/people", { name: "New owner" });
    expect(status).toBe(201);
    expect((await member.call("POST", "/people", { name: "X", title: "Boss" })).status).toBe(403);
    expect((await member.call("POST", "/teams", { name: "X", description: "Ours" })).status).toBe(403);
    expect((await member.call("PATCH", `/people/${body.id}`, { name: "X" })).status).toBe(403);
    expect((await member.call("DELETE", `/people/${body.id}`)).status).toBe(403);
    expect((await member.call("PATCH", `/teams/${team}`, { name: "X" })).status).toBe(403);
    expect((await member.call("DELETE", `/teams/${team}`)).status).toBe(403);
  });

  it("keep names, addresses and job titles out of the log", async () => {
    const team = await addTeam("Dispatch");
    const person = await addPerson({ name: "Lena Fox" });
    const email = uniqueEmail();
    await admin.call("PATCH", `/people/${person.id}`, { name: "Lena Wolf", email, title: "Dispatcher", teamId: team });
    const [row] = await ownerDb
      .select()
      .from(schema.auditEvent)
      .where(eq(schema.auditEvent.entityId, person.id))
      .orderBy(schema.auditEvent.seq)
      .offset(1);
    expect(JSON.stringify(row)).not.toMatch(/Lena|Dispatcher|example\.com/);
    // The team is stored as an id and shown by its name.
    expect(row?.after).toMatchObject({ teamId: team });
    expect(await last()).toMatchObject({
      action: "person.updated",
      entityName: "Lena Wolf",
      after: { team: "Dispatch", changed: expect.arrayContaining(["name", "email", "title"]) },
    });
  });

  it("can't share an email address", async () => {
    const email = uniqueEmail();
    await addPerson({ name: "One", email });
    expect((await member.call("POST", "/people", { name: "Again", email })).status).toBe(409);
    const two = await addPerson({ name: "Two" });
    const res = await admin.call("PATCH", `/people/${two.id}`, { email });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("already listed");
  });

  it("can't be deleted while something depends on them", async () => {
    const gone = (id: string) => admin.call("DELETE", `/people/${id}`);
    const { body: people } = await admin.call("GET", "/people");
    const me = people.find((p: { email: string }) => p.email === member.email);
    expect((await gone(me.id)).body.error).toContain("Members page");

    const person = await addPerson({ name: "Omar" });
    const app = (await admin.call("POST", "/apps", { name: "Yard map", riskTier: "team", ownerId: person.id })).body;
    expect((await gone(person.id)).body.error).toContain("Yard map");
    await admin.call("PATCH", `/apps/${app.id}`, { ownerId: null });
    const idea = { name: "Gate log", purpose: "p", audience: "x", ownerId: person.id, systems: [], ticketUrl: null };
    const request = (await admin.call("POST", "/requests", idea)).body;
    expect((await gone(person.id)).body.error).toContain("Gate log");
    const no = { version: request.version, decision: "decline", note: "Not now" };
    expect((await admin.call("POST", `/requests/${request.id}/decision`, no)).status).toBe(200);
    expect((await gone(person.id)).status).toBe(204);
    expect((await admin.call("GET", `/people/${person.id}`)).status).toBe(404);
    expect((await admin.call("GET", `/requests/${request.id}`)).body.owner).toBeNull();
    expect((await admin.call("GET", "/audit/verify")).body.ok).toBe(true);
  });

  it("stop being owners when they're deleted, and the log says so", async () => {
    const person = await addPerson({ name: "Pat" });
    const [system] = await ownerDb
      .insert(schema.system)
      .values({ organizationId: orgId, name: "Payroll", nameKey: "payroll" })
      .returning();
    await ownerDb
      .insert(schema.systemOwner)
      .values({ organizationId: orgId, systemId: system?.id ?? "", personId: person.id, kind: "technical" });
    expect((await admin.call("DELETE", `/people/${person.id}`)).status).toBe(204);
    const actions = (await admin.call("GET", "/audit")).body.slice(0, 2).map((e: { action: string }) => e.action);
    expect(actions).toEqual(["person.deleted", "system.owner_removed"]);
  });
});

describe("teams", () => {
  it("list their people and apps, and leave them behind when deleted", async () => {
    const team = await addTeam("Yard");
    const person = await addPerson({ name: "Quinn", teamId: team });
    const app = (await admin.call("POST", "/apps", { name: "Gates", riskTier: "team", teamId: team })).body;
    const systems = [{ name: "Gate control", classification: "internal" }];
    const system = (await admin.call("PATCH", `/apps/${app.id}`, { systems })).body.systems[0].id;
    await admin.call("PATCH", `/systems/${system}`, { supportTeamId: team });
    expect((await member.call("GET", `/teams/${team}`)).body).toMatchObject({
      name: "Yard",
      people: [{ id: person.id }],
      apps: [{ id: app.id }],
    });
    const inList = (await member.call("GET", "/teams")).body.find((t: { id: string }) => t.id === team);
    expect(inList).toMatchObject({ people: 1, apps: 1 });

    expect((await admin.call("DELETE", `/teams/${team}`)).status).toBe(204);
    expect((await admin.call("GET", `/teams/${team}`)).status).toBe(404);
    expect((await admin.call("GET", `/people/${person.id}`)).body.team).toBeNull();
    expect((await admin.call("GET", `/apps/${app.id}`)).body.team).toBeNull();
  });

  it("are renamed by admins, to a name nobody else has", async () => {
    const [one] = [await addTeam("North"), await addTeam("South")];
    expect((await admin.call("PATCH", `/teams/${one}`, { name: "South" })).status).toBe(409);
    expect((await admin.call("PATCH", `/teams/${one}`, { name: "West", description: "Call 555-0100" })).status).toBe(
      200,
    );
    const event = await last();
    expect(event).toMatchObject({ action: "team.updated", before: { name: "North" }, after: { name: "West" } });
    expect(JSON.stringify(event)).not.toContain("555-0100");
  });
});
