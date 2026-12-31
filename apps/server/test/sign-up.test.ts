import { randomBytes } from "node:crypto";
import { isWorkEmail } from "@palouse/core";
import { schema } from "@palouse/db";
import { RESERVED_SLUGS, STARTER_STANDARDS } from "@palouse/schemas";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/app.ts";
import { config } from "../src/config.ts";
import { seal } from "../src/sealed.ts";
import {
  auth,
  client,
  db,
  entraClient,
  githubClient,
  join,
  newOrganization,
  ownerDb,
  PASSWORD,
  server,
  signIn,
} from "./helpers.ts";

const newDomain = () => `co${randomBytes(5).toString("hex")}.com`;
const linkFor = (email: string, from = Date.now()) => seal("sign-up", { email }, config.authSecret, from + 60_000);
const anyone = client();

async function signUp(domain = newDomain(), who = "first", organizationName = "Ridgeline") {
  const email = `${who}@${domain}`;
  const token = linkFor(email);
  const done = await anyone("POST", "/sign-up/complete", {
    token,
    organizationName,
    name: "First Person",
    password: PASSWORD,
  });
  const { cookie } = await signIn(email);
  const id: string = done.body.organizationId;
  await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, email));
  return { status: done.status, id, domain, email, cookie, call: client(cookie, id) };
}

