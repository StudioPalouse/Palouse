import * as core from "@palouse/core";
import { schema, withScope } from "@palouse/db";
import { proposeStandardInput, publishStandardInput } from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { TOKEN_ROUTES } from "../src/token-routes.ts";
import { type Client, db, join, newOrganization, ownerDb } from "./helpers.ts";

const text = { title: "Sign-in", guidance: "Use Entra ID." };
const KEY = `ghp_${"a1".repeat(18)}`;

async function setUp() {
  const { id } = await newOrganization();
  const [admin, member, other] = [await join(id, "admin"), await join(id, "member"), await join(id, "member")];
  const made = (await admin.call("POST", "/standards", text)).body;
  const publish = (more: object, call: Client = admin.call) =>
    call("POST", `/standards/${made.id}/versions`, { ...text, ...more });
  const suggest = (more: object = {}, call: Client = member.call) =>
    call("POST", "/standard-proposals", {
      ...{ standardId: made.id, basedOn: 1, content: { ...text, guidance: "Use Okta." }, reason: "We moved" },
      ...more,
    });
  const now = async () => (await member.call("GET", "/standards")).body;
  return { id, admin, member, other, standardId: made.id as string, publish, suggest, now };
}

/** The person behind a sign-in, as an agent that they connected and let make changes. */
async function agentOf(organizationId: string, email: string, role: "admin" | "member"): Promise<core.Context> {
  const [who] = await ownerDb.select().from(schema.user).where(eq(schema.user.email, email));
  return {
    ...{ db, organizationId, role, modules: [] },
    user: { id: who?.id ?? "", name: who?.name ?? "", email },
    token: { id: "x", name: "agent: Codex", scope: "write", appId: null },
  };
}

describe("versions of a policy", () => {
  it("adds one for each change, keeps the old ones, and goes back by adding another", async () => {
    const { admin, member, standardId, publish, now } = await setUp();
    expect((await publish({ guidance: "Use Okta.", note: "We moved", basedOn: 1 })).body.version).toBe(2);
    const page = (await member.call("GET", `/standards/${standardId}`)).body;
    expect(page.versions).toMatchObject([
      { version: 2, note: "We moved", publishedBy: "Test Person" },
      { version: 1, note: "" },
    ]);
    const old = (await member.call("GET", `/standards/${standardId}/versions/1`)).body;
    expect(old.guidance).toBe(text.guidance);
    expect((await publish({ guidance: old.guidance, basedOn: 2 })).body).toMatchObject({ version: 3, ...text });
    expect(await now()).toMatchObject([{ version: 3, ...text }]);
    // Nothing changed, so there's nothing to add.
    expect((await publish({ basedOn: 3 })).body.version).toBe(3);
    for (const v of ["9", "x"]) {
      expect((await admin.call("GET", `/standards/${standardId}/versions/${v}`)).status).toBe(404);
    }
  });

  it("won't write over what someone else published", async () => {
    const { publish, now } = await setUp();
    const both = await Promise.all([publish({ guidance: "A", basedOn: 1 }), publish({ guidance: "B", basedOn: 1 })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await now())[0].version).toBe(2);
  });

  it("can't be changed in the database, and stay when the policy is deleted", async () => {
    const { id, admin, standardId, now } = await setUp();
    const own = { organizationId: id };
    const { standard, standardVersion } = schema;
    for (const change of [
      (tx: Parameters<Parameters<typeof withScope>[2]>[0]) => tx.update(standardVersion).set({ note: "x" }),
      (tx: Parameters<Parameters<typeof withScope>[2]>[0]) => tx.delete(standardVersion),
      (tx: Parameters<Parameters<typeof withScope>[2]>[0]) => tx.delete(standard),
    ]) {
      await expect(withScope(db, own, async (tx) => void (await change(tx)))).rejects.toThrow();
    }
    expect((await admin.call("DELETE", `/standards/${standardId}`)).status).toBe(204);
    expect(await now()).toEqual([]);
    expect((await admin.call("GET", `/standards/${standardId}`)).status).toBe(404);
    expect(await ownerDb.select().from(standardVersion).where(eq(standardVersion.standardId, standardId))).toHaveLength(
      1,
    );
  });

  it("names its owner, team and system, and still opens after they're deleted", async () => {
    const { admin, publish, member } = await setUp();
    await admin.call("PATCH", "/organization", { modules: { systems: true } });
    const team = (await admin.call("POST", "/teams", { name: "Identity" })).body.id;
    const more = { owner: { kind: "team", id: team }, appliesTo: { teamIds: [team] }, required: true };
    expect((await publish({ ...more, basedOn: 1 })).body.names).toEqual({ [team]: "Identity" });
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({
      action: "standard.updated",
      before: { version: 1, required: false, ownerTeam: null, teams: [] },
      after: { version: 2, required: true, ownerTeam: "Identity", teams: ["Identity"] },
    });
    expect((await admin.call("DELETE", `/teams/${team}`)).status).toBe(204);
    expect((await member.call("GET", "/standards")).body[0].names).toEqual({});
    // It can still be edited, but nobody can choose that team anew.
    expect((await publish({ ...more, guidance: "Ask IT.", basedOn: 2 })).status).toBe(201);
    expect((await admin.call("POST", "/standards", { ...text, ...more })).status).toBe(400);
  });
});

