import { askToJoin } from "@palouse/core";
import { schema } from "@palouse/db";
import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { client, db, invite, join, newOrganization, ownerDb, PASSWORD, uniqueEmail } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let boss: Person;
const entries = (organizationId: string) =>
  ownerDb
    .select()
    .from(schema.auditEvent)
    .where(eq(schema.auditEvent.organizationId, organizationId))
    .orderBy(asc(schema.auditEvent.seq));
const log = async () => (await boss.call("GET", "/audit")).body as Record<string, unknown>[];
const latest = async (action: string) => (await log()).find((e) => e.action === action);
const verifies = async () => (await boss.call("GET", "/audit/verify")).body.ok;

beforeAll(async () => {
  org = await newOrganization("Orchard");
  boss = await join(org.id, "admin", "Bodil Bossname");
});

describe("people in the activity log", () => {
  it("are kept as ids and shown by name", async () => {
    const domain = `orchard-${org.id}.example`;
    await ownerDb.update(schema.organization).set({ domain }).where(eq(schema.organization.id, org.id));
    const { call } = boss;
    const invited = `ingrid-${uniqueEmail()}`;
    const { id } = (await call("POST", "/invitations", { email: invited, role: "member" })).body.invitation;
    expect(await latest("member.invited")).toMatchObject({ actorName: "Bodil Bossname", entityName: invited });
    await call("DELETE", `/invitations/${id}`);
    expect(await latest("invitation.revoked")).toMatchObject({ entityName: invited });

    const asker = `asta@${domain}`;
    await askToJoin(db, asker);
    expect(await latest("member.asked")).toMatchObject({ actorName: asker, entityName: "Orchard" });

    const joining = `jorunn-${uniqueEmail()}`;
    const token = await invite(org.id, joining, "member");
    await client()("POST", "/invitations/accept", { token, name: "Jorunn Joinname", password: PASSWORD });
    expect(await latest("member.joined")).toMatchObject({ actorName: "Jorunn Joinname", actorEmail: joining });
    const members = (await call("GET", "/members")).body as { id: string; email: string }[];
    const them = members.find((m) => m.email === joining)?.id;
    await call("PATCH", `/members/${them}`, { role: "reviewer" });
    expect(await latest("member.role_changed")).toMatchObject({ entityName: "Jorunn Joinname" });
    await call("DELETE", `/members/${them}`);
    // Still says who, after they left.
    expect(await latest("member.removed")).toMatchObject({ entityName: "Jorunn Joinname" });

    const listed = `pernille-${uniqueEmail()}`;
    const person = (await call("POST", "/people", { name: "Pernille Personname", email: listed })).body;
    expect(await latest("person.created")).toMatchObject({ entityName: "Pernille Personname" });
    const app = (await call("POST", "/apps", { name: "Press", riskTier: "team", ownerId: person.id })).body;
    expect(await latest("app.registered")).toMatchObject({ after: { owner: "Pernille Personname" } });
    await call("PATCH", `/apps/${app.id}`, { ownerId: null });
    expect(await latest("app.updated")).toMatchObject({
      before: { owner: "Pernille Personname" },
      after: { owner: null },
    });

    const stored = await entries(org.id);
    expect(new Set(stored.map((e) => e.action)).size).toBeGreaterThanOrEqual(9);
    const text = JSON.stringify(stored);
    for (const email of [invited, asker, joining, listed, boss.email]) expect(text).not.toContain(email);
    expect(text).not.toMatch(/Bossname|Joinname|Personname/);
    expect(await verifies()).toBe(true);
  });

  it("can be erased, and the log still verifies", async () => {
    const leaving = await join(org.id, "reviewer", "Lone Leavername");
    await leaving.call("POST", "/apps", { name: "Left behind", riskTier: "team" });
    const made = async () => (await log()).find((e) => e.entityName === "Left behind");
    expect(await made()).toMatchObject({ actorName: "Lone Leavername", actorEmail: leaving.email });
    await ownerDb.delete(schema.user).where(eq(schema.user.email, leaving.email));
    expect(await made()).toMatchObject({ actorName: "Someone who left", actorEmail: null });
    expect(await verifies()).toBe(true);
  });

  it("says when a token did it, and notices if that's taken out", async () => {
    const { token } = (await boss.call("POST", "/tokens", { name: "Nightly", scope: "write" })).body;
    await client()("POST", "/apps", { name: "By token", riskTier: "team" }, { authorization: `Bearer ${token}` });
    const entry = (await log()).find((e) => e.entityName === "By token");
    expect(entry?.actorName).toBe("Bodil Bossname (token: Nightly)");
    const here = eq(schema.auditEvent.id, String(entry?.id));
    await ownerDb.update(schema.auditEvent).set({ actorToken: null }).where(here);
    expect(await verifies()).toBe(false);
    await ownerDb.update(schema.auditEvent).set({ actorToken: "Nightly" }).where(here);
    expect(await verifies()).toBe(true);
  });
});

describe("an entry from before names were left out", () => {
  it("still shows its names, and still verifies with newer ones after it", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    await ownerDb.insert(schema.organization).values({ id, name: "Older", slug: `older-${Date.now()}` });
    await ownerDb.insert(schema.auditEvent).values({
      id: "11111111-1111-4111-8111-111111111111",
      organizationId: id,
      seq: 1,
      at: new Date("2026-12-20T10:00:00.000Z"),
      actorUserId: "old-user",
      actorName: "Olive Oldname",
      action: "member.role_changed",
      entityType: "member",
      entityId: "22222222-2222-4222-8222-222222222222",
      entityName: "Otto Oldname",
      before: { role: "member" },
      after: { role: "admin" },
      prevHash: "0".repeat(64),
      // Made by the code that wrote these, not by today's.
      hash: "129e46850b941d64bc21fd7edcb3b544b8336dc8ff3a5cceaabe2815dbbdf818",
    });
    const admin = await join(id, "admin");
    await admin.call("POST", "/teams", { name: "New" });
    const { body } = await admin.call("GET", "/audit");
    expect(body.at(-1)).toMatchObject({ actorName: "Olive Oldname", entityName: "Otto Oldname" });
    expect((await admin.call("GET", "/audit/verify")).body).toMatchObject({ ok: true });
  });
});
