import { iconsIn, imageType } from "@palouse/core";
import { schema } from "@palouse/db";
import type { SafeGet } from "@palouse/safe-fetch";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createServer } from "../src/app.ts";
import { config } from "../src/config.ts";
import { auth, db, join, newOrganization, ownerDb, server, sites } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
type Named = { id: string; name: string };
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

const add = async (input: object) => (await admin.call("POST", "/systems", input)).body.id as string;
const see = async (id: string, who = admin) => (await who.call("GET", `/systems/${id}`)).body;
const last = async () => (await admin.call("GET", "/audit")).body[0];
const personOf = async (who: Person) =>
  (await admin.call("GET", "/people")).body.find((p: { email: string }) => p.email === who.email).id as string;
const own = async (id: string, who: Person, kind = "business") =>
  admin.call("POST", `/systems/${id}/owners`, { personId: await personOf(who), kind });
const post = (id: string, status: string, message = "x", who = admin) =>
  who.call("POST", `/systems/${id}/updates`, { status, message });
const vendorNames = async () => (await admin.call("GET", "/vendors")).body.map((v: Named) => v.name);
const stored = () => ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, org.id));

describe("adding systems", () => {
  it("is for admins, and refuses a name that's taken", async () => {
    for (const who of [reviewer, member]) {
      expect((await who.call("POST", "/systems", { name: "NetSuite" })).status).toBe(403);
      expect((await who.call("POST", "/systems/bulk", { systems: [{ name: "NetSuite" }] })).status).toBe(403);
    }
    expect((await admin.call("GET", "/systems")).body).toEqual([]);
    const id = await add({ name: "NetSuite", vendorName: "Oracle", url: "https://netsuite.com", criticality: "high" });
    expect(await last()).toMatchObject({ action: "system.created", entityName: "NetSuite" });
    expect(await see(id, member)).toMatchObject({
      name: "NetSuite",
      details: { kind: "system", vendorName: "Oracle", criticality: "high", canEdit: false },
      vendor: { name: "Oracle" },
      canDelete: false,
    });
    const again = await admin.call("POST", "/systems", { name: "net suite", vendorName: "Someone else" });
    expect(again.status).toBe(409);
    // What was refused left no vendor behind.
    expect(await vendorNames()).toEqual(["Oracle"]);
  });

  it("in bulk skips what's here or repeated, and saves nothing if one is wrong", async () => {
    await add({ name: "Slack" });
    const systems = [{ name: "slack", vendorName: "Nobody" }, { name: "Asana" }, { name: "ASANA" }, { name: "Box" }];
    const { body } = await admin.call("POST", "/systems/bulk", { systems });
    expect(body.created.map((s: Named) => s.name)).toEqual(["Asana", "Box"]);
    expect(body.skipped).toEqual(["slack", "ASANA"]);
    expect(await vendorNames()).toEqual([]);
    const bad = [{ name: "Coda" }, { name: "Miro", url: "javascript:alert(1)" }];
    expect((await admin.call("POST", "/systems/bulk", { systems: bad })).status).toBe(400);
    expect((await admin.call("POST", "/systems/bulk", { systems: [] })).status).toBe(400);
    expect((await admin.call("GET", "/systems")).body).toHaveLength(3);
  });

  it("offers well-known ones, and says which are here", async () => {
    await add({ name: "slack", vendorName: "Salesforce Inc" });
    const { body } = await member.call("GET", "/starter-catalog");
    expect(body.systems.find((s: Named) => s.name === "Slack").listed).toBe(true);
    expect(body.systems.find((s: Named) => s.name === "Asana").listed).toBe(false);
    // Spelled the way the catalog does.
    expect(body.vendors[0]).toEqual({ name: "Salesforce", yours: true, systems: 1 });
    expect(body.vendors.filter((v: Named) => v.name === "Salesforce")).toHaveLength(1);
  });
});