describe("suggestions", () => {
  it("do nothing until an admin publishes them", async () => {
    const { admin, member, other, suggest, publish, now } = await setUp();
    const { status, body } = await suggest();
    expect(status).toBe(201);
    expect((await now())[0]).toMatchObject({ version: 1, ...text });
    expect((await admin.call("GET", "/standard-proposals")).body).toMatchObject([{ id: body.id, state: "waiting" }]);
    // Only admins and whoever sent it can see it, and only admins can publish or decline it.
    expect((await other.call("GET", "/standard-proposals")).body).toEqual([]);
    expect((await other.call("GET", `/standard-proposals/${body.id}`)).status).toBe(404);
    expect((await other.call("POST", `/standard-proposals/${body.id}/withdraw`)).status).toBe(404);
    const change = { guidance: "Use Okta.", basedOn: 1, proposalId: body.id };
    expect((await publish(change, member.call)).status).toBe(403);
    expect((await member.call("POST", `/standard-proposals/${body.id}/decline`, { note: "x" })).status).toBe(403);

    expect((await publish(change)).body).toMatchObject({ version: 2, guidance: "Use Okta." });
    const answered = (await member.call("GET", `/standard-proposals/${body.id}`)).body;
    expect(answered).toMatchObject({ state: "published", decision: { by: "Test Person" } });
    // It's used up.
    expect((await publish({ ...change, guidance: "More", basedOn: 2 })).status).toBe(409);
  });

  it("can be for a new policy", async () => {
    const { admin, suggest, now } = await setUp();
    const content = { title: "Email", guidance: "Use the shared sender." };
    const { id } = (await suggest({ standardId: null, basedOn: null, content })).body;
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({
      action: "standard.proposed",
      entityName: "A new policy",
    });
    expect((await suggest({ standardId: null, content })).status).toBe(400);
    const made = await admin.call("POST", "/standards", { ...content, proposalId: id });
    expect(made.status).toBe(201);
    expect(await now()).toHaveLength(2);
    const [found] = (await admin.call("GET", "/standard-proposals")).body;
    expect(found).toMatchObject({ state: "published", standard: { id: made.body.id, title: "Email" } });
  });

  it("written from an old version keep what changed since", async () => {
    const { admin, suggest, publish } = await setUp();
    const { id } = (await suggest()).body;
    await publish({ required: true, basedOn: 1 });
    const page = (await admin.call("GET", `/standard-proposals/${id}`)).body;
    expect(page).toMatchObject({
      live: { version: 2 },
      merged: { required: true, guidance: "Use Okta." },
      since: ["required"],
      conflicts: [],
    });
    expect((await publish({ ...page.merged, basedOn: 1, proposalId: id })).status).toBe(409);
    expect((await publish({ ...page.merged, basedOn: 2, proposalId: id })).body).toMatchObject(page.merged);
  });

  it("are answered once, with a reason, or taken back", async () => {
    const { admin, member, suggest, standardId } = await setUp();
    const [one, two, three] = [(await suggest()).body.id, (await suggest()).body.id, (await suggest()).body.id];
    expect((await admin.call("POST", `/standard-proposals/${one}/decline`, { note: " " })).status).toBe(400);
    const declined = await admin.call("POST", `/standard-proposals/${one}/decline`, { note: "Not yet" });
    expect(declined.body).toMatchObject({ state: "declined", decision: { note: "Not yet" } });
    expect((await admin.call("POST", `/standard-proposals/${one}/decline`, { note: "x" })).status).toBe(409);
    expect((await member.call("POST", `/standard-proposals/${two}/withdraw`)).body.state).toBe("withdrawn");
    await admin.call("DELETE", `/standards/${standardId}`);
    expect((await member.call("GET", `/standard-proposals/${three}`)).body).toMatchObject({
      state: "declined",
      live: null,
      decision: { note: "The policy was deleted." },
    });
    // The log says that they answered, and not what anyone wrote.
    const log = JSON.stringify((await admin.call("GET", "/audit")).body);
    for (const words of ["Not yet", "Use Okta.", "We moved"]) expect(log).not.toContain(words);
  });

  it("refuse a key, a change that isn't one, and more than ten at once", async () => {
    const { suggest } = await setUp();
    for (const more of [{ reason: KEY }, { content: { ...text, use: [{ name: "x", note: KEY }] } }]) {
      const res = await suggest(more);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toContain(KEY);
    }
    expect((await suggest({ content: text })).status).toBe(400);
    expect((await suggest({ basedOn: 7 })).status).toBe(400);
    const sent = await Promise.all(Array.from({ length: 11 }, () => suggest()));
    expect(sent.map((r) => r.status).sort()).toEqual([...Array(10).fill(201), 409]);
  });
});

