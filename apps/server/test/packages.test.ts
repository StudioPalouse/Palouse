import { type claimScan, finishScan } from "@palouse/core";
import { schema } from "@palouse/db";
import type { Packages } from "@palouse/sarif";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, db, join, newOrganization, ownerDb } from "./helpers.ts";

type Listed = Packages["list"][number];
const pack = (name: string, version: string, more: Partial<Listed> = {}): Listed => ({
  ecosystem: "npm",
  name,
  version,
  path: "package-lock.json",
  direct: true,
  dev: false,
  ...more,
});
const of = (list: Listed[], missing: Packages["missing"] = []): Packages => ({ list, missing, cut: false });

let orgId: string;
let admin: Client;
let member: Client;
beforeAll(async () => {
  orgId = (await newOrganization("Packages")).id;
  admin = (await join(orgId, "admin")).call;
  member = (await join(orgId, "member")).call;
});

/** A finished scan of an uploaded app with these packages, without a scanner. Null when they couldn't be listed. */
const scan = async (appId: string, packages: Packages | null, { files = 1, error = null as string | null } = {}) => {
  const [row] = await ownerDb
    .insert(schema.scan)
    .values({
      organizationId: orgId,
      appId,
      status: "running",
      trigger: "manual",
      attempts: 1,
      leaseUntil: new Date(Date.now() + 600_000),
      folder: "",
      uploadHash: "a".repeat(64),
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
    { commit: null, files },
    {
      error,
      runs: [{ tool: "palouse", version: "1", ok: true, ms: 1, error: null, complete: true }],
      findings: [],
      notes: [],
      files: 1,
      seen: 1,
      skipped: [],
      vulnerabilityDataAt: null,
      signs: null,
      packages,
      source: null,
      review: null,
      standards: null,
      agentFiles: null,
    },
  );
};
let made = 0;
const addApp = async (call = admin): Promise<string> =>
  (await call("POST", "/apps", { name: `Packed ${++made}`, riskTier: "team" })).body.id;
const search = async (query: string, call = admin) => (await call("GET", `/packages?${query}`)).body;
const found = async (query: string, call = admin) =>
  (await search(query, call)).results.map((r: Listed) => `${r.name} ${r.version}`);

describe("an app's packages", () => {
  it("shows the latest list, and what isn't in it", async () => {
    const id = await addApp();
    expect((await admin("GET", `/apps/${id}/packages`)).body).toBeNull();
    expect((await admin("GET", `/apps/${id}/packages/download`)).status).toBe(409);
    const missing = [{ path: "old/bun.lockb", why: "unread" as const }];
    await scan(id, of([pack("a-one", "1.0.0"), pack("a-two", "1.0.0", { dev: true })], missing));
    expect((await admin("GET", `/apps/${id}/packages`)).body).toMatchObject({
      total: 2,
      dev: 1,
      missing,
      isLatest: true,
    });
    await scan(id, of([pack("a-one", "2.0.0")]));
    expect((await admin("GET", `/apps/${id}/packages`)).body).toMatchObject({ total: 1, dev: 0, missing: [] });
    // Only the latest list is kept.
    expect(await ownerDb.select().from(schema.appPackage).where(eq(schema.appPackage.appId, id))).toHaveLength(1);
  });

  it("keeps the last good list when a scan can't make one, and says so", async () => {
    const id = await addApp();
    await scan(id, of([pack("kept-one", "1.0.0")]));
    const before = (await admin("GET", `/apps/${id}/packages`)).body;
    const failures = [
      () => scan(id, null),
      () => scan(id, null, { error: "It broke" }),
      // Files that the repo kept out of the download could be lockfiles.
      () => scan(id, of([]), { files: 9 }),
    ];
    for (const fail of failures) {
      await fail();
      expect((await admin("GET", `/apps/${id}/packages`)).body).toEqual({ ...before, isLatest: false });
    }
    const { results, unchecked } = await search("name=kept-one");
    expect(results).toHaveLength(1);
    expect(unchecked).toContainEqual(expect.objectContaining({ id, why: "old", listedAt: before.listedAt }));
  });

  it("downloads as CycloneDX", async () => {
    const id = (await admin("POST", "/apps", { name: 'Größe "X" /..', riskTier: "team" })).body.id;
    await scan(id, of([pack("@acme/kit", "1.0.0")]));
    const { status, body, headers } = await admin("GET", `/apps/${id}/packages/download`);
    expect(status).toBe(200);
    expect(headers.get("content-disposition")).toMatch(
      /^attachment; filename="palouse-[a-z0-9-]+-packages-[\d-]+\.cdx\.json"$/,
    );
    const bom = typeof body === "string" ? JSON.parse(body) : body;
    expect(bom.components).toMatchObject([{ group: "@acme", name: "kit", purl: "pkg:npm/%40acme/kit@1.0.0" }]);
  });
});

describe("searching packages", () => {
  it("finds every app that uses one, the exact name first", async () => {
    const [one, two] = [await addApp(), await addApp()];
    await scan(one, of([pack("find-me-too", "9.0.0"), pack("find-me", "1.2.5")]));
    await scan(two, of([pack("Find-Me", "1.10.0", { path: "web/yarn.lock", dev: true })]));
    expect(await found("name=find-ME")).toEqual(["find-me 1.2.5", "Find-Me 1.10.0", "find-me-too 9.0.0"]);
    expect((await search("name=find-me")).results[1]).toMatchObject({
      app: { id: two },
      path: "web/yarn.lock",
      dev: true,
    });
    expect(await found("name=find%25me")).toEqual([]);
    expect(await found("name=find_me")).toEqual([]);
  });

  it("compares versions as numbers", async () => {
    const id = await addApp();
    await scan(id, of(["1.2.5", "1.10.0", "2.0.0-beta.1", "2.0.0"].map((v) => pack("ranged", v))));
    const at = (version: string) => found(`name=ranged&version=${encodeURIComponent(version)}`);
    expect(await at("<1.10")).toEqual(["ranged 1.2.5"]);
    expect(await at(">=1.2.6, <2.0.0")).toEqual(["ranged 1.10.0", "ranged 2.0.0-beta.1"]);
    expect(await at("1.x")).toEqual(["ranged 1.10.0", "ranged 1.2.5"]);
    expect(await at("5")).toEqual([]);
    expect((await admin("GET", "/packages?name=ranged&version=newest")).status).toBe(400);
    expect((await admin("GET", "/packages?name=r")).status).toBe(400);
  });

  it("shows a version it can't compare, instead of leaving it out", async () => {
    await scan(await addApp(), of([pack("odd-one", "git+https://example.com/x.git")]));
    expect((await search("name=odd-one&version=%3C2")).results).toMatchObject([{ unsure: true }]);
  });

  it("finds a Python package by any of its spellings", async () => {
    await scan(await addApp(), of([pack("Zope.Interface", "6.0", { ecosystem: "pypi", path: "requirements.txt" })]));
    for (const name of ["zope-interface", "zope_interface", "Zope.Interface"]) {
      expect(await found(`name=${name}`)).toEqual(["Zope.Interface 6.0"]);
    }
  });

  it("names the apps it can't answer for", async () => {
    const [none, partial] = [await addApp(), await addApp()];
    await scan(partial, of([], [{ path: "package.json", why: "no_lockfile" }]));
    const { results, unchecked } = await search("name=nobody-has-this");
    expect(results).toEqual([]);
    expect(unchecked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: none, why: "none", listedAt: null }),
        expect.objectContaining({ id: partial, why: "partial" }),
      ]),
    );
  });

  it("shows members only the apps whose findings they see, and nobody the retired ones", async () => {
    const [theirs, ours] = [await addApp(member), await addApp()];
    await scan(theirs, of([pack("secretly", "1.0.0")]));
    await scan(ours, of([pack("secretly", "2.0.0")]));
    expect(await found("name=secretly", member)).toEqual(["secretly 1.0.0"]);
    expect((await search("name=secretly", member)).unchecked.map((a: { id: string }) => a.id)).not.toContain(ours);
    expect((await member("GET", `/apps/${ours}/packages`)).status).toBe(404);
    expect((await member("GET", `/apps/${ours}/packages/download`)).status).toBe(404);
    expect(await found("name=secretly")).toHaveLength(2);
    expect((await admin("PATCH", `/apps/${ours}`, { retired: true })).status).toBe(200);
    expect(await found("name=secretly")).toEqual(["secretly 1.0.0"]);
  });
});