describe("owners", () => {
  it("are named by admins and by each other, and each kind only once", async () => {
    const id = await add({ name: "NetSuite" });
    const personId = await personOf(reviewer);
    const naming = { personId, kind: "technical" };
    expect((await member.call("POST", `/systems/${id}/owners`, naming)).status).toBe(403);
    expect((await reviewer.call("POST", `/systems/${id}/owners`, naming)).status).toBe(403);
    expect((await own(id, member)).status).toBe(201);
    expect((await own(id, member)).status).toBe(409);
    expect((await own(id, member, "champion")).status).toBe(201);
    expect((await member.call("POST", `/systems/${id}/owners`, naming)).status).toBe(201);
    expect(await last()).toMatchObject({ action: "system.owner_added", after: { owner: "Ravi", kind: "technical" } });
    expect(JSON.stringify(await stored())).not.toMatch(/Ravi|Mia/);

    const { owners } = (await see(id)).details;
    expect(owners.map((o: { name: string; kind: string }) => `${o.name} ${o.kind}`)).toEqual([
      "Mia business",
      "Mia champion",
      "Ravi technical",
    ]);
    for (const o of owners.slice(0, 2)) {
      expect((await reviewer.call("DELETE", `/systems/${id}/owners/${o.id}`)).status).toBe(204);
    }
    expect(await last()).toMatchObject({ action: "system.owner_removed", before: { owner: "Mia" } });
    // Once off the list, there's nothing left that they can do.
    expect((await member.call("PATCH", `/systems/${id}`, { category: "ERP" })).status).toBe(403);
    expect((await member.call("DELETE", `/systems/${id}/owners/${owners[2].id}`)).status).toBe(403);
    expect((await post(id, "outage", "x", member)).status).toBe(403);
  });

  it("can be people who don't sign in, and never open another system", async () => {
    const [id, other] = [await add({ name: "NetSuite" }), await add({ name: "Snowflake" })];
    const lena = (await admin.call("POST", "/people", { name: "Lena" })).body.id;
    await admin.call("POST", `/systems/${id}/owners`, { personId: lena, kind: "admin" });
    expect((await see(id)).details.owners).toMatchObject([{ name: "Lena", canSignIn: false }]);
    await own(id, member);
    const dataUrl = "data:image/png;base64,AAAA";
    const tries: [string, string, object?][] = [
      ["PATCH", "", { category: "x" }],
      ["POST", "/owners", { personId: lena, kind: "admin" }],
      ["POST", "/updates", { status: "outage", message: "x" }],
      ["PUT", "/logo", { dataUrl }],
      ["DELETE", "/logo"],
      ["DELETE", ""],
    ];
    for (const [method, path, json] of tries) {
      expect([method, path, (await member.call(method, `/systems/${other}${path}`, json)).status]).toEqual([
        method,
        path,
        403,
      ]);
    }
    // Deleting is for admins, on their own system too.
    expect((await member.call("DELETE", `/systems/${id}`)).status).toBe(403);
    expect((await see(other)).details).toMatchObject({ owners: [], problem: null, category: null });
  });
});

describe("status updates", () => {
  it("show the newest one until it's working again", async () => {
    const id = await add({ name: "NetSuite" });
    await own(id, member);
    expect((await post(id, "outage", " ")).status).toBe(400);
    expect((await post(id, "broken")).status).toBe(400);
    expect((await post(id, "outage", "Call Jo on 555-0100", member)).status).toBe(201);
    expect(await last()).toMatchObject({ action: "system.status_posted", after: { status: "outage" } });
    expect(JSON.stringify(await stored())).not.toContain("555-0100");
    expect((await see(id)).details.problem).toMatchObject({ status: "outage", author: "Mia" });
    expect((await reviewer.call("GET", "/overview")).body.problems).toMatchObject([
      { id, name: "NetSuite", problem: { status: "outage" } },
    ]);
    await post(id, "operational", "Back");
    expect((await see(id)).details.problem).toBeNull();
    expect((await member.call("GET", "/overview")).body.problems).toEqual([]);

    const { updates } = await see(id);
    expect(updates.map((u: { status: string }) => u.status)).toEqual(["operational", "outage"]);
    // Taking the all-clear back means it's still down.
    expect((await member.call("DELETE", `/systems/${id}/updates/${updates[0].id}`)).status).toBe(204);
    expect((await see(id)).details.problem.status).toBe("outage");
    expect((await reviewer.call("DELETE", `/systems/${id}/updates/${updates[1].id}`)).status).toBe(403);
  });

  it("are listed newest first, up to a number", async () => {
    const id = await add({ name: "NetSuite" });
    for (let n = 1; n <= 12; n++) await post(id, "degraded", `${n}`);
    const seen = async (query = "") =>
      (await member.call("GET", `/systems/${id}/updates${query}`)).body.map((u: { message: string }) => u.message);
    expect(await seen("?limit=2")).toEqual(["12", "11"]);
    expect(await seen()).toHaveLength(12);
    expect((await see(id)).updates).toHaveLength(10);
    for (const limit of ["0", "101", "x"]) {
      expect((await member.call("GET", `/systems/${id}/updates?limit=${limit}`)).status).toBe(400);
    }
  });
});