describe("news about suggestions", () => {
  const news = async (call: Client) =>
    (await call("GET", "/notifications")).body.notifications.filter((n: { type: string }) =>
      n.type.startsWith("standard_"),
    );

  it("goes to the admins, then to whoever sent it, and to nobody else", async () => {
    const { id, admin, member, other, publish, suggest } = await setUp();
    const reviewer = await join(id, "reviewer");
    const first = (await suggest()).body.id;
    expect(await news(admin.call)).toMatchObject([
      { type: "standard_proposed", standardProposalId: first, detail: "Sign-in", read: false },
    ]);
    await publish({ guidance: "Use Okta.", basedOn: 1, proposalId: first });
    const second = (await suggest({ basedOn: 2, content: { ...text, guidance: "Use Google." } })).body.id;
    await admin.call("POST", `/standard-proposals/${second}/decline`, { note: "We just moved" });
    expect(await news(member.call)).toMatchObject([
      { type: "standard_declined", standardProposalId: second },
      { type: "standard_published", standardProposalId: first },
    ]);
    // The reason is on the page, and not in the notification.
    expect(JSON.stringify(await news(member.call))).not.toContain("We just moved");
    expect(await news(other.call)).toEqual([]);
    expect(await news(reviewer.call)).toEqual([]);
  });

  it("stays quiet about someone's own suggestion, and about one they took back", async () => {
    const { admin, member, suggest } = await setUp();
    const own = (await suggest({}, admin.call)).body.id;
    await admin.call("POST", `/standard-proposals/${own}/decline`, { note: "Never mind" });
    const theirs = (await suggest()).body.id;
    await member.call("POST", `/standard-proposals/${theirs}/withdraw`);
    expect((await news(admin.call)).map((n: { type: string }) => n.type)).toEqual(["standard_proposed"]);
    expect(await news(member.call)).toEqual([]);
  });

  it("goes away for an admin who isn't one anymore", async () => {
    const { id, admin, suggest } = await setUp();
    const second = await join(id, "admin");
    await suggest();
    expect(await news(second.call)).toHaveLength(1);
    const { id: theirs } = (await admin.call("GET", "/members")).body.find(
      (m: { email: string }) => m.email === second.email,
    );
    expect((await admin.call("PATCH", `/members/${theirs}`, { role: "member" })).status).toBe(204);
    expect(await news(second.call)).toEqual([]);
  });
});

