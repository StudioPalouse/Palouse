import { deleteExpired } from "@palouse/core";
import { schema } from "@palouse/db";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, client, db, join, newOrganization, ownerDb, PASSWORD, uniqueEmail } from "./helpers.ts";

let admin: Client;
let member: Client;
let memberId: string;
let personId: string;
let userId: string;
beforeAll(async () => {
  const { id } = await newOrganization("News");
  admin = (await join(id, "admin")).call;
  member = (await join(id, "member")).call;
  const me = (await member("GET", "/me")).body.user;
  const [m] = await ownerDb.select().from(schema.member).where(eq(schema.member.userId, me.id));
  const [p] = await ownerDb.select().from(schema.person).where(eq(schema.person.userId, me.id));
  userId = me.id;
  memberId = m?.id ?? "";
  personId = p?.id ?? "";
});
const list = async (call: Client) => (await call("GET", "/notifications")).body;

describe("notifications", () => {
  it("tell someone an app is theirs, unless they did it themselves", async () => {
    await admin("POST", "/apps", { name: "Theirs", riskTier: "team", ownerId: personId });
    expect(await list(member)).toMatchObject({
      unread: 1,
      notifications: [{ type: "app_assigned", app: { name: "Theirs" } }],
    });
    await member("POST", "/apps", { name: "Mine", riskTier: "team", ownerId: personId });
    expect((await list(member)).unread).toBe(1);
    expect((await list(admin)).unread).toBe(0);
  });

  it("tell someone their role changed, and an admin that their invitation was accepted", async () => {
    expect((await admin("PATCH", `/members/${memberId}`, { role: "reviewer" })).status).toBe(204);
    const [news] = await ownerDb
      .select()
      .from(schema.notification)
      .where(and(eq(schema.notification.userId, userId), eq(schema.notification.type, "role_changed")));
    expect(news?.detail).toBe("reviewer");
    await admin("PATCH", `/members/${memberId}`, { role: "member" });

    const invited = await admin("POST", "/invitations", { email: uniqueEmail(), role: "member" });
    const token = invited.body.link.split("#")[1];
    expect(
      (await client()("POST", "/invitations/accept", { token, name: "Lena Ortiz", password: PASSWORD })).status,
    ).toBe(200);
    expect((await list(admin)).notifications[0]).toMatchObject({ type: "member_joined", detail: "Lena Ortiz" });
  });

  it("are marked read one at a time or together, and only by the person they're for", async () => {
    const before = await list(member);
    expect(before.unread).toBeGreaterThan(1);
    const [first] = before.notifications;
    await admin("POST", "/notifications/read", { ids: [first.id] });
    expect((await list(member)).unread).toBe(before.unread);
    await member("POST", "/notifications/read", { ids: [first.id] });
    expect((await list(member)).unread).toBe(before.unread - 1);
    await member("POST", "/notifications/read", {});
    const after = await list(member);
    expect(after.unread).toBe(0);
    expect(after.notifications).toHaveLength(before.notifications.length);
  });

  it("are deleted after 90 days", async () => {
    const { notifications } = await list(member);
    const [old, newer] = notifications;
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    const set = (id: string, createdAt: Date) =>
      ownerDb.update(schema.notification).set({ createdAt }).where(eq(schema.notification.id, id));
    await set(old.id, daysAgo(91));
    await set(newer.id, daysAgo(89));
    await deleteExpired(db);
    const left = (await list(member)).notifications.map((n: { id: string }) => n.id);
    expect(left).toContain(newer.id);
    expect(left).not.toContain(old.id);
  });
});
