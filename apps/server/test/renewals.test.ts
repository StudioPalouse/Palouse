import { schema } from "@palouse/db";
import { eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { tool } from "./agents.ts";
import { join, newOrganization, ownerDb, readText } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
let org: { id: string };
let admin: Person;
let reviewer: Person;
let owner: Person;
let member: Person;
const turn = (modules: object) => admin.call("PATCH", "/organization", { modules });
const make = async (path: string, body: object) => {
  const res = await admin.call("POST", path, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const own = async (id: string, who: Person) => {
  const { body } = await admin.call("GET", "/people");
  const personId = body.find((p: { email: string }) => p.email === who.email).id;
  await make(`/systems/${id}/owners`, { personId, kind: "business" });
};
const see = async (id: string, who = admin) => (await who.call("GET", `/systems/${id}`)).body;
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const SECRET = "https://files.example/contract?key=opensesame";
const COST = { amount: 481_237_599, currency: "USD", period: "year" };
const TERMS = { renewalDate: "2027-03-31", noticeDays: 60, cost: COST, seats: 7313131, contractUrl: SECRET };
/** Any trace of what only some people may see. Long numbers, because a short one can turn up in a random id. */
const HIDDEN = /4,?812,?375|7313131|opensesame/;

beforeEach(async () => {
  org = await newOrganization();
  [admin, reviewer, owner, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "reviewer", "Ravi"),
    join(org.id, "member", "Oona"),
    join(org.id, "member", "Mia"),
  ]);
  await turn({ systems: true, services: true, vendors: true });
  // Making a token needs two-step sign-in, whatever the role.
  const emails = [owner.email, member.email];
  await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(inArray(schema.user.email, emails));
});

describe("who sees what a system costs", () => {
  it.each(["system", "service"])("is admins, reviewers and the owners of that %s, on every way out", async (kind) => {
    const id = await make("/systems", { name: "NetSuite", kind, vendorName: "Oracle", ...TERMS });
    const other = await make("/systems", { name: "Slack", kind, ...TERMS });
    await own(id, owner);
    const contract = { cost: COST, seats: 7313131, url: SECRET };

    /** Everything that someone can read, in their browser, with a token and through an agent. */
    const readings = async (who: Person) => {
      const { token } = (await who.call("POST", "/tokens", { name: "r" })).body;
      const bearer = { cookie: "", authorization: `Bearer ${token}` };
      const get = async (path: string, headers?: Record<string, string>) => {
        const res = await who.call("GET", path, undefined, headers);
        expect(res.status, path).toBe(200);
        return res.body;
      };
      return {
        page: await get(`/systems/${id}`),
        list: await get("/systems"),
        tokenPage: await get(`/systems/${id}`, bearer),
        tokenList: await get("/systems", bearer),
        file: new TextDecoder().decode((await readText(who, org.id, "/export/systems")).bytes),
        search: await get("/search?q=netsuite"),
        searchByCost: [
          await get("/search?q=4812375"),
          await get("/search?q=opensesame"),
          await get("/search?q=7313131"),
        ],
        overview: await get("/overview"),
        agentPage: (await tool(token, "get_system", { system: id })).data,
        agentList: (await tool(token, "list_systems")).data,
        agentOwner: (await tool(token, "find_owner", { system: id })).data,
        agentSearch: (await tool(token, "search", { query: "opensesame" })).data,
      };
    };

    const hers = await readings(member);
    expect(JSON.stringify(hers)).not.toMatch(HIDDEN);
    expect(hers.page.details).toMatchObject({ renewalDate: "2027-03-31", noticeDays: 60, contract: null });
    expect(hers.agentPage).toMatchObject({ renewalDate: "2027-03-31", noticeDays: 60, contract: null });
    expect(hers.file).toContain("2027-03-31");

    for (const who of [admin, reviewer]) {
      const all = await readings(who);
      expect(all.page.details.contract).toEqual(contract);
      expect(all.list.map((s: { details: { contract: object } }) => s.details.contract)).toEqual([contract, contract]);
      expect(all.tokenPage.details.contract).toEqual(contract);
      expect(all.file).toContain("4812375.99,USD,Year,7313131");
      expect(all.agentPage.contract).toEqual({
        cost: { amount: "4812375.99", currency: "USD", period: "year" },
        seats: 7313131,
      });
      // Not even for people who may open it, and never by searching.
      expect(JSON.stringify([all.agentPage, all.agentList])).not.toContain("opensesame");
      expect([all.searchByCost, all.agentSearch]).toEqual([[[], [], []], []]);
      expect(JSON.stringify(all.overview.renewals)).not.toMatch(HIDDEN);
    }

    // Owners see it for what they own, and lose it with the ownership.
    const mine = await readings(owner);
    expect(mine.page.details.contract).toEqual(contract);
    expect((await see(other, owner)).details.contract).toBeNull();
    expect(mine.file.match(/4812375\.99/g)).toHaveLength(1);
    expect(
      (await tool((await owner.call("POST", "/tokens", { name: "x" })).body.token, "get_system", { system: other }))
        .data.contract,
    ).toBeNull();
    const [entry] = (await see(id)).details.owners;
    await admin.call("DELETE", `/systems/${id}/owners/${entry.id}`);
    expect(JSON.stringify(await see(id, owner))).not.toMatch(HIDDEN);
  });
});

describe("changing it", () => {
  it("is for admins and the system's owners, and the log leaves out the link", async () => {
    const id = await make("/systems", { name: "NetSuite" });
    await own(id, owner);
    for (const who of [reviewer, member]) {
      expect((await who.call("PATCH", `/systems/${id}`, TERMS)).status).toBe(403);
    }
    expect((await owner.call("PATCH", `/systems/${id}`, TERMS)).status).toBe(200);
    const [event] = (await reviewer.call("GET", "/audit")).body;
    expect(event).toMatchObject({
      action: "system.updated",
      after: {
        renewalDate: "2027-03-31",
        noticeDays: 60,
        cost: "4812375.99 USD a year",
        seats: 7313131,
        changed: ["contractUrl"],
      },
    });
    const kept = await ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, org.id));
    expect(JSON.stringify(kept)).not.toContain("opensesame");
    expect((await member.call("GET", "/audit")).status).toBe(403);

    const nothing = { renewalDate: null, noticeDays: null, cost: null, seats: null, contractUrl: null };
    expect((await owner.call("PATCH", `/systems/${id}`, nothing)).status).toBe(200);
    expect((await see(id)).details).toMatchObject({
      renewalDate: null,
      noticeDays: null,
      contract: { cost: null, seats: null, url: null },
    });
  });

  it("refuses what isn't valid", async () => {
    const id = await make("/systems", { name: "NetSuite" });
    const bad = [
      { renewalDate: "03/31/2027" },
      { renewalDate: "0000-01-01" },
      { noticeDays: -1 },
      { noticeDays: 1.5 },
      { seats: -1 },
      { cost: { ...COST, amount: 10.5 } },
      { cost: { ...COST, amount: -1 } },
      { cost: { ...COST, currency: "usd" } },
      { cost: { ...COST, period: "decade" } },
      { cost: { amount: 1 } },
      { contractUrl: "http://files.example/x" },
      { contractUrl: "javascript:alert(1)" },
      { contractUrl: "https://me:pass@files.example/x" },
    ];
    for (const json of bad) {
      expect((await admin.call("PATCH", `/systems/${id}`, json)).status, JSON.stringify(json)).toBe(400);
    }
  });

  it("isn't open to another organization", async () => {
    const id = await make("/systems", { name: "NetSuite", ...TERMS, renewalDate: inDays(5) });
    const elsewhere = await newOrganization();
    const stranger = await join(elsewhere.id, "admin", "Sam");
    await stranger.call("PATCH", "/organization", { modules: { systems: true, services: true, vendors: true } });
    expect((await stranger.call("PATCH", `/systems/${id}`, { seats: 1 })).status).toBe(404);
    expect((await stranger.call("GET", `/systems/${id}`)).status).toBe(404);
    expect((await stranger.call("GET", "/overview")).body.renewals).toEqual({ total: 0, first: [] });
    expect((await see(id)).details.contract.seats).toBe(7313131);
  });
});

