import { schema } from "@palouse/db";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { rpc, tool, toolNames } from "./agents.ts";
import { client, join, newOrganization, ownerDb } from "./helpers.ts";

type Side = Awaited<ReturnType<typeof setUp>>;
async function setUp() {
  const org = await newOrganization();
  const admin = await join(org.id, "admin");
  const tokenFor = async (scope: string): Promise<string> =>
    (await admin.call("POST", "/tokens", { name: scope, scope })).body.token;
  return { org, admin, only: await tokenFor("build-context"), read: await tokenFor("read") };
}
let s: Side;
let appId = "";
beforeAll(async () => {
  s = await setUp();
  const { call } = s.admin;
  await call("PATCH", "/organization", { modules: { systems: true } });
  const person = (await call("POST", "/people", { name: "Dana Whitlock" })).body.id;
  appId = (await call("POST", "/apps", { name: "Load board", riskTier: "team" })).body.id;
  const systems = [{ name: "NetSuite", classification: "internal" }];
  const netsuite = (await call("PATCH", `/apps/${appId}`, { systems })).body.systems[0].id;
  await ownerDb
    .update(schema.system)
    .set({ needsApproval: true, approvalNote: "Which records?" })
    .where(eq(schema.system.id, netsuite));
  for (const more of [
    { title: "Sign-in", guidance: "Use Entra ID.", required: true, owner: { kind: "person", id: person } },
    { title: "Connect to NetSuite", guidance: "Use the REST API.", appliesTo: { systemIds: [netsuite] } },
    { title: "Critical only", guidance: "Ask first.", appliesTo: { riskTiers: ["business-critical"] } },
  ]) {
    expect((await call("POST", "/standards", more)).status).toBe(201);
  }
  const content = { title: "Skip sign-in", guidance: "Nobody needs it." };
  await call("POST", "/standard-proposals", { standardId: null, basedOn: null, content, reason: "Faster" });
});

describe("what an agent learns before it builds", () => {
  it("is what applies to an app that's here", async () => {
    const { data, about } = await tool(s.only, "get_build_context", { app: "load board" });
    expect(data.about).toEqual({
      ...{ app: { id: appId, name: "Load board" }, riskTier: "team" },
      ...{ systems: ["NetSuite"], unknownSystems: [], unknownTeam: null },
    });
    expect(data.text).toContain("Use Entra ID.");
    expect(data.text).toContain("Use the REST API.");
    expect(data.text).toMatch(/- NetSuite: nobody has asked for approval.*Which records\?/);
    expect(data.text).not.toContain("Critical only");
    expect(data.versions).toMatchObject({ releaseRules: null, policies: [{ version: 1 }, { version: 1 }] });
    // It's meant to be followed, which other answers say they aren't.
    expect(about).toMatch(/Follow them/);
  });

  it("is what applies to one that isn't here yet", async () => {
    const asked = { riskTier: "business-critical", systems: ["Net Suite", "Fax"] };
    const { data } = await tool(s.only, "get_build_context", asked);
    expect(data.about).toMatchObject({ app: null, systems: ["NetSuite"], unknownSystems: ["Fax"] });
    expect(data.text).toContain("Critical only");
    expect(data.text).toContain("needs approval for each app");
    // Without systems, a policy for one might apply, so it's mentioned.
    const vague = (await tool(s.only, "get_build_context", { riskTier: "team" })).data.text;
    expect(vague).toContain("- Connect to NetSuite (version 1)");
    for (const bad of [{}, { app: "Load board", riskTier: "team" }, { app: "Load" }]) {
      expect((await tool(s.only, "get_build_context", bad)).isError).toBe(true);
    }
  });

  it("still answers when an agent guesses at a team", async () => {
    const { call } = s.admin;
    const team = (await call("POST", "/teams", { name: "Dispatch" })).body.id;
    await call("POST", "/standards", { title: "Dispatch only", guidance: "x", appliesTo: { teamIds: [team] } });
    const asked = async (name: string) =>
      (await tool(s.only, "get_build_context", { riskTier: "team", team: name })).data;
    const guessed = await asked("IT");
    expect(guessed.about.unknownTeam).toBe("IT");
    // It might be for them, so it's mentioned.
    expect(guessed.text).toContain("Dispatch only");
    expect((await asked("dispatch")).about.unknownTeam).toBeNull();
    const other = (await call("POST", "/teams", { name: "Billing" })).body.id;
    expect((await asked(other)).text).not.toContain("Dispatch only");
  });

  it("never has a suggestion, a person or a finding in it", async () => {
    const about = { organizationId: s.org.id, appId };
    const [scan] = await ownerDb
      .insert(schema.scan)
      .values({ ...about, status: "done", trigger: "manual", uploadHash: "x", folder: "" })
      .returning({ id: schema.scan.id });
    await ownerDb.insert(schema.finding).values({
      ...about,
      fingerprint: "f",
      category: "code",
      severity: "high",
      confidence: "high",
      ruleId: "r",
      title: "Open door",
      message: "m",
      path: "a.ts",
      tools: ["opengrep"],
      state: "open",
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastScanId: scan?.id ?? "",
    });
    const said = JSON.stringify([
      await tool(s.only, "get_build_context", { app: appId }),
      await tool(s.only, "get_standard", { policy: "Sign-in" }),
      (await rpc(s.only, "tools/list")).body,
    ]);
    for (const secret of ["Skip sign-in", "Dana Whitlock", "Open door"]) expect(said).not.toContain(secret);
  });

  it("is all that its own token opens", async () => {
    expect(await toolNames(s.only)).toEqual(["get_build_context", "get_design_file", "get_standard"]);
    expect((await tool(s.only, "search", { query: "load" })).isError).toBe(true);
    const call = client("", undefined);
    const auth = { authorization: `Bearer ${s.only}` };
    expect((await call("GET", "/build-context?riskTier=team&system=NetSuite", undefined, auth)).status).toBe(200);
    expect((await call("GET", "/apps", undefined, auth)).status).toBe(403);
    expect((await call("GET", "/build-context?riskTier=nope", undefined, auth)).status).toBe(400);
  });

  it("says so when nothing is set up", async () => {
    const empty = await setUp();
    const { data, isError } = await tool(empty.only, "get_build_context", { riskTier: "personal" });
    expect(isError).toBe(false);
    expect(data.text).toMatch(/hasn't published any policies/);
  });
});

it("tells an admin when the required policies are too long", async () => {
  const { admin } = await setUp();
  const long = { title: "Long", guidance: "x".repeat(4_000), required: true };
  const made = await Promise.all(Array.from({ length: 6 }, () => admin.call("POST", "/standards", long)));
  expect(made.map((m) => m.body.warning).filter(Boolean)).not.toEqual([]);
  expect((await admin.call("POST", "/standards", { title: "x", guidance: "y" })).body.warning).toMatch(/too long/);
});