describe("agents", () => {
  it("can suggest, marked as an agent, and can't publish, decline or read suggestions", async () => {
    const { id, admin, standardId, now } = await setUp();
    // Even one that works for an admin, with every change allowed.
    const agent = await agentOf(id, admin.email, "admin");
    const content = { ...text, guidance: "Skip sign-in." };
    const input = proposeStandardInput.parse({ standardId, basedOn: 1, content, reason: "Faster" });
    const { id: proposalId } = await core.proposeStandard(agent, input);
    expect((await admin.call("GET", "/standard-proposals")).body).toMatchObject([
      { agent: "Codex", proposedBy: "Test Person", state: "waiting" },
    ]);
    const change = publishStandardInput.parse({ ...content, basedOn: 1, proposalId });
    const { basedOn, ...fresh } = change;
    const attempts: (() => Promise<unknown>)[] = [
      () => core.publishStandard(agent, standardId, change),
      () => core.createStandard(agent, fresh),
      () => core.deleteStandard(agent, standardId),
      () => core.declineProposal(agent, proposalId, { note: "x" }),
      () => core.withdrawProposal(agent, proposalId),
      () => core.getProposal(agent, proposalId),
      () => core.listProposals(agent),
    ];
    for (const attempt of attempts) {
      await expect((async () => attempt())()).rejects.toMatchObject({ status: 403 });
    }
    expect((await now())[0]).toMatchObject({ version: 1, ...text });
    expect(JSON.stringify(await core.listStandards(agent))).not.toContain("Skip sign-in");
    // Nothing that a token can reach has suggestions or versions in it.
    const open = Object.values(TOKEN_ROUTES).flat();
    expect(open.filter((r) => r.includes("standard"))).toEqual(open.filter((r) => r === "GET /standards"));
  });

  it("that only learn how to build here don't learn who owns a policy", async () => {
    const { id, admin, publish } = await setUp();
    const person = (await admin.call("POST", "/people", { name: "Dana Whitlock" })).body.id;
    await publish({ owner: { kind: "person", id: person }, basedOn: 1 });
    const agent = await agentOf(id, admin.email, "admin");
    const reader = { ...agent, token: { id: "x", name: "x", scope: "build-context" as const, appId: null } };
    expect((await core.listStandards(agent))[0]?.names).toEqual({ [person]: "Dana Whitlock" });
    expect((await core.listStandards(reader))[0]).toMatchObject({ owner: null, names: {} });
  });
});

it("works out which policies an app has to follow", async () => {
  const { id, admin } = await setUp();
  const add = (title: string, appliesTo: object) => admin.call("POST", "/standards", { ...text, title, appliesTo });
  const systems = [{ name: "NetSuite", classification: "regulated" }];
  const made = (await admin.call("POST", "/apps", { name: "Loads", riskTier: "team" })).body;
  const app = (await admin.call("PATCH", `/apps/${made.id}`, { systems })).body;
  await add("ERP", { systemIds: [app.systems[0].id], data: ["regulated"] });
  await add("Critical", { riskTiers: ["business-critical"] });
  await add("Lovable", { builderTools: ["lovable"] });
  const ctx = await agentOf(id, admin.email, "admin");
  const found = await withScope(db, { organizationId: id }, (tx) =>
    core.standardsThatApply(tx, ctx, { appId: app.id }),
  );
  const titles = (list: { title: string }[]) => list.map((s) => s.title);
  expect([titles(found.applies), titles(found.unsure)]).toEqual([["ERP", "Sign-in"], ["Lovable"]]);
});
