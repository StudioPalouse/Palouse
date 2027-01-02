import { type claimScan, finishScan } from "@palouse/core";
import { schema } from "@palouse/db";
import type { Signs } from "@palouse/sarif";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, db, join, newOrganization, ownerDb } from "./helpers.ts";

type Sign = Signs["list"][number];
const host = (name: string, path = "src/a.ts"): Sign => ({ kind: "host", name, path, line: 4, called: true });
const pack = (name: string): Sign => ({ kind: "package", name, path: "package.json", line: null, called: false });

let orgId: string;
let admin: Client;
let member: Client;
let other: Client;
beforeAll(async () => {
  orgId = (await newOrganization("Seen")).id;
  admin = (await join(orgId, "admin")).call;
  member = (await join(orgId, "member")).call;
  other = (await join(orgId, "member")).call;
});

let made = 0;
/** Linked to a repo of its own, as if someone had added it from there. */
const addApp = async (call = admin) => {
  const { id } = (await call("POST", "/apps", { name: `Seen ${++made}`, riskTier: "team" })).body;
  await ownerDb.insert(schema.appSource).values({
    organizationId: orgId,
    appId: id,
    provider: "github",
    repoId: `seen-${made}`,
    fullName: `acme/seen-${made}`,
    private: false,
    branch: "main",
    folder: "",
    commit: "c0ffee",
    detected: {
      name: "x",
      description: "",
      builder: { value: "unknown", evidence: [] },
      deployedUrl: null,
      systems: [],
    },
    readAt: new Date(),
  });
  return id as string;
};
/** A finished scan that saw this, without a scanner. */
const scan = async (appId: string, list: Sign[], complete = true) => {
  const [source] = await ownerDb.select().from(schema.appSource).where(eq(schema.appSource.appId, appId));
  const [row] = await ownerDb
    .insert(schema.scan)
    .values({
      organizationId: orgId,
      appId,
      status: "running",
      trigger: "manual",
      attempts: 1,
      leaseUntil: new Date(Date.now() + 600_000),
      repoId: source?.repoId ?? "",
      fullName: source?.fullName ?? "",
      branch: "main",
      folder: "",
    })
    .returning();
  const job = {
    id: row?.id ?? "",
    organizationId: orgId,
    appId,
    attempt: 1,
    checks: [],
    unsure: [],
  } as unknown as NonNullable<Awaited<ReturnType<typeof claimScan>>>;
  await finishScan(
    db,
    job,
    { commit: "c0ffee", files: 1 },
    {
      error: null,
      runs: [{ tool: "palouse", version: "1", ok: true, ms: 1, error: null, complete: true }],
      findings: [],
      notes: [],
      files: 1,
      seen: 1,
      skipped: [],
      vulnerabilityDataAt: null,
      signs: { list, complete },
      packages: null,
      source: null,
      review: null,
      standards: null,
      agentFiles: null,
    },
  );
};
const app = async (id: string, call = admin) => (await call("GET", `/apps/${id}`)).body;
const seen = async (id: string) => (await app(id)).seen.systems.map((s: { name: string }) => s.name);
const post = (id: string, path: string, input: object, call = admin) => call("POST", `/apps/${id}/${path}`, input);