describe("vendors", () => {
  it("are managed by admins, seen by everyone, and leave contacts out of the log", async () => {
    const input = {
      name: "Oracle",
      contactName: "Jo Vane",
      contactEmail: "jo@oracle.example",
      contactPhone: "555-0100",
      notes: "Renews in May",
      statusPageUrl: "https://status.oracle.example",
    };
    const id = (await admin.call("POST", "/vendors", input)).body.id;
    expect((await member.call("GET", `/vendors/${id}`)).body).toMatchObject(input);
    for (const who of [reviewer, member]) {
      expect((await who.call("POST", "/vendors", { name: "X" })).status).toBe(403);
      expect((await who.call("PATCH", `/vendors/${id}`, { notes: "x" })).status).toBe(403);
      expect((await who.call("DELETE", `/vendors/${id}`)).status).toBe(403);
    }
    expect((await admin.call("POST", "/vendors", { name: "ORACLE Corp." })).status).toBe(409);
    await admin.call("PATCH", `/vendors/${id}`, { contactPhone: "555-0199", notes: "" });
    const event = await last();
    expect(event).toMatchObject({ action: "vendor.updated", entityName: "Oracle" });
    expect([...event.after.changed].sort()).toEqual(["contactPhone", "notes"]);
    expect(JSON.stringify(await stored())).not.toMatch(/Oracle|Jo Vane|jo@|555-0|Renews/);
    for (const json of [{}, { name: "--" }, { website: "javascript:alert(1)" }, { contactEmail: "x" }]) {
      expect((await admin.call("PATCH", `/vendors/${id}`, json)).status).toBe(400);
    }
  });

  it("are one record however a system spells them, and only admins add one that way", async () => {
    const id = await add({ name: "Teams", vendorName: "microsoft corporation" });
    expect((await see(id)).details.vendorName).toBe("Microsoft");
    const other = await add({ name: "Excel", vendorName: "Microsoft, Inc." });
    expect((await see(other)).vendor.id).toBe((await see(id)).vendor.id);
    await own(id, member);
    const name = (vendorName: string | null) => member.call("PATCH", `/systems/${id}`, { vendorName });
    expect(await name("Made Up")).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining("ask an admin") },
    });
    expect((await name("MICROSOFT")).status).toBe(200);
    expect((await name(null)).status).toBe(200);
    expect((await see(id)).vendor).toBeNull();
    expect(await vendorNames()).toEqual(["Microsoft"]);
  });

  it("take a new name to their systems, lend them a status page, and leave them when deleted", async () => {
    const id = await add({ name: "NetSuite", vendorName: "Oracle" });
    const vendor = (await see(id)).vendor.id;
    const statusPageUrl = "https://status.oracle.example";
    await admin.call("PATCH", `/vendors/${vendor}`, { name: "Oracle NetSuite", statusPageUrl });
    expect(await see(id)).toMatchObject({
      details: { vendorName: "Oracle NetSuite" },
      statusPage: { url: statusPageUrl, vendors: true },
    });
    await admin.call("PATCH", `/systems/${id}`, { statusPageUrl: "https://own.example" });
    expect((await see(id)).statusPage).toEqual({ url: "https://own.example", vendors: false });
    await post(id, "degraded");
    expect((await member.call("GET", `/vendors/${vendor}`)).body.systems).toMatchObject([
      { id, name: "NetSuite", problem: { status: "degraded" } },
    ]);
    expect((await admin.call("DELETE", `/vendors/${vendor}`)).status).toBe(204);
    expect(await see(id)).toMatchObject({ vendor: null, details: { vendorName: null } });
    const about = (await admin.call("GET", `/audit?about=${id}`)).body;
    expect(about[0]).toMatchObject({
      action: "system.updated",
      before: { vendor: "A vendor that was deleted" },
      after: { vendor: null },
    });
    expect(about.every((e: { entityId: string }) => e.entityId === id)).toBe(true);
  });
});

