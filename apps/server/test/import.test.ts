import { schema } from "@palouse/db";
import { IMPORT_MAX_CHARS } from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, join, newOrganization, ownerDb, readText } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
type Row = { line: number; action: string; changes: string[]; error: string | null };
let org: { id: string };
let admin: Person;
let reviewer: Person;
let member: Person;
const turn = (modules: object) => admin.call("PATCH", "/organization", { modules });
beforeEach(async () => {
  org = await newOrganization();
  [admin, reviewer, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "reviewer", "Ravi"),
    join(org.id, "member", "Mia"),
  ]);
  await turn({ systems: true, services: true, vendors: true });
});

const send = (dataset: string, csv: string, apply: boolean, call: Client = admin.call) =>
  call("POST", `/import/${dataset}`, { csv, apply });
const preview = async (dataset: string, csv: string) => (await send(dataset, csv, false)).body;
const load = async (dataset: string, csv: string) => (await send(dataset, csv, true)).body;
const text = async (path: string, who = admin) =>
  new TextDecoder().decode((await readText(who, org.id, `/export/${path}`)).bytes);
const list = async (path: string) => (await admin.call("GET", path)).body;
const log = () => ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, org.id));
const results = (body: { rows: Row[] }) => body.rows.map((r) => [r.action, r.changes]);
const errors = (body: { rows: Row[] }) => body.rows.map((r) => r.error);

const FILE = [
  "Name,Kind,Vendor,Lifecycle,Criticality,Platform,Status page,Owners,Cost center",
  "Teams,System,Microsoft,Active,High,No,,Jane Doe <jane@example.com> (Business owner); sam@example.com; Lee Park (Administrator),300",
  "Microsoft Copilot,system,microsoft,pilot,medium,yes,,,",
  'Principal 401(k),Service,Principal,,critical,,https://status.principal.example,"Jane Doe <jane@example.com> (Technical)",',
].join("\n");