describe("signing up with a work email", () => {
  it("knows personal and throwaway addresses", () => {
    const personal = ["a@gmail.com", "a@outlook.com", "a@yahoo.co.uk", "a@hotmail.fr", "a@mail.gmail.com"];
    expect([...personal, "a@icloud.com", "a@proton.me", "a@mailinator.com"].filter(isWorkEmail)).toEqual([]);
    const work = ["a@ridgeline.com", "a@outlook-freight.com", "a@live.ridgeline.com", "a@mygmail.company"];
    expect(work.filter(isWorkEmail)).toEqual(work);
  });

  it("refuses personal addresses, and answers the same whether or not there's an account", async () => {
    const known = await signUp();
    expect((await anyone("POST", "/sign-up", { email: "someone@gmail.com" })).status).toBe(400);
    const answers = [
      await anyone("POST", "/sign-up", { email: known.email }),
      await anyone("POST", "/sign-up", { email: `new@${newDomain()}` }),
    ];
    // There's no mail server in the tests, so the link isn't sent, and it must never be in the answer.
    expect(answers[0]?.status).toBe(answers[1]?.status);
    expect(answers[0]?.body).toEqual(answers[1]?.body);
    expect(JSON.stringify(answers)).not.toContain("sign-up#");
  });

  it("stops after a few tries for one address", async () => {
    const email = `busy@${newDomain()}`;
    for (let i = 0; i < 3; i++) expect((await anyone("POST", "/sign-up", { email })).status).not.toBe(429);
    expect((await anyone("POST", "/sign-up", { email })).status).toBe(429);
  });

  it("only takes its own links, unchanged and in time", async () => {
    const email = `late@${newDomain()}`;
    const other = seal("github-state", { email }, config.authSecret, Date.now() + 60_000);
    const changed = `${Buffer.from(JSON.stringify({ email: "boss@bank.com", expires: Date.now() + 60_000 })).toString("base64url")}.${linkFor(email).split(".")[1]}`;
    for (const token of [linkFor(email, Date.now() - 120_000), other, changed, "x".repeat(30)]) {
      for (const path of ["preview", "ask"]) {
        expect((await anyone("POST", `/sign-up/${path}`, { token })).status).toBe(404);
      }
      const input = { token, organizationName: "X", name: "X", password: PASSWORD };
      expect((await anyone("POST", "/sign-up/complete", input)).status).toBe(404);
    }
  });

  it("makes the first person the admin of a new organization that still has its choices to make", async () => {
    const first = await signUp();
    expect(first.status).toBe(201);
    expect((await first.call("GET", "/me")).body.organizations).toEqual([
      expect.objectContaining({ id: first.id, name: "Ridgeline", role: "admin", onboarded: false }),
    ]);
    expect((await first.call("GET", "/people")).body).toHaveLength(1);
    expect((await first.call("GET", "/audit")).body[0]).toMatchObject({ action: "organization.created" });
  });

  it("makes one organization when two people from a company sign up at once", async () => {
    const domain = newDomain();
    const results = await Promise.all(
      ["one", "two"].map((who) =>
        anyone("POST", "/sign-up/complete", {
          token: linkFor(`${who}@${domain}`),
          organizationName: who,
          name: who,
          password: PASSWORD,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const orgs = await ownerDb.select().from(schema.organization).where(eq(schema.organization.domain, domain));
    expect(orgs).toHaveLength(1);
  });

  it("asks someone with an account to sign in as that person", async () => {
    const domain = newDomain();
    const mine = await signUp(domain);
    await mine.call("DELETE", "/organization", { name: "Ridgeline" });
    const input = { token: linkFor(mine.email), organizationName: "Again" };
    expect((await anyone("POST", "/sign-up/complete", { ...input, name: "X", password: PASSWORD })).status).toBe(401);
    const someoneElse = await join((await newOrganization()).id, "member");
    expect((await someoneElse.call("POST", "/sign-up/complete", input)).status).toBe(403);
    // Deleting an organization frees its domain, so the same company can start again.
    expect((await client(mine.cookie)("POST", "/sign-up/complete", input)).status).toBe(201);
  });

  it("is off unless it's asked for", async () => {
    const closed = createServer({
      db,
      auth,
      config: { ...config, signUp: false },
      github: githubClient,
      entra: entraClient,
      onScan() {},
    });
    const post = (path: string, json: object) =>
      closed.request(`/api/v1${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: config.baseUrl },
        body: JSON.stringify(json),
      });
    expect(await (await closed.request("/api/v1/sign-up")).json()).toEqual({ open: false });
    expect((await post("/sign-up", { email: "a@ridgeline.com" })).status).toBe(404);
    const input = { token: linkFor(`a@${newDomain()}`), organizationName: "X", name: "X", password: PASSWORD };
    expect((await post("/sign-up/complete", input)).status).toBe(404);
    expect(await (await server.request("/api/v1/sign-up")).json()).toEqual({ open: true });
  });
});

describe("an organization's address", () => {
  const slugOf = async (o: { id: string; call: typeof anyone }) =>
    (await o.call("GET", "/me")).body.organizations.find((x: { id: string }) => x.id === o.id).slug;
  const word = () => `Co ${randomBytes(4).toString("hex")}`;

  it("is its name, with a number when another company has it", async () => {
    const name = word();
    const [one, two] = [await signUp(newDomain(), "first", name), await signUp(newDomain(), "first", name)];
    const slug = name.toLowerCase().replace(" ", "-");
    expect([await slugOf(one), await slugOf(two)]).toEqual([slug, `${slug}-2`]);
  });

  it("is never one of Palouse's own pages", async () => {
    for (const name of ["Apps", "sign in", "API"]) {
      expect(RESERVED_SLUGS.has(await slugOf(await signUp(newDomain(), "first", name)))).toBe(false);
    }
  });

  it("follows the name when that really changes", async () => {
    const [name, next] = [word(), word()];
    const org = await signUp(newDomain(), "first", name);
    const before = await slugOf(org);
    expect((await org.call("PATCH", "/organization", { name: name.toUpperCase() })).status).toBe(204);
    expect(await slugOf(org)).toBe(before);
    const taken = await signUp(newDomain(), "first", next);
    expect((await org.call("PATCH", "/organization", { name: next })).status).toBe(204);
    expect(await slugOf(org)).toBe(`${await slugOf(taken)}-2`);
  });
});

describe("the next person from the same company", () => {
  it("asks to join, sees nothing until an admin answers, and joins with an invitation", async () => {
    const first = await signUp();
    const email = `second@${first.domain}`;
    const token = linkFor(email);
    expect((await anyone("POST", "/sign-up/preview", { token })).body).toEqual({
      email,
      hasAccount: false,
      organizationName: "Ridgeline",
    });
    const input = { token, organizationName: "Mine", name: "Second", password: PASSWORD };
    expect((await anyone("POST", "/sign-up/complete", input)).status).toBe(409);
    expect(await ownerDb.select().from(schema.user).where(eq(schema.user.email, email))).toEqual([]);

    expect((await anyone("POST", "/sign-up/ask", { token })).status).toBe(204);
    expect((await anyone("POST", "/sign-up/ask", { token })).status).toBe(204);
    const asked = (await first.call("GET", "/invitations")).body;
    expect(asked).toEqual([expect.objectContaining({ email, requested: true, role: "member" })]);
    const news = (await first.call("GET", "/notifications")).body.notifications;
    expect(news.filter((n: { type: string }) => n.type === "join_requested")).toHaveLength(1);
    expect((await first.call("GET", "/audit")).body[0]).toMatchObject({ action: "member.asked" });

    expect((await first.call("POST", "/invitations", { email, role: "member" })).status).toBe(201);
    expect((await first.call("GET", "/invitations")).body).toEqual([
      expect.objectContaining({ email, requested: false }),
    ]);
    expect((await anyone("POST", "/sign-up/ask", { token })).status).toBe(409);
  });

  it("can be turned down, and can't ask when they're already in", async () => {
    const first = await signUp();
    const token = linkFor(`no@${first.domain}`);
    await anyone("POST", "/sign-up/ask", { token });
    const [asked] = (await first.call("GET", "/invitations")).body;
    expect((await first.call("DELETE", `/invitations/${asked.id}`)).status).toBe(204);
    expect((await first.call("GET", "/invitations")).body).toEqual([]);
    expect((await anyone("POST", "/sign-up/ask", { token: linkFor(first.email) })).status).toBe(409);
  });

  it("can't be invited at a personal address", async () => {
    const first = await signUp();
    const invited = await first.call("POST", "/invitations", { email: "friend@gmail.com", role: "member" });
    expect(invited.status).toBe(400);
  });
});

describe("the first choices", () => {
  it("are made once, by an admin, and only add the examples that were picked", async () => {
    const first = await signUp();
    const member = await join(first.id, "member");
    const input = { requireTwoStep: true, standards: ["secrets", "made-up"] };
    expect((await member.call("POST", "/organization/onboarding", input)).status).toBe(403);
    expect((await first.call("POST", "/organization/onboarding", input)).status).toBe(204);
    const kept = STARTER_STANDARDS.find((s) => s.key === "secrets");
    expect((await first.call("GET", "/standards")).body).toEqual([expect.objectContaining({ title: kept?.title })]);
    expect((await first.call("GET", "/me")).body.organizations[0]).toMatchObject({
      onboarded: true,
      requireTwoStep: true,
    });
    expect((await first.call("POST", "/organization/onboarding", input)).status).toBe(409);
    const actions = (await first.call("GET", "/audit")).body.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["organization.set_up", "standard.created"]));
  });

  it("make members use two-step sign-in too, once it's required", async () => {
    const { id } = await newOrganization();
    const [admin, member] = [await join(id, "admin"), await join(id, "member")];
    expect((await member.call("GET", "/apps")).status).toBe(200);
    expect((await admin.call("PATCH", "/organization", { requireTwoStep: true })).status).toBe(204);
    expect(await member.call("GET", "/apps")).toMatchObject({ status: 403, body: { code: "two_step" } });
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({
      action: "organization.two_step_changed",
      before: { requireTwoStep: false },
      after: { requireTwoStep: true },
    });
    expect((await admin.call("PATCH", "/organization", { requireTwoStep: false })).status).toBe(204);
    expect((await member.call("GET", "/apps")).status).toBe(200);
  });
});

describe("policies for builders", () => {
  it("are read by everyone and changed by admins, and every change is recorded", async () => {
    const { id } = await newOrganization();
    const [admin, reviewer, member] = [await join(id, "admin"), await join(id, "reviewer"), await join(id, "member")];
    const input = { title: "Ask first", guidance: "Before you delete anything." };
    for (const { call } of [reviewer, member]) expect((await call("POST", "/standards", input)).status).toBe(403);
    const { id: made } = (await admin.call("POST", "/standards", input)).body;
    for (const { call } of [reviewer, member]) {
      expect((await call("GET", "/standards")).body).toEqual([expect.objectContaining(input)]);
      expect((await call("POST", `/standards/${made}/versions`, { ...input, basedOn: 1 })).status).toBe(403);
      expect((await call("DELETE", `/standards/${made}`)).status).toBe(403);
    }
    await admin.call("POST", `/standards/${made}/versions`, { ...input, guidance: "Always.", basedOn: 1 });
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({
      action: "standard.updated",
      before: { guidance: input.guidance },
      after: { guidance: "Always." },
    });
    expect((await admin.call("DELETE", `/standards/${made}`)).status).toBe(204);
    const [event] = await ownerDb
      .select()
      .from(schema.auditEvent)
      .where(and(eq(schema.auditEvent.organizationId, id), eq(schema.auditEvent.action, "standard.deleted")));
    expect(event?.entityName).toBe("Ask first");
  });

  it("won't take a password or key", async () => {
    const { call } = await join((await newOrganization()).id, "admin");
    const keys = [`ghp_${"a1".repeat(18)}`, "postgres://app:hunter22@db.internal/x", `sk_live_${"4e".repeat(12)}`];
    for (const key of keys) {
      const res = await call("POST", "/standards", { title: "Use this", guidance: `The key is ${key}` });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toContain(key);
    }
    const fine = { title: "Keys", guidance: "Read STRIPE_KEY from the environment. Never commit sk_live keys." };
    expect((await call("POST", "/standards", fine)).status).toBe(201);
  });
});