describe("combining", () => {
  const combine = (id: string, name: string) => reviewer.call("PATCH", `/systems/${id}`, { name, combine: true });

  it("keeps the values of the one that goes, and lets the one that stays keep its own", async () => {
    const blank = await make("/systems", { name: "Slack" });
    const full = await make("/systems", { name: "Slack Inc", ...TERMS });
    expect((await combine(full, "Slack")).status).toBe(200);
    expect((await see(blank)).details).toMatchObject({
      renewalDate: "2027-03-31",
      noticeDays: 60,
      contract: { cost: COST, seats: 7313131, url: SECRET },
    });

    const cost = { amount: 0, currency: "JPY", period: "month" };
    const again = await make("/systems", { name: "Slack two", cost, renewalDate: "2028-01-01", seats: 0 });
    expect((await combine(blank, "Slack two")).status).toBe(200);
    // Zero is an answer too, and a cost never takes its currency from the other one.
    expect((await see(again)).details).toMatchObject({
      renewalDate: "2028-01-01",
      noticeDays: 60,
      contract: { cost, seats: 0, url: SECRET },
    });
  });
});

describe("the overview", () => {
  const renewals = async (who = member) => (await who.call("GET", "/overview")).body.renewals;

  it("lists what renews within 90 days and what's overdue, soonest first, with who to contact", async () => {
    await make("/vendors", { name: "Oracle", contactName: "Riley Rep", contactEmail: "riley@oracle.example" });
    await make("/systems", { name: "Edge", renewalDate: inDays(90) });
    await make("/systems", { name: "Too far", renewalDate: inDays(92) });
    await make("/systems", { name: "No date" });
    await make("/systems", { name: "Gone", renewalDate: inDays(3), lifecycle: "retired" });
    await make("/systems", { name: "Late", renewalDate: inDays(-40), vendorName: "Oracle", noticeDays: 30 });
    await make("/systems", { name: "Payroll", kind: "service", renewalDate: inDays(10) });

    const { total, first } = await renewals();
    expect(total).toBe(3);
    expect(first.map((r: { name: string; kind: string }) => [r.name, r.kind])).toEqual([
      ["Late", "system"],
      ["Payroll", "service"],
      ["Edge", "system"],
    ]);
    expect(first[0]).toMatchObject({
      renewalDate: inDays(-40),
      noticeDays: 30,
      vendor: { name: "Oracle", contactName: "Riley Rep", contactEmail: "riley@oracle.example" },
    });
    expect(first[1].vendor).toBeNull();

    await turn({ services: false, vendors: false });
    const less = await renewals();
    expect(less.total).toBe(2);
    expect(less.first.map((r: { name: string }) => r.name)).toEqual(["Late", "Edge"]);
    expect(less.first[0].vendor).toBeNull();
  });
});
