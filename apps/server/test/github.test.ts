import { beforeAll, describe, expect, it } from "vitest";
import { openState, sealState } from "../src/github-state.ts";
import { repos } from "./fake-github.ts";
import { type Client, github, githubClient, join, newOrganization } from "./helpers.ts";

let admin: Client;
let reviewer: Client;
let member: Client;
let orgId: string;
beforeAll(async () => {
  orgId = (await newOrganization()).id;
  admin = (await join(orgId, "admin")).call;
  reviewer = (await join(orgId, "reviewer")).call;
  member = (await join(orgId, "member")).call;
});

const start = async (call: Client) => {
  const { url } = (await call("POST", "/connections/github", { installed: false })).body;
  return new URL(url).searchParams.get("state") ?? "";
};
/** Follows GitHub's redirect back, and says how it ended. */
const finish = async (call: Client, query: Record<string, string>) => {
  const res = await call("GET", `/connections/github/callback?${new URLSearchParams(query)}`);
  expect(res.status).toBe(302);
  return res.headers.get("location")?.replace(/^.*\/apps\/new\?github=/, "");
};
const connections = async (call: Client) => (await call("GET", "/connections")).body.connections;
const inspect = (call: Client, repo: string, folder?: string) =>
  call("POST", "/repo-inspections", { repo, ...(folder ? { folder } : {}) });

describe("what protects a repo", () => {
  const ask = async (repoId: string, installation: string | null = null) => {
    const checks = await githubClient.safeguards({ repoId, branch: "main" }, installation);
    return Object.fromEntries(checks.map((c) => [c.name, c.result]));
  };

  it("says what GitHub shows, and that it wasn't checked where GitHub doesn't", async () => {
    const id = repos["ridgeline/invoice-matcher"]?.id;
    const repo = repos["ridgeline/invoice-matcher"] as { rules?: { type: string }[] };
    const rest = { "Secret scanning": "not_checked", "Git history": "not_checked" };
    expect(await ask(String(id), "7001")).toEqual({ "Branch protection": "off", ...rest });
    repo.rules = [{ type: "pull_request" }];
    expect(await ask(String(id), "7001")).toEqual({ "Branch protection": "on", ...rest });
    delete repo.rules;
    // A repo it can't see is no reason for a scan to fail.
    expect(await ask("424242")).toEqual({ "Branch protection": "not_checked", ...rest });
  });
});

describe("connecting GitHub", () => {
  it("is for admins", async () => {
    expect((await reviewer("POST", "/connections/github", { installed: false })).status).toBe(403);
  });

  it("refuses an installation the person doesn't administer, though they can see it", async () => {
    const state = await start(admin);
    expect(await finish(admin, { state, code: "admin-code", installation_id: "7002" })).toBe("not-admin");
    expect(await finish(admin, { state, code: "admin-code", installation_id: "9999" })).toBe("not-admin");
    expect(await finish(admin, { state, code: "member-code", installation_id: "7001" })).toBe("not-admin");
    expect(await finish(admin, { state, code: "made-up", installation_id: "7001" })).toBe("failed");
    expect(await connections(admin)).toEqual([]);
  });

  it("refuses a state that was changed, is old, or belongs to someone else", async () => {
    const good = { code: "admin-code", installation_id: "7001" };
    const other = (await join(orgId, "admin")).call;
    expect(await finish(admin, { ...good, state: await start(other) })).toBe("expired");
    expect(await finish(admin, { ...good, state: `${await start(admin)}x` })).toBe("expired");
    expect(await finish(admin, good)).toBe("expired");
    const state = { organizationId: "o", userId: "u" };
    expect(openState(sealState(state, "s"), "s")).toEqual(state);
    expect(openState(sealState(state, "s"), "other")).toBeNull();
    expect(openState(sealState(state, "s", Date.now() - 31 * 60_000), "s")).toBeNull();
    expect(await connections(admin)).toEqual([]);
  });

  it("connects once, records it, and lists the repositories", async () => {
    const query = { code: "admin-code", installation_id: "7001" };
    expect(await finish(admin, { ...query, state: await start(admin) })).toBe("connected");
    expect(await finish(admin, { code: "admin-code", state: await start(admin) })).toBe("connected");
    const list = await connections(admin);
    expect(list).toMatchObject([{ account: "ridgeline" }]);
    const { body } = await reviewer("GET", `/connections/${list[0].id}/repositories`);
    expect(body).toMatchObject({ more: false, repositories: [{ fullName: "ridgeline/invoice-matcher" }, {}] });
    expect((await member("GET", `/connections/${list[0].id}/repositories`)).status).toBe(403);
    const events = (await admin("GET", "/audit")).body.filter(
      (e: { action: string }) => e.action === "connection.added",
    );
    expect(events).toHaveLength(1);
  });
});