describe("deleting and combining", () => {
  it("won't delete one that an app needs, even a retired app, and says which", async () => {
    const systems = [{ name: "NetSuite", classification: "internal" }];
    const app = (await admin.call("POST", "/apps", { name: "Rates", riskTier: "team", systems })).body;
    const id = app.systems[0].id;
    await admin.call("PATCH", `/apps/${app.id}`, { retired: true });
    for (const who of [reviewer, member]) expect((await who.call("DELETE", `/systems/${id}`)).status).toBe(403);
    const refused = await admin.call("DELETE", `/systems/${id}`);
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining("Rates") } });
    await admin.call("PATCH", `/apps/${app.id}`, { systems: [] });
    await own(id, member);
    await post(id, "outage");
    await ownerDb
      .insert(schema.systemLogo)
      .values({ organizationId: org.id, systemId: id, contentType: "image/png", image: Buffer.from("x") });
    expect((await admin.call("DELETE", `/systems/${id}`)).status).toBe(204);
    expect((await admin.call("GET", `/systems/${id}`)).status).toBe(404);
    expect(await last()).toMatchObject({ action: "system.deleted", entityName: "NetSuite" });
  });

  it("combining keeps every update, a logo and the vendor", async () => {
    const [from, to] = [await add({ name: "Net-Suite 2", vendorName: "Oracle" }), await add({ name: "NetSuite" })];
    await post(to, "operational", "Fine");
    await post(from, "outage", "Down");
    const image = Buffer.from("logo");
    await ownerDb
      .insert(schema.systemLogo)
      .values({ organizationId: org.id, systemId: from, contentType: "image/png", image });
    const { body } = await reviewer.call("PATCH", `/systems/${from}`, { name: "NetSuite", combine: true });
    expect(body).toEqual({ id: to });
    const { details, updates, vendor } = await see(to);
    expect(updates.map((u: { message: string }) => u.message)).toEqual(["Down", "Fine"]);
    expect(details).toMatchObject({ vendorName: "Oracle", problem: { status: "outage" }, logoAt: expect.any(String) });
    expect(vendor.name).toBe("Oracle");

    // Where both have a logo, the one that stays keeps its own.
    const third = await add({ name: "NS" });
    await ownerDb
      .insert(schema.systemLogo)
      .values({ organizationId: org.id, systemId: third, contentType: "image/png", image: Buffer.from("other") });
    await admin.call("PATCH", `/systems/${third}`, { name: "NetSuite", combine: true });
    const logos = await ownerDb.select().from(schema.systemLogo).where(eq(schema.systemLogo.organizationId, org.id));
    expect(logos).toMatchObject([{ systemId: to, image }]);
  });
});

describe("modules that are off", () => {
  it("hide services everywhere, keep them, and close the vendor pages", async () => {
    const id = await add({ name: "Payroll run", kind: "service", vendorName: "ADP" });
    await own(id, member);
    await post(id, "outage");
    const vendor = (await see(id)).vendor.id;
    expect((await member.call("GET", "/overview")).body.counts).toMatchObject({ systems: 0, services: 1, vendors: 1 });
    expect((await member.call("GET", "/search?q=payroll")).body).toMatchObject([{ type: "service", id }]);

    await turn({ services: false });
    for (const who of [admin, member]) {
      expect((await who.call("GET", "/systems")).body).toEqual([]);
      expect((await who.call("GET", "/search?q=payroll")).body).toEqual([]);
      expect((await who.call("GET", "/overview")).body).toMatchObject({
        counts: { systems: 0, services: null },
        problems: [],
        systemsWithoutOwner: { total: 0 },
      });
      const closed: [string, string, object?][] = [
        ["GET", ""],
        ["GET", "/updates"],
        ["PATCH", "", { name: "X" }],
        ["POST", "/updates", { status: "outage", message: "x" }],
        ["GET", "/logo"],
      ];
      for (const [method, path, json] of closed) {
        expect([path, (await who.call(method, `/systems/${id}${path}`, json)).status]).toEqual([path, 404]);
      }
    }
    expect((await member.call("GET", `/people/${await personOf(member)}`)).body.systems).toEqual([]);
    expect((await member.call("GET", `/vendors/${vendor}`)).body.systems).toEqual([]);
    expect((await member.call("GET", "/vendors")).body[0].systems).toBe(0);
    expect((await admin.call("POST", "/systems", { name: "401k", kind: "service" })).status).toBe(404);

    await turn({ services: true, vendors: false });
    expect((await see(id)).vendor).toBeNull();
    expect((await see(id)).details).toMatchObject({ vendorName: "ADP", vendorId: null });
    for (const [method, path] of [
      ["GET", ""],
      ["POST", ""],
      ["GET", `/${vendor}`],
      ["PATCH", `/${vendor}`],
      ["DELETE", `/${vendor}`],
    ] as const) {
      const json = method === "GET" || method === "DELETE" ? undefined : { name: "X" };
      expect([method, (await admin.call(method, `/vendors${path}`, json)).status]).toEqual([method, 404]);
    }
    expect((await member.call("GET", "/search?q=adp")).body).toMatchObject([{ type: "service" }]);
    await turn({ systems: false, services: false });
    for (const path of ["/starter-catalog", "/vendors", `/systems/${id}`, `/systems/${id}/updates`]) {
      expect([path, (await admin.call("GET", path)).status]).toEqual([path, 404]);
    }
  });
});

