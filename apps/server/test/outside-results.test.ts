import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { schema } from "@palouse/db";
import type { Role } from "@palouse/schemas";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Client, join, newOrganization, ownerDb, server } from "./helpers.ts";

type Person = { call: Client; id: string };
let org: string;
let admin: Person;
let reviewer: Person;
let builder: Person;
let id: string;
let token: string;
const add = async (role: Role, name: string): Promise<Person> => {
  const { call, email } = await join(org, role, name);
  await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, email));
  return { call, id: (await call("GET", "/me")).body.user.id };
};
const link = (appId: string, more = {}) =>
  ownerDb.insert(schema.appSource).values({
    ...{ organizationId: org, appId, provider: "github" as const, private: false, readAt: new Date() },
    ...{ repoId: `r-${appId}`, fullName: "acme/app", branch: "main", folder: "", commit: "c0ffee" },
    detected: {
      name: "x",
      description: "",
      builder: { value: "unknown" as const, evidence: [] },
      deployedUrl: null,
      systems: [],
    },
    ...more,
  });
const newApp = async (riskTier = "team") =>
  (await builder.call("POST", "/apps", { name: `App ${randomUUID()}`, riskTier, systems: [] })).body.id as string;
const makeToken = (appId: string | undefined, who = builder, scope = "results:write") =>
  who.call("POST", "/tokens", { name: "CI", scope, ...(appId ? { appId } : {}) });
beforeEach(async () => {
  org = (await newOrganization("Own scanners")).id;
  admin = await add("admin", "Ada");
  reviewer = await add("reviewer", "Rey");
  builder = await add("member", "Bo");
  id = await newApp();
  await link(id);
  const made = await makeToken(id);
  expect(made.status).toBe(201);
  token = made.body.token;
});

const commit = (n: number) => String(n).padStart(40, "0");
/** A file with one problem for each name. */
const sarif = (names: string[], level = "error", run = {}) => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { name: "CodeQL", semanticVersion: "2.27.7", rules: [] } },
      results: names.map((name) => ({
        ruleId: name,
        level,
        message: { text: `About ${name}` },
        locations: [{ physicalLocation: { artifactLocation: { uri: `src/${name}.ts` }, region: { startLine: 4 } } }],
      })),
      ...run,
    },
  ],
});
async function send(
  file: unknown,
  about: Record<string, string> = {},
  { app = id, as = token, body = undefined as BodyInit | undefined } = {},
) {
  const query = new URLSearchParams({ tool: "codeql", commit: commit(1), branch: "refs/heads/main", ...about });
  const res = await server.request(`/api/v1/apps/${app}/results?${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${as}` },
    body: body ?? JSON.stringify(file),
  });
  return { status: res.status, body: await res.json() };
}
const findings = async (state = "open") =>
  (await builder.call("GET", `/findings?appId=${id}&state=${state}`)).body.findings
    .map((f: { title: string }) => f.title)
    .sort();
const app = async (who = builder) => (await who.call("GET", `/apps/${id}`)).body;
const publish = async (check: string) => {
  const { DEFAULT_POLICY_YAML, parsePolicy } = await import("@palouse/policy");
  const yaml = DEFAULT_POLICY_YAML.replace(
    'sensitive-systems]\n    warn: ["severity>=high", standards, missing-owner, late-review]',
    `sensitive-systems, "${check}"]\n    warn: ["severity>=high"]`,
  );
  expect(yaml).toContain(check);
  await ownerDb.insert(schema.policyVersion).values({
    organizationId: org,
    version: 1,
    yaml,
    rules: parsePolicy(yaml),
    publishedBy: admin.id,
    publishedAt: new Date(),
  });
  await ownerDb.insert(schema.policy).values({ organizationId: org, version: 1 });
};
const check = async () =>
  (await app()).release.checks.find((c: { check: string }) => c.check === "scanner:codeql")?.result;

