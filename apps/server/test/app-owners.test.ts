import { APP_REVIEW, askAboutApp } from "@palouse/core";
import { schema, withScope } from "@palouse/db";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, db, join, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
type News = { type: string; detail: string | null; read: boolean; app: { id: string } | null };
const DAY = 86_400_000;
const inDays = (days: number, from = Date.now()) => new Date(from + days * DAY);
let org: { id: string };
let admin: Person;
let second: Person;
let owner: Person;
let member: Person;

const personId = async (who: Person) =>
  (await admin.call("GET", "/people")).body.find((p: { email: string }) => p.email === who.email).id as string;
const memberId = async (who: Person) =>
  (await admin.call("GET", "/members")).body.find((m: { email: string }) => m.email === who.email).id as string;
const make = async (ownerId: string | null, riskTier = "team", name = "Invoice matcher") => {
  const res = await admin.call("POST", "/apps", { name, riskTier, ownerId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const see = async (id: string, call: Client = admin.call) => (await call("GET", `/apps/${id}`)).body;
const rowOf = async (id: string) => {
  const [row] = await ownerDb.select().from(schema.app).where(eq(schema.app.id, id));
  if (!row) throw new Error("No such app");
  return row;
};
const plans = async (id: string) =>
  (
    await ownerDb
      .select()
      .from(schema.job)
      .where(and(eq(schema.job.organizationId, org.id), eq(schema.job.type, APP_REVIEW)))
  ).filter((j) => j.payload.appId === id);
/** What the job does, as if it ran that many days from the app's date. */
const runAt = async (id: string, days: number) => {
  const { reviewDueAt } = await rowOf(id);
  await withScope(db, { organizationId: org.id }, (tx) =>
    askAboutApp(tx, { organizationId: org.id, payload: { appId: id } }, inDays(days, reviewDueAt.getTime())),
  );
};
/** Moves the date, as if that much time had passed. */
const dueDay = (id: string, days: number) =>
  ownerDb
    .update(schema.app)
    .set({ reviewDueAt: inDays(days) })
    .where(eq(schema.app.id, id));
/** What someone still has to answer. */
const asked = async (who: Person) =>
  ((await who.call("GET", "/notifications")).body.notifications as News[])
    .filter((n) => !n.read && n.type.startsWith("app_review"))
    .map((n) => [n.type, n.detail]);

beforeEach(async () => {
  org = await newOrganization();
  [admin, second, owner, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "admin", "Ben"),
    join(org.id, "member", "Oona"),
    join(org.id, "member", "Mia"),
  ]);
});

describe("asking whether an app is still needed", () => {
  it.each([
    ["personal", 365],
    ["team", 180],
    ["business-critical", 90],
  ])("gives a %s app %i days, and plans the first ask two weeks before", async (tier, days) => {
    const id = await make(null, tier);
    const { reviewDueAt } = await rowOf(id);
    expect(Math.round((reviewDueAt.getTime() - Date.now()) / DAY)).toBe(days);
    const [plan, ...more] = await plans(id);
    expect(more).toEqual([]);
    expect(plan?.runAt).toEqual(inDays(-14, reviewDueAt.getTime()));
  });

  it("asks the owner three times, and all admins with the last one", async () => {
    const id = await make(await personId(owner));
    await runAt(id, -15);
    expect(await asked(owner)).toEqual([]);
    await runAt(id, -14);
    expect(await asked(owner)).toEqual([["app_review_soon", null]]);
    await runAt(id, -13);
    expect(await asked(owner)).toHaveLength(1);
    await runAt(id, 0);
    expect(await asked(owner)).toEqual([["app_review_due", null]]);
    expect([await asked(admin), await asked(second)]).toEqual([[], []]);
    await runAt(id, 7);
    expect(await asked(owner)).toEqual([["app_review_late", null]]);
    for (const who of [admin, second]) expect(await asked(who)).toEqual([["app_review_late", "no_answer"]]);
    expect(await asked(member)).toEqual([]);
    await runAt(id, 30);
    expect(await asked(admin)).toHaveLength(1);
    expect(await plans(id)).toHaveLength(3);
  });

  it("asks once after a long stop, with the newest step", async () => {
    const id = await make(await personId(owner));
    await runAt(id, 40);
    expect(await asked(owner)).toEqual([["app_review_late", null]]);
  });

  it("asks all admins from the start when nobody can answer as the owner", async () => {
    const nobody = await make(null);
    await runAt(nobody, -14);
    for (const who of [admin, second]) expect(await asked(who)).toEqual([["app_review_soon", "no_owner"]]);
    await admin.call("POST", `/apps/${nobody}/confirm`);

    const { id: named } = (await admin.call("POST", "/people", { name: "No login" })).body;
    await runAt(await make(named, "team", "Second"), -14);
    expect(await asked(second)).toContainEqual(["app_review_soon", "no_account"]);

    const third = await make(await personId(owner), "team", "Third");
    await admin.call("DELETE", `/members/${await memberId(owner)}`);
    await runAt(third, -14);
    expect(await asked(second)).toContainEqual(["app_review_soon", "owner_left"]);
  });

  it("is settled for everyone by the first answer", async () => {
    const id = await make(await personId(owner));
    await dueDay(id, -8);
    await runAt(id, 8);
    expect(await asked(second)).toHaveLength(1);
    expect((await see(id, owner.call)).review).toMatchObject({ state: "late", canConfirm: true, confirmedAt: null });
    const { status, body } = await owner.call("POST", `/apps/${id}/confirm`);
    expect(status).toBe(200);
    expect(body.review.state).toBe("later");
    expect(Math.round((new Date(body.review.dueAt).getTime() - Date.now()) / DAY)).toBe(180);
    for (const who of [owner, admin, second]) expect(await asked(who)).toEqual([]);
    expect((await second.call("POST", `/apps/${id}/confirm`)).status).toBe(409);
    const [entry] = (await admin.call("GET", "/audit")).body;
    expect(entry).toMatchObject({ action: "app.confirmed", entityId: id });
  });

  it("takes an answer only from the owner or an admin, and never from a token", async () => {
    const reviewer = await join(org.id, "reviewer");
    const id = await make(await personId(owner));
    await dueDay(id, 3);
    expect((await see(id, reviewer.call)).review.canConfirm).toBe(false);
    expect((await see(id, member.call)).review).toBeNull();
    for (const who of [reviewer, member]) expect((await who.call("POST", `/apps/${id}/confirm`)).status).toBe(403);
    await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, admin.email));
    const { token } = (await admin.call("POST", "/tokens", { name: "t", scope: "write" })).body;
    const bearer = { cookie: "", authorization: `Bearer ${token}` };
    expect((await admin.call("POST", `/apps/${id}/confirm`, undefined, bearer)).status).toBe(403);
    expect((await rowOf(id)).reviewedAt).toBeNull();
  });

  it("asks a new owner right away, and gives them a week", async () => {
    const id = await make(await personId(owner));
    await dueDay(id, -8);
    await runAt(id, 8);
    await admin.call("PATCH", `/apps/${id}`, { ownerId: await personId(member) });
    expect(await asked(owner)).toEqual([]);
    expect(await asked(second)).toEqual([]);
    expect(await asked(member)).toEqual([["app_review_due", null]]);
    const later = (await plans(id)).filter((p) => p.runAt > inDays(6) && p.runAt < inDays(8));
    expect(later).toHaveLength(1);
    await runAt(id, 16);
    expect(await asked(second)).toEqual([["app_review_late", "no_answer"]]);
  });

  it("keeps the question open for an admin who picks an owner without a login", async () => {
    await admin.call("DELETE", `/members/${await memberId(second)}`);
    const id = await make(await personId(owner));
    await dueDay(id, -8);
    await runAt(id, 8);
    const { id: named } = (await admin.call("POST", "/people", { name: "No login" })).body;
    await admin.call("PATCH", `/apps/${id}`, { ownerId: named });
    expect(await asked(admin)).toEqual([["app_review_late", "no_account"]]);
  });

  it("stops for a retired app, and starts over when it's back", async () => {
    const id = await make(await personId(owner));
    await dueDay(id, 10);
    await runAt(id, -10);
    await admin.call("PATCH", `/apps/${id}`, { retired: true });
    expect(await asked(owner)).toEqual([]);
    expect((await see(id)).review).toBeNull();
    await runAt(id, 0);
    expect(await asked(owner)).toEqual([]);
    expect((await admin.call("POST", `/apps/${id}/confirm`)).status).toBe(409);
    await admin.call("PATCH", `/apps/${id}`, { retired: false });
    expect((await see(id)).review.state).toBe("later");
    expect((await rowOf(id)).reviewTold).toBe(0);
  });
});