const PNG = Buffer.from("\x89PNG\r\n\x1a\nrest", "latin1");
const dataUrl = (image: Buffer, type = "image/png") => `data:${type};base64,${image.toString("base64")}`;
const image = async (path: string, who = member) =>
  server.request(`/api/v1${path}${path.includes("?") ? "&" : "?"}organization=${org.id}`, {
    headers: { cookie: who.cookie },
  });

describe("uploaded logos", () => {
  it("are images of the right kind and size, and are served so that they can't do anything", async () => {
    const id = await add({ name: "NetSuite" });
    const put = (url: string, who = admin) => who.call("PUT", `/systems/${id}/logo`, { dataUrl: url });
    expect((await put(dataUrl(PNG), member)).status).toBe(403);
    expect((await put(dataUrl(PNG), reviewer)).status).toBe(403);
    expect((await image(`/systems/${id}/logo`)).status).toBe(204);
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    for (const bad of [
      dataUrl(svg, "image/png"),
      dataUrl(Buffer.from("<html>")),
      "https://x.example/a.png",
      "data:,x",
    ]) {
      expect((await put(bad)).status).toBe(400);
    }
    expect((await see(id)).details.logoAt).toBeNull();

    const biggest = Buffer.concat([PNG, Buffer.alloc(256 * 1024 - PNG.length)]);
    expect((await put(dataUrl(biggest))).status).toBe(204);
    expect((await put(dataUrl(Buffer.concat([biggest, Buffer.alloc(1)])))).status).toBe(400);
    expect((await put(dataUrl(Buffer.concat([biggest, biggest])))).status).toBe(413);
    // Only this route takes more.
    const large = { name: "x", description: "x".repeat(300 * 1024) };
    expect((await admin.call("POST", "/systems", large)).status).toBe(413);

    await own(id, member);
    // Whatever the browser calls it, the first bytes decide.
    expect((await put(dataUrl(PNG, "text/html"), member)).status).toBe(204);
    const res = await image(`/systems/${id}/logo`);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(await last()).toMatchObject({ action: "system.logo_changed" });
    expect((await member.call("DELETE", `/systems/${id}/logo`)).status).toBe(204);
    expect((await member.call("DELETE", `/systems/${id}/logo`)).status).toBe(404);
  });

  it("can only be reached by naming the organization in the address, on image routes", async () => {
    const other = await newOrganization();
    const both = await join(other.id, "member");
    expect((await image("/systems", both)).status).toBe(200);
    // Elsewhere the address is ignored, so that's their own organization's list.
    await add({ name: "NetSuite" });
    expect(await (await image("/systems", both)).json()).toEqual([]);
    expect((await image("/icons?url=https://asana.com", both)).status).toBe(403);
  });
});