describe("results from a scanner of your own", () => {
  it("become the app's findings, under that tool's name", async () => {
    const sent = await send(sarif(["one", "two"]));
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({
      kind: "outside",
      outside: "codeql",
      status: "done",
      counts: { high: 2, opened: 2 },
    });
    const { body } = await builder.call("GET", `/findings?appId=${id}&state=open`);
    expect(body.findings[0]).toMatchObject({ outside: "codeql", severity: "high" });
    const detail = (await builder.call("GET", `/findings/${body.findings[0].id}`)).body;
    expect(detail).toMatchObject({ tools: ["outside:codeql"], snippet: null });
    expect(detail.sourceUrl).toBe(`https://github.com/acme/app/blob/${commit(1)}/${detail.path}#L4`);
    expect((await app()).outsideScanners).toMatchObject([
      { tool: "codeql", status: "done", commit: commit(1), current: true, findings: 2 },
    ]);
    expect((await builder.call("GET", `/scans/${sent.body.id}`)).body.runs).toMatchObject([
      { tool: "outside:codeql", version: "2.27.7", ok: true },
    ]);
    // It isn't a scan of ours, so the app still counts as not scanned.
    expect((await app()).status).toBe("not_scanned");
    const [entry] = (await admin.call("GET", "/audit")).body;
    expect(entry).toMatchObject({ action: "results.received", after: { tool: "codeql", opened: 2, result: "done" } });
    expect(JSON.stringify(entry)).not.toContain("About one");
  });

  it("change nothing the second time, packed or not", async () => {
    const file = sarif(["one"]);
    const first = await send(file);
    const again = await send(null, {}, { body: gzipSync(JSON.stringify(file)) });
    expect(again).toMatchObject({ status: 200, body: { id: first.body.id } });
    const both = await Promise.all([send(sarif(["two"])), send(sarif(["two"]))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect((await builder.call("GET", `/apps/${id}/scans`)).body).toHaveLength(2);
  });

  it("resolve only with a newer complete result from the same tool", async () => {
    await send(sarif(["one", "two"]));
    await send(sarif(["one"]), { tool: "semgrep" });
    await send(sarif([], "error", { invocations: [{ executionSuccessful: false }] }), { commit: commit(2) });
    expect(await findings()).toEqual(["About one", "About one", "About two"]);
    await send(sarif([]), { tool: "semgrep", commit: commit(2) });
    expect(await findings()).toEqual(["About one", "About two"]);
    const last = await send(sarif(["two"]), { commit: commit(3) });
    expect(last.body.counts).toMatchObject({ opened: 0, resolved: 1 });
    expect(await findings()).toEqual(["About two"]);
    expect(await findings("resolved")).toEqual(["About one", "About one"]);
  });

  it("stay apart for a pull request", async () => {
    await send(sarif(["one"]));
    const pull = await send(sarif(["one", "two"]), { branch: "refs/pull/7/merge", commit: commit(2) });
    expect(pull.body).toMatchObject({ pull: 7, counts: { opened: 1 } });
    expect(await findings()).toEqual(["About one"]);
    expect((await app()).outsideScanners).toMatchObject([{ commit: commit(1) }]);
    expect((await builder.call("GET", `/apps/${id}/scans`)).body).toHaveLength(1);
    const page = (await builder.call("GET", `/scans/${pull.body.id}`)).body;
    expect(page.adds).toMatchObject({ findings: [{ title: "About two" }], release: null, approval: null });
  });

  it("refuse a branch that the app doesn't follow, and other commits", async () => {
    expect((await send(sarif([]), { branch: "feature" })).status).toBe(409);
    const elsewhere = { versionControlProvenance: [{ revisionId: commit(9) }] };
    expect((await send(sarif([], "error", elsewhere))).status).toBe(400);
    expect((await send(sarif([]), { commit: "abc1234" })).status).toBe(400);
    expect((await send(sarif([]), { tool: "Code QL!" })).status).toBe(400);
    expect((await send(null, {}, { body: "not json" })).status).toBe(400);
    expect((await send(null, {}, { body: gzipSync(Buffer.alloc(31 * 1024 * 1024, " ")) })).status).toBe(413);
    expect((await send(null, {}, { body: Buffer.alloc(10 * 1024 * 1024 + 1, " ") })).status).toBe(413);
    expect((await builder.call("GET", `/apps/${id}/scans`)).body).toEqual([]);
  });

  it("have no keys left in them", async () => {
    const key = `ghp_${"a".repeat(36)}`;
    await send(sarif([key]));
    const rows = await ownerDb.select().from(schema.finding).where(eq(schema.finding.organizationId, org));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(key.slice(0, 20));
  });
});

describe("the token", () => {
  it("is for one app and nothing else", async () => {
    expect((await makeToken(undefined)).status).toBe(400);
    expect((await makeToken(id, builder, "read")).status).toBe(400);
    const other = await newApp();
    await link(other);
    expect((await send(sarif([]), {}, { app: other })).status).toBe(404);
    const get = await server.request(`/api/v1/apps/${id}`, { headers: { authorization: `Bearer ${token}` } });
    expect(get.status).toBe(403);
    const mcp = await server.request("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(mcp.status).toBe(403);
    expect((await builder.call("GET", "/tokens")).body[0]).toMatchObject({ scope: "results:write", app: { id } });
  });

  it("is the only way in, and can't be made for someone else's app", async () => {
    const write = (await makeToken(undefined, builder, "write")).body.token;
    expect((await send(sarif([]), {}, { as: write })).status).toBe(403);
    expect(
      (await builder.call("POST", `/apps/${id}/results?tool=codeql&branch=main&commit=${commit(1)}`, {})).status,
    ).toBe(403);
    expect((await makeToken(id, await add("member", "Eve"))).status).toBe(403);
  });

  it("stops working when its person can't scan the app anymore", async () => {
    const theirs = (await makeToken(id, reviewer)).body.token;
    expect((await send(sarif([]), {}, { as: theirs })).status).toBe(201);
    await ownerDb
      .update(schema.member)
      .set({ role: "member" })
      .where(and(eq(schema.member.organizationId, org), eq(schema.member.userId, reviewer.id)));
    expect((await send(sarif(["x"]), {}, { as: theirs })).status).toBe(403);
  });

  it("needs an app that's linked to a repo", async () => {
    const bare = await newApp();
    const made = (await makeToken(bare)).body.token;
    expect((await send(sarif([]), {}, { app: bare, as: made })).status).toBe(409);
  });
});

describe("the release rules", () => {
  it("can ask for a scanner, and only a complete and recent result will do", async () => {
    await publish("scanner:codeql");
    expect(await check()).toBe("block");
    await send(sarif([], "error", { results: null }));
    expect(await check()).toBe("block");
    await send(sarif([]), { tool: "semgrep" });
    expect(await check()).toBe("block");
    await send(sarif([]), { branch: "refs/pull/7/merge" });
    expect(await check()).toBe("block");
    await send(sarif([]));
    expect(await check()).toBe("pass");
    // Sending an old file again doesn't make it new.
    const old = new Date(Date.now() - 31 * 86_400_000);
    await ownerDb.update(schema.scan).set({ createdAt: old, finishedAt: old }).where(eq(schema.scan.appId, id));
    expect((await send(sarif([]))).status).toBe(200);
    expect(await check()).toBe("block");
    await send(sarif([]), { commit: commit(2) });
    expect(await check()).toBe("pass");
    // Results about another branch say nothing about this one.
    await ownerDb.update(schema.appSource).set({ branch: "next" }).where(eq(schema.appSource.appId, id));
    expect(await check()).toBe("block");
    expect((await app()).outsideScanners).toContainEqual(expect.objectContaining({ tool: "codeql", current: false }));
  });

  it("count what it found", async () => {
    await send(sarif(["one"]));
    const high = (await app()).release.checks.find((c: { check: string }) => c.check === "severity>=high");
    expect(high).toMatchObject({ result: "warn", findings: 1 });
  });
});

describe("a scanner that isn't used anymore", () => {
  it("is put away by a reviewer, and then counts as missing", async () => {
    await publish("scanner:codeql");
    const file = sarif(["one"], "note");
    await send(file);
    await send(sarif(["one"], "note"), { tool: "semgrep" });
    const clear = (who: Person) => who.call("POST", `/apps/${id}/results/clear`, { tool: "codeql" });
    expect((await clear(builder)).status).toBe(403);
    expect((await clear(reviewer)).body).toEqual({ cleared: 1 });
    expect((await clear(reviewer)).status).toBe(404);
    expect(await findings()).toEqual(["About one"]);
    expect(await findings("cleared")).toEqual(["About one"]);
    expect(await check()).toBe("block");
    expect((await app()).outsideScanners).toMatchObject([{ tool: "semgrep" }]);
    // It can come back with the same file.
    expect((await send(file)).status).toBe(201);
    expect(await findings()).toEqual(["About one", "About one"]);
  });
});