describe("how often", () => {
  const DAYS = { personal: 365, team: 180, "business-critical": 90 };
  const daysLeft = async (id: string) => Math.round(((await rowOf(id)).reviewDueAt.getTime() - Date.now()) / DAY);

  it("is up to admins, and never leaves less than two weeks", async () => {
    const id = await make(null);
    expect((await member.call("PATCH", "/organization", { reviewDays: DAYS })).status).toBe(403);
    for (const team of [29, 1_096, 45.5, "60"]) {
      expect((await admin.call("PATCH", "/organization", { reviewDays: { ...DAYS, team } })).status).toBe(400);
    }
    await admin.call("PATCH", "/organization", { reviewDays: { ...DAYS, team: 60 } });
    expect(await daysLeft(id)).toBe(60);
    expect(await plans(id)).toHaveLength(2);
    const [entry] = (await admin.call("GET", "/audit")).body;
    expect(entry).toMatchObject({
      action: "organization.review_days_changed",
      before: { teamDays: 180 },
      after: { teamDays: 60 },
    });
    await ownerDb
      .update(schema.app)
      .set({ createdAt: inDays(-50) })
      .where(eq(schema.app.id, id));
    await admin.call("PATCH", "/organization", { reviewDays: { ...DAYS, team: 30 } });
    expect(await daysLeft(id)).toBe(14);
  });

  it("follows the risk tier, and leaves a date that has passed", async () => {
    const id = await make(null);
    await admin.call("PATCH", `/apps/${id}`, { riskTier: "business-critical" });
    expect(await daysLeft(id)).toBe(90);
    await ownerDb
      .update(schema.app)
      .set({ createdAt: inDays(-100), reviewDueAt: inDays(-10) })
      .where(eq(schema.app.id, id));
    await admin.call("PATCH", "/organization", { reviewDays: { ...DAYS, "business-critical": 30 } });
    expect(await daysLeft(id)).toBe(-10);
  });
});