describe("adding an app from its repository", () => {
  it("fills in what the code shows, and never the values of settings", async () => {
    const person = (await admin("POST", "/people", { name: "Tomas R", email: "tomas@ridgeline.example" })).body;
    const { status, body } = await inspect(admin, "https://github.com/ridgeline/invoice-matcher");
    expect(status).toBe(201);
    expect(body).toMatchObject({
      repo: { fullName: "ridgeline/invoice-matcher", private: true, branch: "main", commit: "c0ffee", folder: "" },
      detected: {
        name: "Invoice matcher",
        description: "Matches carrier invoices to loads",
        builder: { value: "lovable" },
        deployedUrl: { value: "https://invoices.ridgeline.example" },
      },
      suggestedOwner: { id: person.id, name: "Tomas R", commits: 2, of: 4 },
      existing: null,
    });
    expect(body.detected.systems.map((s: { name: string }) => s.name)).toEqual(["NetSuite", "Stripe", "Supabase"]);
    expect(JSON.stringify(body)).not.toMatch(/paste-secret|do-not-read|ridgeline.example"?,"commits/);
    expect(github.requests.some((r) => /contents\/(\.env$|\.env\?|CNAME)/.test(r.url))).toBe(false);
  });

  it("links the app to its repository, with evidence for what was found and not for what was typed", async () => {
    const { body: found } = await inspect(reviewer, "ridgeline/invoice-matcher");
    const { status, body: app } = await reviewer("POST", "/apps", {
      name: "Invoice matcher",
      riskTier: "team",
      builderTool: "lovable",
      inspectionId: found.id,
      systems: [
        { name: "Stripe", classification: "regulated" },
        { name: "Workday", classification: "internal" },
      ],
    });
    expect(status).toBe(201);
    expect(app).toMatchObject({
      sourceKind: "github",
      status: "not_scanned",
      source: {
        url: "https://github.com/ridgeline/invoice-matcher",
        builderEvidence: expect.arrayContaining(["lovable-tagger in package.json"]),
      },
      systems: [
        { name: "Stripe", evidence: ["stripe in package.json"] },
        { name: "Workday", evidence: [] },
      ],
    });
    // Editing keeps the evidence, and the same repository can't be added twice.
    const edited = await reviewer("PATCH", `/apps/${app.id}`, {
      systems: [{ name: "stripe", classification: "internal" }],
      builderTool: "bolt",
    });
    expect(edited.body).toMatchObject({
      systems: [{ evidence: ["stripe in package.json"] }],
      source: { builderEvidence: [] },
    });
    const again = (await inspect(admin, "ridgeline/invoice-matcher")).body;
    expect(again.existing).toEqual({ id: app.id, name: "Invoice matcher" });
    const twice = await admin("POST", "/apps", { name: "Copy", riskTier: "team", inspectionId: again.id });
    expect(twice.status).toBe(409);
  });

  it("handles several apps in one repository", async () => {
    const link = "https://github.com/ridgeline/tools/tree/main/apps/rate-lookup";
    const { body } = await inspect(admin, link);
    expect(body).toMatchObject({
      repo: { folder: "apps/rate-lookup" },
      detected: {
        name: "Rate lookup",
        description: "Looks up contract rates for a lane before dispatch books a carrier.",
        builder: { value: "claude-code" },
        systems: [{ name: "Snowflake" }],
      },
    });
    expect((await inspect(admin, "ridgeline/tools", "/apps/other/")).body.detected.systems).toMatchObject([
      { name: "Twilio" },
    ]);
    expect((await inspect(admin, "ridgeline/tools", "nope")).body.error).toMatch(/no folder called "nope"/);
  });

  it("can link an app that was added by hand", async () => {
    const app = (await admin("POST", "/apps", { name: "By hand", riskTier: "team" })).body;
    const { id } = (await inspect(admin, "ridgeline/tools", "apps/other")).body;
    const linked = await admin("PATCH", `/apps/${app.id}`, { inspectionId: id });
    expect(linked.body).toMatchObject({ sourceKind: "github", source: { folder: "apps/other" } });
  });

  it("reads public repositories without a token, for anyone", async () => {
    const { body } = await inspect(member, "https://github.com/acme/public-app");
    expect(body.detected.systems).toMatchObject([{ name: "OpenAI" }]);
    expect(github.requests.filter((r) => r.url.includes("public-app")).every((r) => !r.authorization)).toBe(true);
  });

  it("keeps private repositories from members, and one person's reading from another", async () => {
    expect((await inspect(member, "ridgeline/invoice-matcher")).body).toMatchObject({ field: "repo" });
    const { id } = (await inspect(admin, "ridgeline/tools")).body;
    expect((await member("POST", "/apps", { name: "X", riskTier: "team", inspectionId: id })).status).toBe(400);
  });

  it("explains links it can't follow", async () => {
    expect((await inspect(admin, "https://gitlab.com/a/b")).body.error).toMatch(/GitHub link/);
    expect((await inspect(admin, "acme/secret-app")).body.error).toMatch(/public repo/);
    expect((await inspect(admin, "ridgeline/nope")).body.error).toMatch(/can't see that repo/);
    expect((await inspect(admin, "https://github.com/acme/public-app/tree/nope")).body.error).toMatch(/no branch/);
    github.limit(true);
    const limited = await inspect(admin, "acme/public-app");
    github.limit(false);
    expect([limited.status, limited.body.error]).toEqual([503, expect.stringMatching(/limits/)]);
  });
});

it("says so when Palouse was uninstalled on GitHub, and can disconnect", async () => {
  github.uninstall("7001");
  const [connection] = await connections(admin);
  const gone = await admin("GET", `/connections/${connection.id}/repositories`);
  expect([gone.status, gone.body.error]).toEqual([409, expect.stringMatching(/no longer has access/)]);
  expect((await reviewer("DELETE", `/connections/${connection.id}`)).status).toBe(403);
  expect((await admin("DELETE", `/connections/${connection.id}`)).status).toBe(204);
  expect(await connections(admin)).toEqual([]);
});