describe("systems that a scan sees", () => {
  it("only suggests, with the file and line, until someone adds it and says how sensitive it is", async () => {
    const id = await addApp();
    await scan(id, [host("*.suitetalk.api.netsuite.com", "src/orders.ts")]);
    expect(await app(id)).toMatchObject({
      systems: [],
      seen: {
        systems: [
          { key: "netsuite", name: "NetSuite", evidence: ["*.suitetalk.api.netsuite.com in src/orders.ts, line 4"] },
        ],
        hosts: [],
      },
    });
    expect((await post(id, "seen-systems/add", { key: "netsuite" })).status).toBe(400);
    const added = await post(id, "seen-systems/add", { key: "netsuite", classification: "confidential" });
    expect(added.body).toMatchObject({
      systems: [{ name: "NetSuite", classification: "confidential", missing: false }],
      seen: { systems: [] },
    });
    const [entry] = (await admin("GET", "/audit")).body;
    expect(entry).toMatchObject({
      action: "app.updated",
      after: { systems: [{ name: "NetSuite", classification: "confidential" }] },
    });
    await scan(id, [host("*.suitetalk.api.netsuite.com")]);
    expect(await seen(id)).toEqual([]);
  });

  it("doesn't ask again after a no, unless something new points to it", async () => {
    const id = await addApp();
    await scan(id, [pack("stripe")]);
    expect((await post(id, "seen-systems/dismiss", { key: "stripe" })).body.seen.systems).toEqual([]);
    await scan(id, [{ ...pack("stripe"), path: "other/package.json" }]);
    expect(await seen(id)).toEqual([]);
    // Gone for one scan, and back.
    await scan(id, []);
    await scan(id, [pack("stripe")]);
    expect(await seen(id)).toEqual([]);
    await scan(id, [pack("stripe"), host("api.stripe.com")]);
    expect(await seen(id)).toEqual(["Stripe"]);
  });

  it("takes removing a system from the app as a no", async () => {
    const id = await addApp();
    await scan(id, [pack("stripe")]);
    await post(id, "seen-systems/add", { key: "stripe", classification: "internal" });
    await admin("PATCH", `/apps/${id}`, { systems: [] });
    await scan(id, [pack("stripe")]);
    expect(await app(id)).toMatchObject({ systems: [], seen: { systems: [] } });
  });

  it("points out a system that's gone from the code, and never removes it", async () => {
    const id = await addApp();
    await scan(id, [pack("stripe")]);
    await post(id, "seen-systems/add", { key: "stripe", classification: "internal" });
    await admin("PATCH", `/apps/${id}`, {
      systems: [
        { name: "Stripe", classification: "internal" },
        { name: "By hand", classification: "public" },
      ],
    });
    // A scan that couldn't read everything can't say that something is gone.
    await scan(id, [], false);
    expect((await app(id)).systems).toMatchObject([
      { name: "By hand", missing: false },
      { name: "Stripe", missing: false },
    ]);
    await scan(id, []);
    expect((await app(id)).systems).toMatchObject([
      { name: "By hand", missing: false },
      { name: "Stripe", missing: true },
    ]);
    await scan(id, [pack("stripe")]);
    expect((await app(id)).systems[1]).toMatchObject({ name: "Stripe", missing: false });
  });

  it("learns an address once, for every app", async () => {
    const [one, two] = [await addApp(), await addApp()];
    await scan(one, [host("erp.corp.net")]);
    await scan(two, [host("erp.corp.net")]);
    expect((await app(one)).seen.hosts).toEqual([{ host: "erp.corp.net", places: ["src/a.ts, line 4"] }]);
    const input = { host: "erp.corp.net", name: "Our ERP", classification: "regulated" };
    expect((await post(one, "hosts", { ...input, host: "never.seen.net" })).status).toBe(409);
    expect((await post(one, "hosts", input)).body).toMatchObject({
      systems: [{ name: "Our ERP", classification: "regulated" }],
      seen: { systems: [], hosts: [] },
    });
    expect((await post(two, "hosts", { ...input, name: "Mine now" })).status).toBe(409);
    await scan(two, [host("erp.corp.net")]);
    expect((await app(two)).seen).toMatchObject({ systems: [{ name: "Our ERP" }], hosts: [] });
  });

  it("goes on recognizing a system after it's renamed or combined", async () => {
    const id = await addApp();
    await scan(id, [pack("@slack/web-api")]);
    const { systems } = (await post(id, "seen-systems/add", { key: "slack", classification: "internal" })).body;
    await admin("PATCH", `/systems/${systems[0].id}`, { name: "Company chat" });
    await scan(id, [pack("@slack/web-api")]);
    expect(await app(id)).toMatchObject({ systems: [{ name: "Company chat", missing: false }], seen: { systems: [] } });

    const next = await addApp();
    await admin("PATCH", `/apps/${next}`, { systems: [{ name: "Chat", classification: "internal" }] });
    expect((await admin("PATCH", `/systems/${systems[0].id}`, { name: "Chat", combine: true })).status).toBe(200);
    await scan(next, [pack("@slack/web-api")]);
    expect(await app(next)).toMatchObject({ systems: [{ name: "Chat", missing: false }], seen: { systems: [] } });
  });

  it("is only for people who can change the app", async () => {
    const id = await addApp(member);
    await scan(id, [pack("stripe")]);
    expect((await app(id, member)).seen.systems).toHaveLength(1);
    expect((await app(id, other)).seen).toBeNull();
    for (const [path, input] of [
      ["seen-systems/add", { key: "stripe", classification: "internal" }],
      ["seen-systems/dismiss", { key: "stripe" }],
      ["hosts", { host: "x.y.net", name: "X", classification: "internal" }],
    ] as const) {
      expect((await post(id, path, input, other)).status).toBe(403);
    }
    expect((await post(id, "seen-systems/dismiss", { key: "stripe" }, member)).status).toBe(200);
  });
});