describe("removing someone who owns apps", () => {
  it("hands over the chosen ones, and tells the other admins about the rest", async () => {
    const [first, other] = [
      await make(await personId(owner), "team", "First"),
      await make(await personId(owner), "team", "Other"),
    ];
    const retired = await make(await personId(owner), "team", "Old");
    await admin.call("PATCH", `/apps/${retired}`, { retired: true });
    const id = await memberId(owner);
    expect((await admin.call("GET", `/members/${id}/apps`)).body).toEqual([
      { id: first, name: "First", riskTier: "team" },
      { id: other, name: "Other", riskTier: "team" },
    ]);
    expect((await member.call("GET", `/members/${id}/apps`)).status).toBe(403);
    const to = await personId(member);
    expect((await admin.call("DELETE", `/members/${id}`, { owners: [{ appId: first, ownerId: to }] })).status).toBe(
      204,
    );

    expect(await see(first)).toMatchObject({ owner: { name: "Mia" }, ownerLeft: false });
    expect(await see(other)).toMatchObject({ owner: { name: "Oona" }, ownerLeft: true });
    const typesOf = async (who: Person) =>
      (await who.call("GET", "/notifications")).body.notifications.map((n: News) => [n.type, n.detail]);
    expect(await typesOf(member)).toContainEqual(["app_assigned", null]);
    expect(await typesOf(second)).toContainEqual(["apps_need_owner", "1"]);
    expect((await typesOf(admin)).map(([type]: string[]) => type)).not.toContain("apps_need_owner");
    await admin.call("PATCH", "/organization", { modules: { systems: true } });
    const { appsWithoutOwner } = (await admin.call("GET", "/overview")).body;
    expect(appsWithoutOwner).toEqual({ total: 1, first: [{ id: other, name: "Other" }] });
    const gone = (await admin.call("GET", "/people")).body.find((p: { name: string }) => p.name === "Oona");
    expect(gone.access).toBe("left");

    // They can stay the owner of what they had, and can't get another.
    expect((await admin.call("PATCH", `/apps/${other}`, { ownerId: gone.id, name: "Renamed" })).status).toBe(200);
    expect((await admin.call("PATCH", `/apps/${first}`, { ownerId: gone.id })).status).toBe(400);
  });

  it("changes nothing when a choice is wrong", async () => {
    const mine = await make(await personId(owner));
    const theirs = await make(await personId(member), "team", "Someone else's");
    const id = await memberId(owner);
    const [self, to] = [await personId(owner), await personId(member)];
    const remove = async (owners: object[]) => (await admin.call("DELETE", `/members/${id}`, { owners })).status;
    expect(await remove([{ appId: theirs, ownerId: to }])).toBe(409);
    expect(await remove([{ appId: mine, ownerId: self }])).toBe(400);
    expect(await remove([{ appId: mine, ownerId: mine }])).toBe(400);
    expect(
      await remove([
        { appId: mine, ownerId: to },
        { appId: mine, ownerId: to },
      ]),
    ).toBe(400);
    expect((await owner.call("GET", "/apps")).status).toBe(200);
    expect((await see(mine)).ownerLeft).toBe(false);
  });
});

describe("the release rules", () => {
  it("warn about a missing owner and a late answer", async () => {
    const id = await make(await personId(owner));
    await dueDay(id, -1);
    await admin.call("DELETE", `/members/${await memberId(owner)}`);
    const [stored] = await ownerDb.select().from(schema.policyEvaluation).where(eq(schema.policyEvaluation.appId, id));
    expect(stored?.reason).toBe("details");
    const { findings: _, ...view } = await see(id);
    const warned = view.release?.checks.filter((c: { result: string }) => c.result === "warn");
    expect(warned?.map((c: { check: string }) => c.check)).toEqual(
      expect.arrayContaining(["missing-owner", "late-review"]),
    );
  });
});
