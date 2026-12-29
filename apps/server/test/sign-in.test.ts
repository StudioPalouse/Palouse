import { assertRestrictedRole, schema } from "@palouse/db";
import { createEntra, createGitHub } from "@palouse/ingest";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/app.ts";
import { createAuth } from "../src/auth.ts";
import { bootstrap } from "../src/bootstrap.ts";
import { config } from "../src/config.ts";
import { client, db, invite, join, newOrganization, ownerDb, PASSWORD, signIn, uniqueEmail } from "./helpers.ts";

let org: { id: string; name: string };
beforeAll(async () => {
  org = await newOrganization("Ridgeline");
});
const anyone = client();
const accept = (token: string, extra: object = { name: "Dana", password: PASSWORD }) =>
  anyone("POST", "/invitations/accept", { token, ...extra });

describe("invite only", () => {
  it("has no open sign-up", async () => {
    const email = uniqueEmail();
    const res = await anyone("POST", "/api/auth/sign-up/email", { email, name: "X", password: PASSWORD });
    expect(res.status).toBe(404);
    expect(await ownerDb.select().from(schema.user).where(eq(schema.user.email, email))).toEqual([]);
  });

  it("creates an account from a link, once", async () => {
    const email = uniqueEmail();
    const token = await invite(org.id, email, "reviewer");
    expect((await anyone("POST", "/invitations/preview", { token })).body).toEqual({
      email,
      role: "reviewer",
      organizationName: "Ridgeline",
      hasAccount: false,
      firstAdmin: false,
    });
    const both = await Promise.all([accept(token), accept(token)]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await accept(token)).status).toBe(404);
    const me = await client((await signIn(email)).cookie)("GET", "/me");
    expect(me.body.organizations).toMatchObject([{ name: "Ridgeline", role: "reviewer" }]);
  });

  it("lets only the first admin name the organization", async () => {
    const fresh = await newOrganization("My company");
    await ownerDb.update(schema.organization).set({ onboardedAt: null }).where(eq(schema.organization.id, fresh.id));
    const named = { name: "Dana", password: PASSWORD, organizationName: `Cedar ${fresh.id.slice(0, 8)}` };

    const memberEmail = uniqueEmail();
    const memberToken = await invite(fresh.id, memberEmail, "member");
    expect((await accept(memberToken, named)).status).toBe(403);
    expect(await ownerDb.select().from(schema.user).where(eq(schema.user.email, memberEmail))).toEqual([]);

    const email = uniqueEmail();
    const token = await invite(fresh.id, email, "admin");
    expect((await anyone("POST", "/invitations/preview", { token })).body).toMatchObject({ firstAdmin: true });
    expect((await accept(token, { ...named, organizationName: " " })).status).toBe(400);
    expect((await accept(token, named)).status).toBe(200);
    const me = await client((await signIn(email)).cookie)("GET", "/me");
    expect(me.body.organizations).toMatchObject([
      { name: named.organizationName, slug: `cedar-${fresh.id.slice(0, 8)}`, role: "admin" },
    ]);
    const events = await ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, fresh.id));
    expect(events.map((e) => e.action).sort()).toEqual(["member.joined", "organization.renamed"]);

    // Someone an admin invites is never the first, and nor is anyone once it's set up.
    const second = await invite(fresh.id, uniqueEmail(), "admin");
    await ownerDb
      .update(schema.invitation)
      .set({ invitedBy: "someone" })
      .where(eq(schema.invitation.organizationId, fresh.id));
    expect((await accept(second, named)).status).toBe(403);
    expect((await accept(await invite(org.id, uniqueEmail(), "admin"), named)).status).toBe(403);
  });

  it("refuses links that are wrong, expired or revoked", async () => {
    expect((await accept("x".repeat(43))).status).toBe(404);
    const email = uniqueEmail();
    const token = await invite(org.id, email, "admin");
    const set = (values: object) =>
      ownerDb.update(schema.invitation).set(values).where(eq(schema.invitation.email, email));
    await set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await accept(token)).status).toBe(404);
    await set({ expiresAt: new Date(Date.now() + 60_000), status: "revoked" });
    expect((await accept(token)).status).toBe(404);
  });

  it("won't let someone else, signed in or not, use a link for an existing account", async () => {
    const known = await join(org.id, "member");
    const other = await newOrganization("Other");
    const token = await invite(other.id, known.email, "admin");
    expect((await accept(token)).status).toBe(401);
    const stranger = await join(org.id, "member");
    expect((await stranger.call("POST", "/invitations/accept", { token })).status).toBe(403);
    expect((await known.call("POST", "/invitations/accept", { token })).status).toBe(200);
    expect((await known.call("GET", "/me")).body.organizations).toHaveLength(2);
  });

  it("requires a long enough password", async () => {
    const token = await invite(org.id, uniqueEmail(), "member");
    expect((await accept(token, { name: "Dana", password: "short" })).body.error).toMatch(/12 characters/);
  });
});