describe("importing systems", () => {
  it("previews without saving, then applies, linking vendors and adding owners", async () => {
    const before = (await log()).length;
    // Whoever doesn't say gets the preview.
    expect((await admin.call("POST", "/import/systems", { csv: FILE })).body.applied).toBe(false);
    expect(await preview("systems", FILE)).toMatchObject({
      applied: false,
      counts: { create: 3, error: 0 },
      ignored: ["Cost center"],
    });
    expect([await list("/systems"), await list("/vendors"), (await log()).length]).toEqual([[], [], before]);

    expect((await load("systems", FILE)).applied).toBe(true);
    const all = await list("/systems");
    type Listed = { name: string; details: Record<string, unknown> };
    expect(
      all.map(({ name, details: d }: Listed) => [name, d.kind, d.vendorName, d.lifecycle, d.criticality, d.isPlatform]),
    ).toEqual([
      ["Microsoft Copilot", "system", "Microsoft", "pilot", "medium", true],
      ["Principal 401(k)", "service", "Principal", "active", "critical", false],
      ["Teams", "system", "Microsoft", "active", "high", false],
    ]);
    expect((await list("/vendors")).map((v: { name: string; systems: number }) => [v.name, v.systems])).toEqual([
      ["Microsoft", 2],
      ["Principal", 1],
    ]);
    const { owners } = all.find((s: Listed) => s.name === "Teams").details;
    expect(owners.map((o: { name: string; kind: string }) => [o.name, o.kind]).sort()).toEqual([
      ["Jane Doe", "business"],
      ["Lee Park", "admin"],
      ["sam", "technical"],
    ]);
    // Jane is one person, named on two systems.
    const jane = (await list("/people")).filter((p: { email: string }) => p.email === "jane@example.com");
    expect(jane).toHaveLength(1);
    const actions = (await log()).map((e) => e.action);
    expect(actions.filter((a) => a === "system.created")).toHaveLength(3);
    expect(actions.filter((a) => a === "system.owner_added")).toHaveLength(4);
    // As everywhere, the log holds nobody's name or address.
    expect(JSON.stringify(await log())).not.toMatch(/jane/i);
  });

  it("updates matches by name, leaves blank cells alone and skips what's the same", async () => {
    const input = { name: "Salesforce", vendorName: "Salesforce", category: "CRM", description: "Sales pipeline" };
    const { id } = (await admin.call("POST", "/systems", input)).body;
    const csv = "Name,Category,Description,Lifecycle\nsalesforce,,,Being phased out\nSALESFORCE,CRM,,\n";
    expect(results(await load("systems", csv))).toEqual([
      ["update", ["Lifecycle"]],
      ["unchanged", []],
    ]);
    const { name, details } = await list(`/systems/${id}`);
    expect(name).toBe("Salesforce");
    expect(details).toMatchObject({ category: "CRM", description: "Sales pipeline", lifecycle: "sunsetting" });
    expect((await log()).filter((e) => e.action === "system.updated")).toHaveLength(1);
  });

  it("applies nothing when any row has a problem, and says which and why", async () => {
    const csv = "Name,Lifecycle,URL,Vendor\nGood,active,,New vendor\nBad,someday,,\nWorse,,example.com,\n,active,,\n";
    const body = await load("systems", csv);
    expect(body.applied).toBe(false);
    expect(body.rows.map((r: Row) => [r.line, r.action])).toEqual([
      [2, "create"],
      [3, "error"],
      [4, "error"],
      [5, "error"],
    ]);
    expect(errors(body)).toEqual([
      null,
      expect.stringMatching(/^Lifecycle: "someday" isn't one of Evaluating, Pilot/),
      expect.stringMatching(/^URL: /),
      "This row has no name",
    ]);
    expect([await list("/systems"), await list("/vendors")]).toEqual([[], []]);
  });

  it("asks which person is meant, unless one of them already owns it", async () => {
    await admin.call("POST", "/people", { name: "Lee Park", email: "lee@example.com" });
    await admin.call("POST", "/people", { name: "Lee Park" });
    expect(errors(await preview("systems", "Name,Owners\nPayroll,Lee Park"))).toEqual([
      expect.stringMatching(/^Owners: 2 people are called Lee Park/),
    ]);
    await load("systems", "Name,Owners\nPayroll,LEE PARK <Lee@Example.com>");
    expect(results(await load("systems", "Name,Owners\nPayroll,Lee Park (technical)"))).toEqual([["unchanged", []]]);
    expect(await list("/people")).toHaveLength(5);
    const wrong = "Name,Owners\nA,Kim (Boss)\nB,Kim <not an address>\nC,(Champion)";
    expect(errors(await preview("systems", wrong))).toEqual([
      expect.stringMatching(/^Owners: "Boss" isn't one of/),
      expect.stringMatching(/has an address that isn't right$/),
      expect.stringMatching(/has no name$/),
    ]);
  });

  it("won't touch services while that module is off, or say more than that one is there", async () => {
    await admin.call("POST", "/systems", { name: "Benefits", kind: "service" });
    await turn({ services: false });
    const body = await load("systems", "Name,Kind,Category\nBenefits,,HR\nDental,Service,\nBenefits,System,");
    expect(body.counts.error).toBe(3);
    expect(new Set(errors(body))).toEqual(
      new Set(["This is a service. Turn on Services in the organization's settings first."]),
    );
    expect(await text("systems")).not.toContain("Benefits");
  });
});

describe("renewals and cost in a file", () => {
  const HEAD = "Name,Renewal date,Notice days,Cost,Currency,Cost period,Seats,Contract link";
  const LINK = "https://files.example/contract/9";

  it("come in, go out and come back the same, and correct one part at a time", async () => {
    const row = `Teams,2027-03-31,"1,000","12,000.50",usd,year,"1,200",${LINK}`;
    expect(results(await load("systems", `${HEAD}\n${row}\nBox,,,900,JPY,Month,0,`))).toMatchObject([
      ["create", expect.anything()],
      ["create", expect.anything()],
    ]);
    const details = async (name: string) =>
      (await list("/systems")).find((s: { name: string }) => s.name === name).details;
    expect(await details("Teams")).toMatchObject({
      renewalDate: "2027-03-31",
      noticeDays: 1000,
      contract: { cost: { amount: 1_200_050, currency: "USD", period: "year" }, seats: 1200, url: LINK },
    });
    expect((await details("Box")).contract).toEqual({
      cost: { amount: 900, currency: "JPY", period: "month" },
      seats: 0,
      url: null,
    });
    const file = await text("systems");
    expect(file).toContain(`2027-03-31,1000,12000.50,USD,Year,1200,${LINK}`);
    expect((await preview("systems", file)).counts).toMatchObject({ unchanged: 2, update: 0, error: 0 });
    // Only the currency, so the amount stays what people read.
    expect(results(await load("systems", "Name,Currency\nBox,EUR"))).toEqual([["update", ["Currency"]]]);
    expect((await details("Box")).contract.cost).toEqual({ amount: 90_000, currency: "EUR", period: "month" });
    expect(results(await load("systems", "Name,Cost,Cost period\nTeams,13000,year"))).toEqual([["update", ["Cost"]]]);
  });

  it("say what's wrong with a cell, and need a cost's three parts", async () => {
    const wrong: [string, RegExp][] = [
      ["31/03/2027,,,,,,", /Renewal date: Enter a date like/],
      [",soon,,,,,", /Notice days: Enter a whole number/],
      [",,12,,,,", /Cost, Currency and Cost period together/],
      [",,12,DOLLAR,year,,", /Currency: "DOLLAR"/],
      [",,12.505,USD,year,,", /Cost: "12.505"/],
      [",,-12,USD,year,,", /Cost: "-12"/],
      [",,12,USD,decade,,", /Cost period: "decade"/],
      [",,,,,2.5,", /Seats: Enter a whole number/],
      [",,,,,,http://files.example/x", /Contract link: Enter a web address that starts with https/],
    ];
    const { rows } = await preview("systems", [HEAD, ...wrong.map(([row], i) => `S${i},${row}`)].join("\n"));
    rows.forEach((r: Row, i: number) => {
      expect(r.error).toMatch(wrong[i]?.[1] as RegExp);
    });
  });
});

describe("importing people and vendors", () => {
  it("matches people by email and adds teams by name", async () => {
    await admin.call("POST", "/people", { name: "Avery", email: "avery@example.com" });
    const csv =
      "Full name,Work email,Title,Department\nAvery Smith,AVERY@example.com,CFO,Finance\nBo,bo@example.com,,finance";
    expect((await load("people", csv)).counts).toMatchObject({ update: 1, create: 1, error: 0 });
    expect((await list("/teams")).map((t: { name: string }) => t.name)).toEqual(["Finance"]);
    const avery = (await list("/people")).find((p: { email: string }) => p.email === "avery@example.com");
    expect(avery).toMatchObject({ name: "Avery Smith", title: "CFO", team: { name: "Finance" } });
    // Whole words, because a random id can have these letters in it.
    expect(JSON.stringify(await log())).not.toMatch(/\b(avery|CFO)\b/i);
  });

  it("matches people without an email by name, and never makes a second one from an export", async () => {
    await admin.call("POST", "/people", { name: "Kim Ode", title: "Buyer" });
    await admin.call("POST", "/people", { name: "Kim Ode", title: "Driver" });
    const csv = "Name,Job title\nKim Ode,Buyer\nKim Ode,Driver\nKim Ode,Pilot";
    const body = await preview("people", csv);
    expect(body.rows.map((r: Row) => r.action)).toEqual(["unchanged", "unchanged", "error"]);
    expect(body.rows[2].error).toMatch(/^2 people are called Kim Ode/);
  });

  it("adds vendor contacts and keeps what the file leaves blank", async () => {
    await load("vendors", "Name,Status page,Contact name\nCarta,https://status.carta.example,Robin");
    await load("vendors", "Vendor,Contact email\ncarta,Robin@Carta.example");
    const [vendor] = await list("/vendors");
    expect(vendor).toMatchObject({
      name: "Carta",
      statusPageUrl: "https://status.carta.example",
      contactName: "Robin",
      contactEmail: "robin@carta.example",
    });
    expect(JSON.stringify(await log())).not.toMatch(/robin/i);
    await turn({ vendors: false });
    expect((await send("vendors", "Name\nX", true)).status).toBe(404);
    expect((await admin.call("GET", "/export/vendors")).status).toBe(404);
  });
});

describe("exporting", () => {
  it("comes back in with no changes, whatever people typed", async () => {
    await load("systems", FILE);
    const make = async (input: object) => (await admin.call("POST", "/systems", input)).body.id;
    await make({ name: "=SUM(1)", description: '"Quoted", with\na new line', category: "'=already" });
    const odd = await make({ name: "-Dash", description: "+1 555 0100", vendorName: "@Vendor; Inc" });
    for (const name of ["Semi; Colon", "Paren (Finance)", "Lt < Gt >", "@handle", "ops@example.com"]) {
      const personId = (await admin.call("POST", "/people", { name })).body.id;
      expect((await admin.call("POST", `/systems/${odd}/owners`, { personId, kind: "admin" })).status).toBe(201);
    }
    await admin.call("POST", "/people", { name: "Semi; Colon", title: "Another" });
    await admin.call("POST", `/systems/${odd}/updates`, { status: "outage", message: "=Down" });
    await admin.call("POST", "/teams", { name: "Ops" });
    await load("vendors", "Name,Contact phone,Notes\nAcme,+1 555 0100,-");
    for (const dataset of ["systems", "people", "vendors"]) {
      const file = await text(dataset);
      // Nothing a spreadsheet would run.
      expect(file).not.toMatch(/(^|,|\n)"?[=+@-]/);
      const { rows, counts } = await preview(dataset, file);
      expect(rows.filter((r: Row) => r.action !== "unchanged")).toEqual([]);
      expect(counts.unchanged).toBeGreaterThan(0);
    }
  });

  it("is for everyone, with the same details they see on the page", async () => {
    await load("systems", FILE);
    await admin.call("POST", "/people", { name: "Tomas", email: "tomas@example.com" });
    await admin.call("POST", "/invitations", { email: "tomas@example.com", role: "member" });
    for (const who of [reviewer, member]) expect(await text("systems", who)).toContain("Jane Doe <jane@example.com>");
    expect(await text("people")).toContain("Tomas,tomas@example.com,,,Invited");
    // Only admins see who's been invited.
    expect(await text("people", member)).toContain("Tomas,tomas@example.com,,,Can't sign in");
    const { status, headers, bytes } = await readText(member, org.id, "/export/systems");
    expect([status, headers.get("content-type")]).toEqual([200, "text/csv; charset=utf-8"]);
    expect(headers.get("content-disposition")).toMatch(
      /^attachment; filename="palouse-systems-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    // Excel needs the mark at the start to read accents.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(await text("people?template=true")).toBe("Name,Email,Job title,Team\r\n");
    expect((await admin.call("GET", "/export/secrets")).status).toBe(404);
    expect((await admin.call("GET", "/export/toString")).status).toBe(404);
  });

  it("is open to a read token, and importing to none", async () => {
    const tokenFor = async (scope: string) => {
      const { token } = (await admin.call("POST", "/tokens", { name: scope, scope })).body;
      return { cookie: "", authorization: `Bearer ${token}` };
    };
    const csv = "Name\nX";
    for (const scope of ["read", "write"]) {
      const headers = await tokenFor(scope);
      expect((await admin.call("POST", "/import/systems", { csv, apply: true }, headers)).status).toBe(403);
    }
    const res = await admin.call("GET", "/export/nonsense", undefined, await tokenFor("read"));
    expect(res.status).toBe(404);
    expect(await list("/systems")).toEqual([]);
  });
});

describe("a file", () => {
  it("is only taken from admins", async () => {
    for (const { call } of [reviewer, member]) {
      for (const apply of [true, false]) expect((await send("systems", "Name\nX", apply, call)).status).toBe(403);
    }
    expect(await list("/systems")).toEqual([]);
  });

  it("needs a name column, something in it, and to be a CSV", async () => {
    const why = async (csv: string) => {
      const { status, body } = await send("systems", csv, true);
      expect(status).toBe(400);
      return body.error;
    };
    expect(await why("Title\nX\n")).toMatch(/needs a column called "Name"/);
    expect(await why("Name\n\n,\n")).toMatch(/nothing under the headings/);
    expect(await why("PK\u0003\u0004\u0000\u0000")).toMatch(/isn't a CSV file/);
    expect(await why("")).toBe("The file is empty");
    expect(await why(`Name\n${"x\n".repeat(2001)}`)).toMatch(/has 2001 rows/);
    expect((await send("nonsense", "Name\nX", true)).status).toBe(404);
  });

  it("can be 2 MB, on this route only", async () => {
    const filler = `"${'""\n'.repeat(1000)}"`;
    const line = `A,${filler}\n`;
    const csv = `Name,Unread\n${line.repeat(Math.floor(IMPORT_MAX_CHARS / line.length) - 1)}`;
    expect((await preview("systems", csv)).counts).toMatchObject({ create: 1, error: 0 });
    expect((await send("systems", "x".repeat(IMPORT_MAX_CHARS + 1), false)).status).toBe(400);
    expect((await send("systems", "x".repeat(IMPORT_MAX_CHARS * 2 + 100_000), false)).status).toBe(413);
    expect((await admin.call("POST", "/teams", { name: "x".repeat(300_000) })).status).toBe(413);
  });

  it("with 2,000 rows is checked in good time", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `System ${i},Vendor ${i % 50},Person ${i % 300}`);
    const start = performance.now();
    const { counts, applied } = await load("systems", ["Name,Vendor,Owners", ...rows].join("\n"));
    expect(applied).toBe(true);
    expect(counts).toEqual({ create: 2000, update: 0, unchanged: 0, error: 0 });
    expect(performance.now() - start).toBeLessThan(20_000);
    // Every change is in the log, in one unbroken chain.
    const entries = await log();
    expect(entries.filter((e) => e.action === "system.created")).toHaveLength(2000);
    expect(entries.filter((e) => e.action === "system.owner_added")).toHaveLength(2000);
    expect((await admin.call("GET", "/audit/verify")).body).toEqual({ ok: true, count: entries.length });
  }, 30_000);
});

describe("getting started", () => {
  const show = async (who = admin) => (await who.call("GET", "/getting-started")).body;
  it("follows what's there, and goes away when it's done", async () => {
    // Three people are here already.
    expect(await show()).toEqual({
      show: true,
      steps: { systems: false, owners: false, team: true },
      withoutOwner: 0,
    });
    await load("systems", "Name,Owners\nPayroll,\nOld one,");
    expect(await show()).toMatchObject({ show: true, steps: { systems: true, owners: false }, withoutOwner: 2 });
    await load("systems", "Name,Owners,Lifecycle\nPayroll,Kim,\nOld one,,Retired");
    expect(await show()).toMatchObject({ show: false, steps: { owners: true }, withoutOwner: 0 });
  });

  it("is for admins, and can be put away for all of them", async () => {
    for (const { call } of [reviewer, member]) {
      expect((await call("GET", "/getting-started")).status).toBe(403);
      expect((await call("POST", "/getting-started/dismiss")).status).toBe(403);
    }
    expect((await show()).show).toBe(true);
    expect((await admin.call("POST", "/getting-started/dismiss")).status).toBe(204);
    expect((await show(await join(org.id, "admin", "Omar"))).show).toBe(false);
    // Changing modules afterwards doesn't bring it back.
    await turn({ services: false });
    expect((await show()).show).toBe(false);
  });
});