describe("icons from websites", () => {
  let asked: string[];
  const answer = (found: Record<string, [type: string, body: string | Buffer]>): SafeGet => {
    asked = [];
    return async (url) => {
      asked.push(url);
      const page = found[url];
      if (!page) return { status: 404, url, contentType: "text/html", body: Buffer.from("no") };
      return { status: 200, url, contentType: page[0], body: Buffer.from(page[1]) };
    };
  };
  const rows = (domain: string) =>
    ownerDb
      .select()
      .from(schema.siteIcon)
      .where(and(eq(schema.siteIcon.organizationId, org.id), eq(schema.siteIcon.domain, domain)));
  const age = (domain: string, days: number) =>
    ownerDb
      .update(schema.siteIcon)
      .set({ fetchedAt: new Date(Date.now() - days * 86_400_000) })
      .where(and(eq(schema.siteIcon.organizationId, org.id), eq(schema.siteIcon.domain, domain)));

  it("knows an image by its first bytes", () => {
    expect(imageType(PNG)).toBe("image/png");
    expect(imageType(Buffer.from("\xff\xd8\xff\xe0", "latin1"))).toBe("image/jpeg");
    expect(imageType(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(imageType(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
    expect(imageType(Buffer.from([0, 0, 1, 0, 1]))).toBe("image/x-icon");
    expect(imageType(Buffer.from('<?xml version="1.0"?><svg/>'))).toBe("image/svg+xml");
    for (const text of ["<svg><script>x</script></svg>", "<html><svg/>", "", "%PDF"]) {
      expect(imageType(Buffer.from(text))).toBeNull();
    }
  });

  it("picks the sharpest icon that a page names, and only over https", () => {
    const html = `<link rel="stylesheet" href="/a.css"><link rel=icon href=/small.png sizes=16x16>
      <LINK href='/big.png?a=1&amp;b=2' rel='shortcut icon' sizes='192x192'><link rel="icon" href="/splash.png" sizes="1024x1024">
      <link rel="apple-touch-icon" href="//cdn.example/touch.png"><link rel="icon" href="http://plain.example/x.png">
      <link rel="mask-icon" href="/mask.svg"><link rel="icon">`;
    expect(iconsIn(html, "https://site.example/home/")).toEqual([
      "https://site.example/big.png?a=1&b=2",
      "https://cdn.example/touch.png",
      "https://site.example/small.png",
      "https://site.example/splash.png",
      "https://site.example/favicon.ico",
    ]);
  });

  it("reads a page that's made to be slow without holding up the server", () => {
    const digits = `<link rel="icon" sizes="${"0".repeat(900)}" href="/a.png">`.repeat(500);
    const open = "<link rel=icon ".repeat(30_000);
    const started = Date.now();
    for (const html of [digits, open, `<link${" ".repeat(400_000)}`]) iconsIn(html, "https://site.example/");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("are fetched once and kept, and a failed try waits a day", async () => {
    const id = await add({ name: "Dock tool", url: "https://dock.example/login?x=1" });
    sites.get = answer({
      "https://dock.example/": ["text/html", '<link rel="icon" href="/i.png">'],
      "https://dock.example/i.png": ["text/plain", PNG],
    });
    const found = await Promise.all([1, 2, 3].map(() => image(`/systems/${id}/logo`)));
    expect(found.map((r) => r.headers.get("content-type"))).toEqual(["image/png", "image/png", "image/png"]);
    // Only the website, and never the page that the link opens.
    expect(asked).toEqual(["https://dock.example/", "https://dock.example/i.png"]);

    // A month later the website is gone. The old icon stays, and Palouse asks again a day after that.
    await age("dock.example", 31);
    sites.get = answer({});
    expect((await image(`/systems/${id}/logo`)).status).toBe(200);
    expect(asked.length).toBeGreaterThan(0);
    asked = [];
    expect((await image(`/systems/${id}/logo`)).status).toBe(200);
    expect(asked).toEqual([]);

    const none = await add({ name: "Quiet tool", url: "https://quiet.example" });
    expect((await image(`/systems/${none}/logo`)).status).toBe(204);
    asked = [];
    await image(`/systems/${none}/logo`);
    expect(asked).toEqual([]);
    await age("quiet.example", 2);
    await image(`/systems/${none}/logo`);
    expect(asked.length).toBeGreaterThan(0);
    // Looking at a page isn't a change to anything, so it's not in the log.
    expect(await last()).toMatchObject({ action: "system.created" });
  });

  it("fall back to the vendor's website, and an uploaded logo comes first", async () => {
    const id = await add({ name: "Dock tool", url: "https://dock.example", vendorName: "Dock Co" });
    await admin.call("PATCH", `/vendors/${(await see(id)).vendor.id}`, { website: "https://dockco.example" });
    sites.get = answer({ "https://dockco.example/favicon.ico": ["image/x-icon", Buffer.from([0, 0, 1, 0, 1])] });
    expect((await image(`/systems/${id}/logo`)).headers.get("content-type")).toBe("image/x-icon");
    await admin.call("PUT", `/systems/${id}/logo`, { dataUrl: dataUrl(PNG) });
    asked = [];
    expect((await image(`/systems/${id}/logo`)).headers.get("content-type")).toBe("image/png");
    expect(asked).toEqual([]);
    await admin.call("DELETE", `/systems/${id}/logo`);
    expect((await image(`/systems/${id}/logo`)).headers.get("content-type")).toBe("image/x-icon");
  });

  it("can't be asked for from any other website", async () => {
    sites.get = answer({});
    for (const url of ["https://attacker.example", "http://169.254.169.254/", "file:///etc/passwd", "x", ""]) {
      expect((await image(`/icons?url=${encodeURIComponent(url)}`)).status).toBe(204);
    }
    expect(asked).toEqual([]);
    expect(await rows("attacker.example")).toEqual([]);
    await image(`/icons?url=${encodeURIComponent("https://asana.com")}`);
    expect(asked[0]).toBe("https://asana.com/");
    expect(asked.length).toBeLessThanOrEqual(5);
    expect(await rows("asana.com")).toMatchObject([{ image: null }]);
  });

  it("aren't looked for by a token that only reads, which gets the one that's there", async () => {
    const id = await add({ name: "Dock tool", url: "https://dock.example" });
    const { token } = (await admin.call("POST", "/tokens", { name: "Reader" })).body;
    const withToken = async () => {
      const headers = { authorization: `Bearer ${token}` };
      return (await server.request(`/api/v1/systems/${id}/logo`, { headers })).status;
    };
    sites.get = answer({ "https://dock.example/favicon.ico": ["image/png", PNG] });
    asked = [];
    expect(await withToken()).toBe(204);
    expect(asked).toEqual([]);
    await image(`/systems/${id}/logo`);
    expect(await withToken()).toBe(200);
  });

  it("aren't fetched when that's turned off", async () => {
    const id = await add({ name: "Dock tool", url: "https://dock.example" });
    sites.get = answer({});
    const offline = createServer({ db, auth, config, onScan: () => {} } as Parameters<typeof createServer>[0]);
    const res = await offline.request(`/api/v1/systems/${id}/logo?organization=${org.id}`, {
      headers: { cookie: member.cookie },
    });
    expect(res.status).toBe(204);
    expect(asked).toEqual([]);
  });
});

describe("API tokens", () => {
  it("read systems and vendors, and with write access add a system or say how it's doing", async () => {
    // Anyone who makes a token needs two-step sign-in, whatever their role.
    await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, member.email));
    const id = await add({ name: "NetSuite", vendorName: "Oracle" });
    const vendor = (await see(id)).vendor.id;
    const tokenOf = async (who: Person, scope: string) => {
      const { token } = (await who.call("POST", "/tokens", { name: "x", scope })).body;
      return (method: string, path: string, json?: unknown) =>
        who.call(method, path, json, { cookie: "", authorization: `Bearer ${token}` });
    };
    const read = await tokenOf(member, "read");
    for (const path of [`/systems/${id}`, `/systems/${id}/updates`, "/vendors", `/vendors/${vendor}`]) {
      expect([path, (await read("GET", path)).status]).toEqual([path, 200]);
    }
    expect((await read("POST", `/systems/${id}/updates`, { status: "outage", message: "x" })).status).toBe(403);
    const update = { status: "outage", message: "The monitor can't reach it" };
    const write = await tokenOf(admin, "write");
    expect((await write("POST", `/systems/${id}/updates`, update)).status).toBe(201);
    expect((await write("POST", "/systems", { name: "Snowflake" })).status).toBe(201);
    // A token has no more reach than its person.
    const theirs = await tokenOf(member, "write");
    expect((await theirs("POST", `/systems/${id}/updates`, update)).status).toBe(403);
    expect((await theirs("POST", "/systems", { name: "X" })).status).toBe(403);
  });
});