describe("requests", () => {
  it("need a session", async () => {
    for (const path of ["/me", "/apps", "/audit"]) expect((await anyone("GET", path)).status).toBe(401);
  });

  it("can't be made by another site using the visitor's cookie", async () => {
    const { call } = await join(org.id, "admin");
    for (const origin of ["https://evil.example", ""]) {
      expect((await call("POST", "/teams", { name: "Planted" }, { origin })).status).toBe(403);
    }
  });

  it("don't show internal errors", async () => {
    const { call } = await join(org.id, "admin");
    expect((await call("GET", "/apps/not-an-id")).status).toBe(404);
    expect((await call("POST", "/apps", { name: "X", riskTier: "team", organizationId: org.id })).status).toBe(400);
  });
});

describe("sign-in limits", () => {
  it("count each visitor alone, whatever address they claim to have", async () => {
    const strict = { ...config, rateLimit: true, clientIpHeader: "fly-client-ip" };
    const limited = createServer({
      db,
      auth: createAuth(db, strict),
      config: strict,
      github: createGitHub(),
      entra: createEntra(),
    });
    const attempt = async (ip: string, i: number) => {
      const claimed = `203.0.113.${i}`;
      const res = await limited.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: config.baseUrl,
          "fly-client-ip": ip,
          "x-forwarded-for": claimed,
          "x-palouse-client-ip": claimed,
        },
        body: JSON.stringify({ email: uniqueEmail(), password: "guess guess guess" }),
      });
      return res.status;
    };
    const guesses: number[] = [];
    for (let i = 0; i < 22; i++) guesses.push(await attempt("198.51.100.1", i));
    expect(guesses.slice(0, 20)).toEqual(Array(20).fill(401));
    expect(guesses.slice(20)).toEqual([429, 429]);
    expect(await attempt("198.51.100.2", 1)).toBe(401);
  });
});

describe("password reset", () => {
  it("answers the same whether or not the account exists", async () => {
    const { email } = await join(org.id, "member");
    const ask = (address: string) =>
      anyone("POST", "/api/auth/request-password-reset", { email: address, redirectTo: "/reset-password" });
    const [real, fake] = [await ask(email), await ask(uniqueEmail())];
    expect([real.status, real.body]).toEqual([fake.status, fake.body]);
  });
});

describe("startup", () => {
  it("refuses the database owner's login", async () => {
    await expect(assertRestrictedRole(ownerDb, "palouse_app")).rejects.toThrow(/restricted/);
    await expect(assertRestrictedRole(db, "palouse_app")).resolves.toBeUndefined();
  });

  it("doesn't invite a new admin once anyone has an account", async () => {
    await join(org.id, "member");
    const url = process.env.TEST_OWNER_URL ?? "";
    expect(await bootstrap(url, { organization: "Again", adminEmail: "attacker@example.com" })).toBeNull();
  });
});
