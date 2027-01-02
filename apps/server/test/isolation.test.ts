import { randomUUID } from "node:crypto";
import { addJob, addScheduled } from "@palouse/core";
import { schema, type Tx, withScope } from "@palouse/db";
import { DEFAULT_POLICY, DEFAULT_POLICY_YAML, policySchema } from "@palouse/policy";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT } from "./fake-microsoft.ts";
import {
  agentFor,
  type Client,
  db,
  github,
  join,
  microsoft,
  newOrganization,
  ownerDb,
  server,
  uniqueEmail,
} from "./helpers.ts";

const idea = (name: string) => ({ name, purpose: "p", audience: "x", ownerId: null, systems: [], ticketUrl: null });
/** The smallest AI tool request. */
const tool = { title: "Ours", capability: "Write", businessCase: "Faster" };
type Side = { id: string; call: Client; raw: Raw };
type Raw = (path: string, headers?: Record<string, string>) => Response | Promise<Response>;
let a: Side;
let b: Side;
/** For images, which aren't JSON. */
const rawFor =
  (cookie: string, organizationId: string): Raw =>
  (path, headers = { "palouse-organization": organizationId }) =>
    server.request(`/api/v1${path}`, { headers: { cookie, ...headers } });
/** Pages that only exist with a module on have to be on for both, or a 404 would prove nothing. */
const useSystems = (call: Client) =>
  call("PATCH", "/organization", {
    modules: {
      systems: true,
      services: true,
      vendors: true,
      use_cases: true,
      artifacts: true,
      incidents: true,
      ai: true,
    },
  });
/** The smallest thing that passes for an image. */
const PNG = `data:image/png;base64,${Buffer.from("\x89PNG\r\n\x1a\nSecret B", "latin1").toString("base64")}`;
const ids: Record<string, string> = {};

beforeAll(async () => {
  const orgA = await newOrganization("A");
  const orgB = await newOrganization("B");
  const [ann, ben] = [await join(orgA.id, "admin"), await join(orgB.id, "admin")];
  a = { id: orgA.id, call: ann.call, raw: rawFor(ann.cookie, orgA.id) };
  b = { id: orgB.id, call: ben.call, raw: rawFor(ben.cookie, orgB.id) };
  await Promise.all([useSystems(a.call), useSystems(b.call)]);
  ids.app = (await b.call("POST", "/apps", { name: "Secret B app", riskTier: "team" })).body.id;
  ids.system = (
    await b.call("PATCH", `/apps/${ids.app}`, { systems: [{ name: "Secret B system", classification: "internal" }] })
  ).body.systems[0].id;
  ids.vendor = (await b.call("POST", "/vendors", { name: "Secret B vendor" })).body.id;
  await b.call("PATCH", `/systems/${ids.system}`, { vendorName: "Secret B vendor" });
  const update = { status: "outage", message: "Secret B is down" };
  ids.update = (await b.call("POST", `/systems/${ids.system}/updates`, update)).body.id;
  await b.call("PUT", `/systems/${ids.system}/logo`, { dataUrl: PNG });
  ids.agent = await agentFor(b.id, "Secret B agent");
  await ownerDb.insert(schema.sourceConnection).values({
    organizationId: b.id,
    provider: "github",
    installationId: "7001",
    accountLogin: "ridgeline",
    accountType: "Organization",
  });
  ids.connection = (await b.call("GET", "/connections")).body.connections[0].id;
  ids.inspection = (await b.call("POST", "/repo-inspections", { repo: "ridgeline/invoice-matcher" })).body.id;
  // Already running, so that no other test file's worker takes it.
  const [scan] = await ownerDb
    .insert(schema.scan)
    .values({
      organizationId: b.id,
      appId: ids.app ?? "",
      status: "running",
      trigger: "manual",
      attempts: 1,
      leaseUntil: new Date(Date.now() + 600_000),
      repoId: "101",
      fullName: "ridgeline/secret-b",
      branch: "main",
      folder: "",
    })
    .returning({ id: schema.scan.id });
  ids.scan = scan?.id ?? "";
  const [finding] = await ownerDb
    .insert(schema.finding)
    .values({
      organizationId: b.id,
      appId: ids.app ?? "",
      fingerprint: "f",
      category: "code",
      severity: "high",
      confidence: "high",
      ruleId: "r",
      title: "Secret B finding",
      message: "m",
      path: "a.ts",
      tools: ["opengrep"],
      state: "open",
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastScanId: ids.scan,
    })
    .returning({ id: schema.finding.id });
  ids.finding = finding?.id ?? "";
  await ownerDb.insert(schema.appSource).values({
    organizationId: b.id,
    appId: ids.app ?? "",
    provider: "github",
    repoId: "101",
    fullName: "ridgeline/secret-b",
    private: true,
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
  const seen = { organizationId: b.id, appId: ids.app ?? "" };
  await ownerDb
    .insert(schema.seenSystem)
    .values({ ...seen, nameKey: "netsuite", name: "NetSuite", evidence: ["Secret B file"], signs: ["host:x"] });
  await ownerDb.insert(schema.seenHost).values({ ...seen, host: "erp.secret-b.net", places: ["Secret B file"] });
  await ownerDb
    .insert(schema.packageList)
    .values({ ...seen, scanId: ids.scan, listedAt: new Date(), missing: [], cut: false });
  await ownerDb.insert(schema.appPackage).values({
    ...seen,
    ecosystem: "npm",
    name: "secret-b",
    nameKey: "secret-b",
    version: "1.0.0",
    path: "package-lock.json",
    dev: false,
  });
  const [person] = await ownerDb.select().from(schema.member).where(eq(schema.member.organizationId, b.id));
  const [news] = await ownerDb
    .insert(schema.notification)
    .values({ organizationId: b.id, userId: person?.userId ?? "", type: "app_assigned", appId: ids.app ?? "" })
    .returning({ id: schema.notification.id });
  ids.notification = news?.id ?? "";
  ids.person = (await b.call("POST", "/people", { name: "Secret B person" })).body.id;
  ids.team = (await b.call("POST", "/teams", { name: "Secret B team" })).body.id;
  const naming = { personId: ids.person, kind: "business" };
  ids.owner = (await b.call("POST", `/systems/${ids.system}/owners`, naming)).body.id;
  const flow = { systemId: ids.system, name: "Secret B flow" };
  ids.artifact = (await b.call("POST", "/artifacts", flow)).body.id;
  const use = { title: "Secret B use", systemIds: [ids.system], artifactIds: [ids.artifact], teamId: ids.team };
  ids.useCase = (await b.call("POST", "/use-cases", use)).body.id;
  const breach = { title: "Secret B breach", vendorId: ids.vendor };
  ids.incident = (await b.call("POST", "/incidents", breach)).body.id;
  ids.member = (await b.call("GET", "/members")).body[0].id;
  await b.call("PUT", `/systems/${ids.system}/ai`, { notes: "Secret B notes" });
  const usage = { day: "2026-11-01", activeUsers: 5 };
  ids.usage = (await b.call("POST", `/systems/${ids.system}/ai/usage`, usage)).body.usage[0].id;
  const allowed = await b.call("POST", `/systems/${ids.system}/ai/capabilities`, { name: "Secret B purpose" });
  ids.capability = allowed.body.capabilities[0].id;
  const seat = { name: "Secret B stage", memberIds: [ids.member] };
  ids.stage = (await b.call("POST", "/ai/council/stages", seat)).body.id;
  const wish = { ...tool, title: "Secret B tool", systemId: ids.system, teamId: ids.team };
  ids.aiRequest = (await b.call("POST", "/ai/requests", wish)).body.id;
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg"><title>Secret B logo</title></svg>`;
  const look = {
    tokens: [{ name: "color.secret-b", type: "color", value: "#0b6148" }],
    rules: "Secret B rules",
    images: [{ id: "", name: "Secret B logo" }],
  };
  ids.design = (await b.call("POST", "/design-systems", { name: "Secret B look", start: "empty" })).body.id;
  ids.designFile = (
    await b.call("POST", `/design-systems/${ids.design}/files`, { dataUrl: `data:;base64,${btoa(drawing)}` })
  ).body.id;
  look.images = [{ id: ids.designFile as string, name: "Secret B logo" }];
  await b.call("PUT", `/design-systems/${ids.design}/draft`, { content: look, revision: 1 });
  await b.call("POST", `/design-systems/${ids.design}/versions`, { revision: 2 });
  ids.standard = (await b.call("POST", "/standards", { title: "Secret B policy", guidance: "Ask first." })).body.id;
  const change = { title: "Secret B policy", guidance: "Secret B change" };
  const suggestion = { standardId: ids.standard, basedOn: 1, content: change, reason: "Secret B reason" };
  ids.proposal = (await b.call("POST", "/standard-proposals", suggestion)).body.id;
  ids.request = (await b.call("POST", "/requests", idea("Secret B request"))).body.id;
  ids.token = (await b.call("POST", "/tokens", { name: "Secret B token" })).body.id;
  ids.invitation = (await b.call("POST", "/invitations", { email: uniqueEmail(), role: "member" })).body.invitation.id;
});

/** One entry per route: what organization A gets when it reaches for B's data. */
const cases: Record<string, () => Promise<void>> = {
  "GET /apps": () => seesNothing("/apps"),
  "GET /people": () => seesNothing("/people"),
  "GET /teams": () => seesNothing("/teams"),
  "GET /members": async () => {
    const { body } = await a.call("GET", "/members");
    expect(body.map((m: { id: string }) => m.id)).not.toContain(ids.member);
  },
  "GET /invitations": async () => expect((await a.call("GET", "/invitations")).body).toEqual([]),
  "GET /audit": async () => {
    await seesNothing("/audit");
    expect((await b.call("GET", `/audit?about=${ids.vendor}`)).body).not.toEqual([]);
    expect((await a.call("GET", `/audit?about=${ids.vendor}`)).body).toEqual([]);
  },
  "GET /audit/verify": async () => {
    const mine = await a.call("GET", "/audit");
    expect((await a.call("GET", "/audit/verify")).body).toEqual({ ok: true, count: mine.body[0].seq });
  },
  "GET /apps/:id": async () => expect((await a.call("GET", `/apps/${ids.app}`)).status).toBe(404),
  "PATCH /apps/:id": async () => {
    expect((await a.call("PATCH", `/apps/${ids.app}`, { name: "Taken" })).status).toBe(404);
    expect((await b.call("GET", `/apps/${ids.app}`)).body.name).toBe("Secret B app");
  },
  "POST /apps": async () => {
    for (const ref of [{ ownerId: ids.person }, { teamId: ids.team }]) {
      expect((await a.call("POST", "/apps", { name: "X", riskTier: "team", ...ref })).status).toBe(400);
    }
  },
  "GET /requests": () => seesNothing("/requests"),
  "POST /requests": async () => {
    await staysHome("/requests", idea("Ours"));
    expect((await a.call("POST", "/requests", { ...idea("X"), ownerId: ids.person })).status).toBe(400);
  },
  "GET /requests/:id": async () => {
    expect((await b.call("GET", `/requests/${ids.request}`)).status).toBe(200);
    expect((await a.call("GET", `/requests/${ids.request}`)).status).toBe(404);
    const taken = await a.call("POST", "/apps", { name: "X", riskTier: "team", requestId: ids.request });
    expect(taken.status).toBe(400);
  },
  "PATCH /requests/:id": async () =>
    expect((await a.call("PATCH", `/requests/${ids.request}`, { ...idea("Taken"), version: 1 })).status).toBe(404),
  "POST /requests/:id/answer": async () =>
    expect((await a.call("POST", `/requests/${ids.request}/answer`, { version: 1, note: "x" })).status).toBe(404),
  "POST /requests/:id/decision": async () => {
    const input = { version: 1, decision: "accept", riskTier: "team" };
    expect((await a.call("POST", `/requests/${ids.request}/decision`, input)).status).toBe(404);
    expect((await b.call("GET", `/requests/${ids.request}`)).body.status).toBe("waiting");
  },
  "POST /apps/:id/results": async () => {
    // Only a token made for one app gets in, and one organization can't make it for another's app.
    const input = { name: "x", scope: "results:write", appId: ids.app };
    expect((await a.call("POST", "/tokens", input)).status).toBe(404);
    const about = `tool=codeql&branch=main&commit=${"a".repeat(40)}`;
    expect((await a.call("POST", `/apps/${ids.app}/results?${about}`, {})).status).toBe(403);
  },
  "POST /apps/:id/results/clear": async () =>
    expect((await a.call("POST", `/apps/${ids.app}/results/clear`, { tool: "codeql" })).status).toBe(404),
  "GET /apps/:id/scans": async () => {
    expect((await b.call("GET", `/apps/${ids.app}/scans`)).body).toHaveLength(1);
    expect((await a.call("GET", `/apps/${ids.app}/scans`)).status).toBe(404);
  },
  "GET /apps/:id/pull-requests": async () => {
    const of = { organizationId: b.id, appId: ids.app ?? "" };
    await ownerDb.insert(schema.pullRequest).values({ ...of, number: 7, pushedAt: new Date() });
    const [added] = await ownerDb
      .insert(schema.scan)
      .values({
        ...of,
        kind: "pull",
        trigger: "pull_request",
        pull: 7,
        status: "done",
        repoId: "101",
        fullName: "ridgeline/secret-b",
        branch: "main",
        folder: "",
      })
      .returning({ id: schema.scan.id });
    const scanId = added?.id ?? "";
    await ownerDb.insert(schema.scanFinding).values({
      organizationId: b.id,
      scanId,
      fingerprint: "p",
      category: "code",
      severity: "high",
      confidence: "high",
      title: "Secret B addition",
      message: "m",
      path: "a.ts",
    });
    expect((await b.call("GET", `/apps/${ids.app}/pull-requests`)).body).toMatchObject([{ pull: 7 }]);
    expect((await b.call("GET", `/scans/${scanId}`)).body.adds.findings).toHaveLength(1);
    expect((await a.call("GET", `/apps/${ids.app}/pull-requests`)).status).toBe(404);
    expect((await a.call("GET", `/scans/${scanId}`)).status).toBe(404);
    await withScope(db, { organizationId: a.id }, async (tx) => {
      expect(await tx.select().from(schema.pullRequest)).toEqual([]);
      expect(await tx.select().from(schema.scanFinding)).toEqual([]);
    });
    // The other tests count what's here.
    await ownerDb.delete(schema.scan).where(eq(schema.scan.id, scanId));
  },
  "POST /apps/:id/scans": async () => {
    expect((await a.call("POST", `/apps/${ids.app}/scans`)).status).toBe(404);
    expect((await b.call("GET", `/apps/${ids.app}/scans`)).body).toHaveLength(1);
  },
  "POST /apps/:id/source": async () => {
    expect((await a.call("POST", `/apps/${ids.app}/source`, {})).status).toBe(404);
    expect((await b.call("GET", `/apps/${ids.app}/scans`)).body).toHaveLength(1);
  },
  "POST /apps/:id/findings/clear": async () => {
    expect((await b.call("POST", `/apps/${ids.app}/findings/clear`)).body).toEqual({ cleared: 0 });
    expect((await a.call("POST", `/apps/${ids.app}/findings/clear`)).status).toBe(404);
  },
  "POST /apps/:id/checks": async () => {
    const live = { deployedUrl: "https://secret-b.example", urlAuthorized: true };
    const { id } = (await b.call("POST", "/apps", { name: "Live B", riskTier: "team", ...live })).body;
    expect((await b.call("POST", `/apps/${id}/checks`)).status).toBe(202);
    expect((await a.call("POST", `/apps/${id}/checks`)).status).toBe(404);
    expect((await b.call("GET", `/apps/${id}/scans`)).body).toHaveLength(1);
    // The other tests count what's here.
    await ownerDb.delete(schema.app).where(eq(schema.app.id, id));
  },
  "GET /scans/:id": async () => {
    expect((await b.call("GET", `/scans/${ids.scan}`)).status).toBe(200);
    expect((await a.call("GET", `/scans/${ids.scan}`)).status).toBe(404);
  },
  "GET /findings": async () => {
    expect((await b.call("GET", "/findings")).body.findings).toHaveLength(1);
    await seesNothing("/findings");
    await seesNothing(`/findings?appId=${ids.app}`);
  },
  "GET /packages": async () => {
    expect((await b.call("GET", "/packages?name=secret-b")).body.results).toHaveLength(1);
    const { results, unchecked } = (await a.call("GET", "/packages?name=secret-b")).body;
    expect(results).toEqual([]);
    expect(unchecked.map((u: { id: string }) => u.id)).not.toContain(ids.app);
  },
  "GET /apps/:id/packages": async () => {
    expect((await b.call("GET", `/apps/${ids.app}/packages`)).body.total).toBe(1);
    expect((await a.call("GET", `/apps/${ids.app}/packages`)).status).toBe(404);
  },
  "GET /apps/:id/packages/download": async () => {
    expect((await b.call("GET", `/apps/${ids.app}/packages/download`)).status).toBe(200);
    expect((await a.call("GET", `/apps/${ids.app}/packages/download`)).status).toBe(404);
  },
  "GET /findings/:id": async () => {
    expect((await b.call("GET", `/findings/${ids.finding}`)).status).toBe(200);
    expect((await a.call("GET", `/findings/${ids.finding}`)).status).toBe(404);
  },
  "POST /findings/:id/decision": async () => {
    const answer = (who: typeof a) => who.call("POST", `/findings/${ids.finding}/decision`, { decision: "agreed" });
    // B gets as far as being told that there's nothing to answer.
    expect((await answer(b)).status).toBe(409);
    expect((await answer(a)).status).toBe(404);
  },
  "GET /approvals": async () => {
    const [made] = await ownerDb
      .insert(schema.approvalRequest)
      .values({
        organizationId: b.id,
        appId: ids.app ?? "",
        scanId: ids.scan ?? "",
        code: "c0ffee",
        riskTier: "team",
        requestedBy: "x",
        note: "Secret B note",
      })
      .returning({ id: schema.approvalRequest.id });
    ids.approval = made?.id ?? "";
    await ownerDb.insert(schema.approvalDecision).values({
      organizationId: b.id,
      requestId: ids.approval,
      reviewer: "x",
      decision: "approve",
      note: "Secret B answer",
      self: false,
      at: new Date(),
    });
    expect((await b.call("GET", "/approvals")).body).toHaveLength(1);
    await seesNothing("/approvals");
    await withScope(db, { organizationId: a.id }, async (tx) => {
      expect(await tx.select().from(schema.approvalRequest)).toEqual([]);
      expect(await tx.select().from(schema.approvalDecision)).toEqual([]);
    });
  },
  "GET /approvals/:id": async () => {
    expect((await b.call("GET", `/approvals/${ids.approval}`)).body.note).toBe("Secret B note");
    expect((await a.call("GET", `/approvals/${ids.approval}`)).status).toBe(404);
  },
  "POST /apps/:id/approvals": async () => {
    expect((await a.call("POST", `/apps/${ids.app}/approvals`, { scanId: ids.scan })).status).toBe(404);
    // A's own app doesn't open B's scan either.
    const own = (await a.call("POST", "/apps", { name: "Ours", riskTier: "team" })).body.id;
    expect((await a.call("POST", `/apps/${own}/approvals`, { scanId: ids.scan })).status).toBe(404);
    await ownerDb.delete(schema.app).where(eq(schema.app.id, own));
  },
  "POST /approvals/:id/decisions": async () => {
    const input = { decision: "decline", note: "x" };
    expect((await a.call("POST", `/approvals/${ids.approval}/decisions`, input)).status).toBe(404);
    expect((await a.call("POST", `/approvals/${ids.approval}/decisions`, { decision: "approve" })).status).toBe(404);
    expect((await b.call("GET", `/approvals/${ids.approval}`)).body.decisions).toHaveLength(1);
  },
  "GET /waivers": async () => {
    const [made] = await ownerDb
      .insert(schema.waiver)
      .values({
        organizationId: b.id,
        findingId: ids.finding ?? "",
        kind: "not_a_problem",
        severity: "high",
        reason: "Secret B reason",
        requestedBy: "x",
      })
      .returning({ id: schema.waiver.id });
    ids.waiver = made?.id ?? "";
    expect((await b.call("GET", "/waivers")).body).toMatchObject([{ id: ids.waiver, reason: "Secret B reason" }]);
    await seesNothing("/waivers");
    await withScope(db, { organizationId: a.id }, async (tx) => {
      expect(await tx.select().from(schema.waiver)).toEqual([]);
    });
  },
  "POST /findings/:id/waivers": async () => {
    const input = { kind: "not_a_problem", reason: "x" };
    expect((await a.call("POST", `/findings/${ids.finding}/waivers`, input)).status).toBe(404);
    expect((await b.call("GET", "/waivers")).body).toHaveLength(1);
  },
  "POST /waivers/:id/decisions": async () => {
    const input = { decision: "decline", note: "x" };
    expect((await a.call("POST", `/waivers/${ids.waiver}/decisions`, input)).status).toBe(404);
    expect((await a.call("POST", `/waivers/${ids.waiver}/decisions`, { decision: "approve" })).status).toBe(404);
  },
  "POST /waivers/:id/end": async () => {
    expect((await a.call("POST", `/waivers/${ids.waiver}/end`)).status).toBe(404);
    expect((await b.call("GET", "/waivers")).body[0].state).toBe("waiting");
  },
  "GET /systems/:id/approval": async () => {
    expect((await b.call("GET", `/systems/${ids.system}/approval`)).status).toBe(200);
    expect((await a.call("GET", `/systems/${ids.system}/approval`)).status).toBe(404);
  },
  "PUT /systems/:id/approval": async () => {
    const input = { needed: true, note: "Secret B note" };
    expect((await a.call("PUT", `/systems/${ids.system}/approval`, input)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}`)).body.approval.needed).toBe(false);
  },
  "GET /system-approvals": async () => {
    const [made] = await ownerDb
      .insert(schema.systemApproval)
      .values({
        organizationId: b.id,
        appId: ids.app ?? "",
        systemId: ids.system ?? "",
        classification: "internal",
        state: "declined",
        requestedBy: "x",
        reason: "Secret B reason",
        decidedBy: "x",
        decidedAt: new Date(),
      })
      .returning({ id: schema.systemApproval.id });
    ids.systemApproval = made?.id ?? "";
    expect((await b.call("GET", "/system-approvals")).body).toMatchObject([
      { id: made?.id, reason: "Secret B reason" },
    ]);
    await seesNothing("/system-approvals");
    await withScope(db, { organizationId: a.id }, async (tx) => {
      expect(await tx.select().from(schema.systemApproval)).toEqual([]);
    });
  },
  "GET /system-approvals/:id": async () => {
    expect((await b.call("GET", `/system-approvals/${ids.systemApproval}`)).status).toBe(200);
    expect((await a.call("GET", `/system-approvals/${ids.systemApproval}`)).status).toBe(404);
  },
  "POST /apps/:id/systems/:systemId/approval": async () => {
    const path = `/apps/${ids.app}/systems/${ids.system}/approval`;
    expect((await a.call("POST", path, { reason: "x" })).status).toBe(404);
  },
  "POST /system-approvals/:id/decisions": async () => {
    const input = { decision: "decline", note: "x" };
    expect((await a.call("POST", `/system-approvals/${ids.systemApproval}/decisions`, input)).status).toBe(404);
  },
  "POST /system-approvals/:id/withdraw": async () => {
    expect((await a.call("POST", `/system-approvals/${ids.systemApproval}/withdraw`, { note: "x" })).status).toBe(404);
    expect((await b.call("GET", `/system-approvals/${ids.systemApproval}`)).body.withdrawn).toBeNull();
  },
  "POST /approvals/:id/withdraw": async () => {
    expect((await a.call("POST", `/approvals/${ids.approval}/withdraw`)).status).toBe(404);
  },
  "GET /policy": async () => {
    const rules = policySchema.parse(DEFAULT_POLICY);
    const at = new Date();
    const published = { version: 1, yaml: "# Secret B rules", publishedBy: "x", publishedAt: at };
    await ownerDb.insert(schema.policyVersion).values({ organizationId: b.id, rules, ...published });
    await ownerDb.insert(schema.policy).values({ organizationId: b.id, version: 1 });
    expect((await b.call("GET", "/policy")).body).toMatchObject({ version: 1, yaml: "# Secret B rules" });
    // Marked as the default, because A hasn't published anything.
    expect((await a.call("GET", "/policy")).body).toMatchObject({
      version: null,
      name: "Company baseline",
      yaml: DEFAULT_POLICY_YAML,
      publishedAt: null,
      publishedBy: null,
    });
  },
  "GET /policy/versions": async () => {
    expect((await b.call("GET", "/policy/versions")).body).toMatchObject([{ version: 1 }]);
    expect((await a.call("GET", "/policy/versions")).body).toEqual([]);
  },
  "GET /policy/versions/:version": async () => {
    expect((await b.call("GET", "/policy/versions/1")).body.yaml).toBe("# Secret B rules");
    expect((await a.call("GET", "/policy/versions/1")).status).toBe(404);
  },
  "POST /policy/preview": async () => {
    const yaml = DEFAULT_POLICY_YAML.replace("[secrets,", "[");
    const seen = await a.call("POST", "/policy/preview", { yaml });
    expect(seen.body.valid).toBe(true);
    expect(JSON.stringify(seen.body)).not.toContain(ids.app);
  },
  "POST /policy/versions": async () => {
    const yaml = `# A\n${DEFAULT_POLICY_YAML}`;
    const sent = await a.call("POST", "/policy/versions", { yaml, note: "x", basedOn: null });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect((await b.call("GET", "/policy")).body.yaml).toBe("# Secret B rules");
  },
  "GET /apps/:id/fix-prompt": async () => {
    expect((await b.call("GET", `/apps/${ids.app}/fix-prompt`)).body.text).toContain("Secret B finding");
    expect((await a.call("GET", `/apps/${ids.app}/fix-prompt`)).status).toBe(404);
    expect((await a.call("GET", `/apps/${ids.app}/fix-prompt?findingId=${ids.finding}`)).status).toBe(404);
  },
  "GET /apps/:id/agent-files": async () => {
    expect((await b.call("GET", `/apps/${ids.app}/agent-files`)).body.files).toHaveLength(4);
    expect((await a.call("GET", `/apps/${ids.app}/agent-files`)).status).toBe(404);
  },
  "GET /apps/:id/agent-files/:format": async () => {
    expect((await b.call("GET", `/apps/${ids.app}/agent-files/agents`)).status).toBe(200);
    expect((await b.call("GET", `/apps/${ids.app}/agent-files/nothing`)).status).toBe(404);
    expect((await a.call("GET", `/apps/${ids.app}/agent-files/agents`)).status).toBe(404);
  },
  "GET /notifications": async () => {
    expect((await b.call("GET", "/notifications")).body.notifications).toHaveLength(1);
    expect((await a.call("GET", "/notifications")).body).toEqual({ notifications: [], unread: 0, waiting: false });
  },
  "POST /notifications/read": async () => {
    expect((await a.call("POST", "/notifications/read", { ids: [ids.notification] })).status).toBe(204);
    expect((await a.call("POST", "/notifications/read", {})).status).toBe(204);
    expect((await b.call("GET", "/notifications")).body.unread).toBe(1);
  },
  "POST /apps/:id/seen-systems/add": async () => {
    const input = { key: "netsuite", classification: "internal" };
    expect((await a.call("POST", `/apps/${ids.app}/seen-systems/add`, input)).status).toBe(404);
    expect((await b.call("GET", `/apps/${ids.app}`)).body).toMatchObject({
      systems: [{ name: "Secret B system" }],
      seen: { systems: [{ key: "netsuite" }], hosts: [{ host: "erp.secret-b.net" }] },
    });
  },
  "POST /apps/:id/seen-systems/dismiss": async () => {
    expect((await a.call("POST", `/apps/${ids.app}/seen-systems/dismiss`, { key: "netsuite" })).status).toBe(404);
    expect((await b.call("GET", `/apps/${ids.app}`)).body.seen.systems).toHaveLength(1);
  },
  "POST /apps/:id/hosts": async () => {
    const input = { host: "erp.secret-b.net", name: "Taken", classification: "internal" };
    expect((await a.call("POST", `/apps/${ids.app}/hosts`, input)).status).toBe(404);
    // An app of its own doesn't open B's address either.
    const own = (await a.call("POST", "/apps", { name: "Ours", riskTier: "team" })).body.id;
    expect((await a.call("POST", `/apps/${own}/hosts`, input)).status).toBe(409);
    await ownerDb.delete(schema.app).where(eq(schema.app.id, own));
    expect((await b.call("GET", `/apps/${ids.app}`)).body.seen.hosts).toHaveLength(1);
  },
  "PATCH /organization": async () => {
    expect((await a.call("PATCH", "/organization", { name: "Renamed A" })).status).toBe(204);
    const theirs = await a.call("PATCH", "/organization", { name: "Taken" }, { "palouse-organization": b.id });
    expect(theirs.status).toBe(403);
    expect((await b.call("GET", "/me")).body.organizations[0].name).toBe("B");
  },
  "POST /organization/onboarding": async () => {
    await ownerDb.update(schema.organization).set({ onboardedAt: null }).where(eq(schema.organization.id, b.id));
    const input = { requireTwoStep: true, standards: ["secrets"] };
    const theirs = await a.call("POST", "/organization/onboarding", input, { "palouse-organization": b.id });
    expect(theirs.status).toBe(403);
    expect((await a.call("POST", "/organization/onboarding", input)).status).toBe(409);
    expect((await b.call("GET", "/me")).body.organizations[0]).toMatchObject({
      onboarded: false,
      requireTwoStep: false,
    });
    expect((await b.call("GET", "/standards")).body).toHaveLength(1);
  },
  "GET /design-systems": async () => {
    expect((await b.call("GET", "/design-systems")).body).toHaveLength(1);
    await seesNothing("/design-systems");
  },
  "POST /design-systems": () => staysHome("/design-systems", { name: "Ours", start: "empty" }),
  "GET /design-systems/:id": async () => {
    expect((await b.call("GET", `/design-systems/${ids.design}`)).status).toBe(200);
    expect((await a.call("GET", `/design-systems/${ids.design}`)).status).toBe(404);
  },
  "PATCH /design-systems/:id": async () =>
    expect((await a.call("PATCH", `/design-systems/${ids.design}`, { name: "Ours now" })).status).toBe(404),
  "DELETE /design-systems/:id": async () => {
    expect((await a.call("DELETE", `/design-systems/${ids.design}`)).status).toBe(404);
    expect((await b.call("GET", `/design-systems/${ids.design}`)).status).toBe(200);
  },
  "PUT /design-systems/:id/draft": async () => {
    const content = { tokens: [], rules: "Ours" };
    const put = await a.call("PUT", `/design-systems/${ids.design}/draft`, { content, revision: null });
    expect(put.status).toBe(404);
    expect((await b.call("GET", `/design-systems/${ids.design}`)).body.draft).toBeNull();
  },
  "DELETE /design-systems/:id/draft": async () =>
    expect((await a.call("DELETE", `/design-systems/${ids.design}/draft`)).status).toBe(404),
  "GET /design-systems/:id/versions/:version": async () => {
    expect((await b.call("GET", `/design-systems/${ids.design}/versions/1`)).status).toBe(200);
    expect((await a.call("GET", `/design-systems/${ids.design}/versions/1`)).status).toBe(404);
  },
  "POST /design-systems/:id/versions": async () =>
    expect((await a.call("POST", `/design-systems/${ids.design}/versions`, { revision: 2 })).status).toBe(404),
  "POST /design-systems/:id/files": async () => {
    const file = { dataUrl: `data:;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')}` };
    expect((await a.call("POST", `/design-systems/${ids.design}/files`, file)).status).toBe(404);
  },
  "GET /design-systems/:id/files/:fileId": async () => {
    expect((await b.call("GET", `/design-systems/${ids.design}/files/${ids.designFile}`)).status).toBe(200);
    expect((await a.call("GET", `/design-systems/${ids.design}/files/${ids.designFile}`)).status).toBe(404);
    // Nor through a design system of A's own, and A can't name it in one.
    const { body: ours } = await a.call("POST", "/design-systems", { name: "Ours for files", start: "empty" });
    expect((await a.call("GET", `/design-systems/${ours.id}/files/${ids.designFile}`)).status).toBe(404);
    const content = { tokens: [], rules: "", images: [{ id: ids.designFile, name: "Theirs" }] };
    expect((await a.call("PUT", `/design-systems/${ours.id}/draft`, { content, revision: 1 })).status).toBe(400);
  },
  "PUT /teams/:id/design-system": async () => {
    const none = { designSystemId: null, version: null };
    expect((await a.call("PUT", `/teams/${ids.team}/design-system`, none)).status).toBe(404);
    // Nor can one of A's teams follow B's.
    const { body: ours } = await a.call("POST", "/teams", { name: "Ours for a look" });
    const theirs = { designSystemId: ids.design, version: null };
    expect((await a.call("PUT", `/teams/${ours.id}/design-system`, theirs)).status).toBe(400);
  },
  "GET /standards": async () => {
    expect((await b.call("GET", "/standards")).body).toHaveLength(1);
    await seesNothing("/standards");
  },
  "POST /standards": () => staysHome("/standards", { title: "Ours", guidance: "Do this." }),
  "GET /standards/results": async () => {
    // A finding in B's app, for B's policy.
    await ownerDb
      .update(schema.finding)
      .set({
        category: "standards",
        standard: { id: ids.standard ?? "", version: 1, kind: "forbid_package", names: ["x"] },
      })
      .where(eq(schema.finding.appId, ids.app ?? ""));
    expect((await b.call("GET", "/standards/results")).body.length).toBeGreaterThan(0);
    await seesNothing("/standards/results");
  },
  "POST /standards/preview": async () => {
    const input = { appliesTo: {}, checks: [{ kind: "forbid_package", names: ["secret-b"] }] };
    const said = async (who: typeof a) => JSON.stringify((await who.call("POST", "/standards/preview", input)).body);
    expect(await said(b)).toContain("Secret B app");
    expect(await said(a)).not.toContain("Secret B");
    // Asking about B's team or system finds nothing, whether it's there or not.
    for (const appliesTo of [{ teamIds: [ids.team] }, { systemIds: [ids.system] }]) {
      const { body } = await a.call("POST", "/standards/preview", { ...input, appliesTo });
      expect(body).toMatchObject({ breaks: [], unknown: [] });
    }
  },
  "GET /standards/:id": async () => {
    expect((await b.call("GET", `/standards/${ids.standard}`)).status).toBe(200);
    expect((await a.call("GET", `/standards/${ids.standard}`)).status).toBe(404);
    // Nor can one of A's be about B's team, system or person.
    const about = { title: "X", guidance: "x" };
    for (const more of [
      { owner: { kind: "person", id: ids.person } },
      { owner: { kind: "team", id: ids.team } },
      { appliesTo: { teamIds: [ids.team] } },
      { appliesTo: { systemIds: [ids.system] } },
    ]) {
      expect((await a.call("POST", "/standards", { ...about, ...more })).status).toBe(400);
    }
  },
  "GET /standards/:id/versions/:version": async () => {
    expect((await b.call("GET", `/standards/${ids.standard}/versions/1`)).status).toBe(200);
    expect((await a.call("GET", `/standards/${ids.standard}/versions/1`)).status).toBe(404);
  },
  "GET /build-context": async () => {
    const { text } = (await b.call("GET", `/build-context?app=${ids.app}`)).body;
    expect(text).toContain("Secret B policy");
    expect((await a.call("GET", `/build-context?app=${ids.app}`)).status).toBe(404);
    expect((await a.call("GET", "/build-context?app=Secret%20B%20app")).status).toBe(404);
    // B's team is no team at all here, the same as one that was made up.
    const theirs = await a.call("GET", `/build-context?riskTier=team&team=${ids.team}`);
    expect(theirs.body.about.unknownTeam).toBe(ids.team);
    expect(theirs.body.text).not.toContain("Secret B");
    const mine = await a.call("GET", "/build-context?riskTier=team&system=Secret%20B%20system");
    expect(mine.body.about.unknownSystems).toEqual(["Secret B system"]);
    expect(mine.body.text).not.toContain("Secret B");
  },
  "GET /standard-proposals": async () => {
    expect((await b.call("GET", "/standard-proposals")).body).toHaveLength(1);
    await seesNothing("/standard-proposals");
  },
  "POST /standard-proposals": async () => {
    const content = { title: "Taken", guidance: "x" };
    const input = { standardId: ids.standard, basedOn: 1, content, reason: "x" };
    expect((await a.call("POST", "/standard-proposals", input)).status).toBe(404);
  },
  "GET /standard-proposals/:id": async () => {
    expect((await b.call("GET", `/standard-proposals/${ids.proposal}`)).status).toBe(200);
    expect((await a.call("GET", `/standard-proposals/${ids.proposal}`)).status).toBe(404);
    // Nor can A publish B's suggestion as one of its own.
    const taken = { title: "X", guidance: "x", proposalId: ids.proposal };
    expect((await a.call("POST", "/standards", taken)).status).toBe(404);
  },
  "POST /standard-proposals/:id/decline": async () => {
    expect((await a.call("POST", `/standard-proposals/${ids.proposal}/decline`, { note: "x" })).status).toBe(404);
    expect((await b.call("GET", `/standard-proposals/${ids.proposal}`)).body.state).toBe("waiting");
  },
  "POST /standard-proposals/:id/withdraw": async () => {
    expect((await a.call("POST", `/standard-proposals/${ids.proposal}/withdraw`)).status).toBe(404);
    expect((await b.call("GET", `/standard-proposals/${ids.proposal}`)).body.state).toBe("waiting");
  },
  "POST /standards/:id/versions": async () => {
    const taken = { title: "Taken", guidance: "x", basedOn: 1 };
    const res = await a.call("POST", `/standards/${ids.standard}/versions`, taken);
    expect(res.status).toBe(404);
    expect((await b.call("GET", "/standards")).body[0].title).toBe("Secret B policy");
  },
  "DELETE /standards/:id": async () => {
    expect((await a.call("DELETE", `/standards/${ids.standard}`)).status).toBe(404);
    expect((await b.call("GET", "/standards")).body).toHaveLength(1);
  },
  "DELETE /organization": async () => {
    // B's name gets A nowhere, in its own organization or in B's.
    expect((await a.call("DELETE", "/organization", { name: "B" })).status).toBe(400);
    const theirs = await a.call("DELETE", "/organization", { name: "B" }, { "palouse-organization": b.id });
    expect(theirs.status).toBe(403);
    expect((await b.call("GET", "/apps")).status).toBe(200);
  },
  "GET /overview": async () => {
    expect((await b.call("GET", "/overview")).body.counts).toMatchObject({
      apps: 1,
      findings: 1,
      systems: 1,
      vendors: 1,
      useCases: 1,
      artifacts: 1,
    });
    expect((await a.call("GET", "/overview")).body.counts).toMatchObject({
      apps: 0,
      findings: 0,
      systems: 0,
      vendors: 0,
      useCases: 0,
      artifacts: 0,
    });
    await seesNothing("/overview");
  },
  "GET /search": async () => {
    const types = (await b.call("GET", "/search?q=secret")).body.map((h: { type: string }) => h.type);
    expect(new Set(types)).toEqual(
      new Set(
        ["app", "system", "vendor", "person", "team", "request", "finding"].concat(
          "use_case",
          "artifact",
          "incident",
          "ai_request",
        ),
      ),
    );
    await seesNothing("/search?q=secret");
  },
  "GET /people/:id": async () => {
    expect((await b.call("GET", `/people/${ids.person}`)).status).toBe(200);
    expect((await a.call("GET", `/people/${ids.person}`)).status).toBe(404);
  },
  "PATCH /people/:id": async () => {
    expect((await a.call("PATCH", `/people/${ids.person}`, { name: "Taken" })).status).toBe(404);
    const ours = (await a.call("POST", "/people", { name: "Ours" })).body.id;
    expect((await a.call("PATCH", `/people/${ours}`, { teamId: ids.team })).status).toBe(400);
    expect((await a.call("POST", "/people", { name: "Ours too", teamId: ids.team })).status).toBe(400);
  },
  "DELETE /people/:id": async () => {
    expect((await a.call("DELETE", `/people/${ids.person}`)).status).toBe(404);
    expect((await b.call("GET", `/people/${ids.person}`)).body.name).toBe("Secret B person");
  },
  "GET /teams/:id": async () => {
    expect((await b.call("GET", `/teams/${ids.team}`)).status).toBe(200);
    expect((await a.call("GET", `/teams/${ids.team}`)).status).toBe(404);
  },
  "PATCH /teams/:id": async () =>
    expect((await a.call("PATCH", `/teams/${ids.team}`, { name: "Taken" })).status).toBe(404),
  "DELETE /teams/:id": async () => {
    expect((await a.call("DELETE", `/teams/${ids.team}`)).status).toBe(404);
    expect((await b.call("GET", `/teams/${ids.team}`)).body.name).toBe("Secret B team");
  },
  "GET /systems": () => seesNothing("/systems"),
  "POST /systems": async () => {
    await staysHome("/systems", { name: "Ours", vendorName: "Our vendor" });
    // A name that's taken in B is free in A, and never leads to B's vendor.
    const twin = (await a.call("POST", "/systems", { name: "Payroll", vendorName: "Secret B vendor" })).body.id;
    const { vendorId } = (await a.call("GET", `/systems/${twin}`)).body.details;
    expect(vendorId).not.toBe(ids.vendor);
    await a.call("DELETE", `/systems/${twin}`);
    await a.call("DELETE", `/vendors/${vendorId}`);
    expect((await a.call("POST", "/systems", { name: "X", supportTeamId: ids.team })).status).toBe(400);
  },
  "POST /systems/bulk": async () => {
    const before = (await b.call("GET", "/systems")).body.length;
    const made = await a.call("POST", "/systems/bulk", { systems: [{ name: "Ours in bulk" }] });
    expect(made.body.created).toHaveLength(1);
    expect((await b.call("GET", "/systems")).body).toHaveLength(before);
    const borrowed = [{ name: "Y", supportTeamId: ids.team }];
    expect((await a.call("POST", "/systems/bulk", { systems: borrowed })).status).toBe(400);
  },
  "GET /systems/:id": async () => {
    expect((await b.call("GET", `/systems/${ids.system}`)).body.vendor.name).toBe("Secret B vendor");
    expect((await a.call("GET", `/systems/${ids.system}`)).status).toBe(404);
  },
  "DELETE /systems/:id": async () => {
    expect((await a.call("DELETE", `/systems/${ids.system}`)).status).toBe(404);
    const theirs = (await b.call("POST", "/systems", { name: "Spare" })).body.id;
    expect((await a.call("DELETE", `/systems/${theirs}`)).status).toBe(404);
    expect((await b.call("DELETE", `/systems/${theirs}`)).status).toBe(204);
  },
  "POST /systems/:id/owners": async () => {
    const ours = (await a.call("POST", "/systems", { name: "Needs an owner" })).body.id;
    const mine = (await a.call("POST", "/people", { name: "Our owner" })).body.id;
    const name = (system: string | undefined, personId: string | undefined) =>
      a.call("POST", `/systems/${system}/owners`, { personId, kind: "technical" });
    expect((await name(ours, mine)).status).toBe(201);
    expect((await name(ours, ids.person)).status).toBe(400);
    expect((await name(ids.system, mine)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}`)).body.details.owners).toHaveLength(1);
  },
  "DELETE /systems/:id/owners/:ownerId": async () => {
    const ours = (await a.call("GET", "/systems")).body[0].id;
    for (const system of [ids.system, ours]) {
      expect((await a.call("DELETE", `/systems/${system}/owners/${ids.owner}`)).status).toBe(404);
    }
    expect((await b.call("GET", `/systems/${ids.system}`)).body.details.owners).toHaveLength(1);
  },
  "GET /systems/:id/updates": async () => {
    expect((await b.call("GET", `/systems/${ids.system}/updates`)).body).toHaveLength(1);
    expect((await a.call("GET", `/systems/${ids.system}/updates`)).status).toBe(404);
  },
  "POST /systems/:id/updates": async () => {
    const allClear = { status: "operational", message: "x" };
    expect((await a.call("POST", `/systems/${ids.system}/updates`, allClear)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}/updates`)).body).toHaveLength(1);
  },
  "DELETE /systems/:id/updates/:updateId": async () => {
    const ours = (await a.call("GET", "/systems")).body[0].id;
    for (const system of [ids.system, ours]) {
      expect((await a.call("DELETE", `/systems/${system}/updates/${ids.update}`)).status).toBe(404);
    }
    expect((await b.call("GET", `/systems/${ids.system}/updates`)).body).toHaveLength(1);
  },
  "GET /systems/:id/logo": async () => {
    const path = `/systems/${ids.system}/logo`;
    expect((await b.raw(path)).status).toBe(200);
    expect((await a.raw(path)).status).toBe(404);
    // The address can name the organization, and that opens nothing they aren't in.
    expect((await b.raw(`${path}?organization=${b.id}`, {})).status).toBe(200);
    expect((await a.raw(`${path}?organization=${b.id}`, {})).status).toBe(403);
  },
  "PUT /systems/:id/logo": async () => {
    expect((await a.call("PUT", `/systems/${ids.system}/logo`, { dataUrl: PNG })).status).toBe(404);
  },
  "DELETE /systems/:id/logo": async () => {
    expect((await a.call("DELETE", `/systems/${ids.system}/logo`)).status).toBe(404);
    expect((await b.raw(`/systems/${ids.system}/logo`)).status).toBe(200);
  },
  "GET /icons": async () => {
    // B links to a website that isn't in the starter catalog, and has its icon. A can't find out either.
    await b.call("PATCH", `/systems/${ids.system}`, { url: "https://secret-b.example/app" });
    const icon = { domain: "secret-b.example", contentType: "image/png", image: Buffer.from("Secret B") };
    await ownerDb.insert(schema.siteIcon).values({ ...icon, organizationId: b.id });
    const path = `/icons?url=${encodeURIComponent("https://secret-b.example")}`;
    expect((await b.raw(path)).status).toBe(200);
    expect((await a.raw(path)).status).toBe(204);
  },
  "GET /starter-catalog": async () => {
    expect(JSON.stringify((await b.call("GET", "/starter-catalog")).body)).toContain("Secret B vendor");
    await seesNothing("/starter-catalog");
  },
  "GET /vendors": async () => {
    expect((await b.call("GET", "/vendors")).body).toHaveLength(1);
    await seesNothing("/vendors");
  },
  "POST /vendors": () => staysHome("/vendors", { name: "Ours alone" }),
  "GET /vendors/:id": async () => {
    expect((await b.call("GET", `/vendors/${ids.vendor}`)).body.systems).toHaveLength(1);
    expect((await a.call("GET", `/vendors/${ids.vendor}`)).status).toBe(404);
  },
  "PATCH /vendors/:id": async () => {
    expect((await a.call("PATCH", `/vendors/${ids.vendor}`, { name: "Taken" })).status).toBe(404);
    expect((await b.call("GET", `/vendors/${ids.vendor}`)).body.name).toBe("Secret B vendor");
  },
  "DELETE /vendors/:id": async () => {
    expect((await a.call("DELETE", `/vendors/${ids.vendor}`)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}`)).body.details.vendorName).toBe("Secret B vendor");
  },
  "PATCH /systems/:id": async () => {
    expect((await a.call("PATCH", `/systems/${ids.system}`, { name: "Taken" })).status).toBe(404);
    expect((await a.call("PATCH", `/systems/${ids.system}`, { criticality: "low" })).status).toBe(404);
    const systems = [{ name: "Ours", classification: "internal" }];
    const app = (await a.call("POST", "/apps", { name: "Ours", riskTier: "team", systems })).body;
    const borrowed = await a.call("PATCH", `/systems/${app.systems[0].id}`, { supportTeamId: ids.team });
    expect(borrowed.status).toBe(400);
    await a.call("PATCH", `/apps/${app.id}`, { retired: true, systems: [] });
    await ownerDb.delete(schema.system).where(eq(schema.system.id, app.systems[0].id));
  },
  "GET /use-cases": async () => {
    expect((await b.call("GET", "/use-cases")).body).toHaveLength(1);
    await seesNothing("/use-cases");
  },
  "POST /use-cases": async () => {
    await staysHome("/use-cases", { title: "Ours" });
    for (const ref of [{ systemIds: [ids.system] }, { artifactIds: [ids.artifact] }, { teamId: ids.team }]) {
      expect((await a.call("POST", "/use-cases", { title: "X", ...ref })).status).toBe(400);
    }
  },
  "GET /use-cases/:id": async () => {
    expect((await b.call("GET", `/use-cases/${ids.useCase}`)).body.systems).toHaveLength(1);
    expect((await a.call("GET", `/use-cases/${ids.useCase}`)).status).toBe(404);
  },
  "PATCH /use-cases/:id": async () => {
    expect((await a.call("PATCH", `/use-cases/${ids.useCase}`, { title: "Taken" })).status).toBe(404);
    const ours = (await a.call("POST", "/use-cases", { title: "Ours to change" })).body.id;
    for (const ref of [{ systemIds: [ids.system] }, { artifactIds: [ids.artifact] }, { teamId: ids.team }]) {
      expect((await a.call("PATCH", `/use-cases/${ours}`, ref)).status).toBe(400);
    }
  },
  "DELETE /use-cases/:id": async () => {
    expect((await a.call("DELETE", `/use-cases/${ids.useCase}`)).status).toBe(404);
    expect((await b.call("GET", `/use-cases/${ids.useCase}`)).body.title).toBe("Secret B use");
  },
  "POST /use-cases/:id/review": async () => {
    const input = { decision: "approve", version: 1 };
    expect((await a.call("POST", `/use-cases/${ids.useCase}/review`, input)).status).toBe(404);
  },
  "GET /artifacts": async () => {
    expect((await b.call("GET", "/artifacts")).body).toHaveLength(1);
    await seesNothing("/artifacts");
  },
  "POST /artifacts": async () => {
    const ours = (await a.call("POST", "/systems", { name: "Our platform" })).body.id;
    await staysHome("/artifacts", { systemId: ours, name: "Our flow" });
    expect((await a.call("POST", "/artifacts", { systemId: ids.system, name: "X" })).status).toBe(400);
    expect((await a.call("POST", "/artifacts", { systemId: ours, name: "X", ownerId: ids.person })).status).toBe(400);
    const taken = await a.call("POST", "/apps", { name: "X", riskTier: "team", artifactId: ids.artifact });
    expect(taken.status).toBe(400);
  },
  "GET /artifacts/:id": async () => {
    expect((await b.call("GET", `/artifacts/${ids.artifact}`)).body.name).toBe("Secret B flow");
    expect((await a.call("GET", `/artifacts/${ids.artifact}`)).status).toBe(404);
  },
  "PATCH /artifacts/:id": async () => {
    expect((await a.call("PATCH", `/artifacts/${ids.artifact}`, { name: "Taken" })).status).toBe(404);
    const ours = (await a.call("GET", "/artifacts")).body[0].id;
    for (const ref of [{ systemId: ids.system }, { ownerId: ids.person }]) {
      expect((await a.call("PATCH", `/artifacts/${ours}`, ref)).status).toBe(400);
    }
  },
  "DELETE /artifacts/:id": async () => {
    expect((await a.call("DELETE", `/artifacts/${ids.artifact}`)).status).toBe(404);
    expect((await b.call("GET", `/artifacts/${ids.artifact}`)).body.name).toBe("Secret B flow");
  },
  "POST /artifacts/:id/review": async () => {
    const input = { decision: "decline", version: 1, note: "x" };
    expect((await a.call("POST", `/artifacts/${ids.artifact}/review`, input)).status).toBe(404);
  },
  "GET /submissions": async () => {
    const { organizationId } = { organizationId: b.id };
    const row = { organizationId, title: "Secret B idea", reviewStatus: "pending", submittedBy: "x" } as const;
    const [made] = await ownerDb.insert(schema.useCase).values(row).returning();
    expect((await b.call("GET", "/submissions")).body).toHaveLength(1);
    await seesNothing("/submissions");
    await ownerDb.delete(schema.useCase).where(eq(schema.useCase.id, made?.id ?? ""));
  },
  "GET /ai/tools": async () => {
    expect((await b.call("GET", "/ai/tools")).body.tools).toHaveLength(1);
    expect((await a.call("GET", "/ai/tools")).body).toMatchObject({ tools: [], summary: { openRequests: 0 } });
  },
  "GET /systems/:id/ai": async () => {
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.profile.notes).toBe("Secret B notes");
    expect((await a.call("GET", `/systems/${ids.system}/ai`)).status).toBe(404);
  },
  "PUT /systems/:id/ai": async () => {
    expect((await a.call("PUT", `/systems/${ids.system}/ai`, { notes: "Taken" })).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.profile.notes).toBe("Secret B notes");
  },
  "DELETE /systems/:id/ai": async () => {
    expect((await a.call("DELETE", `/systems/${ids.system}/ai`)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.profile).not.toBeNull();
  },
  "POST /systems/:id/ai/capabilities": async () => {
    expect((await a.call("POST", `/systems/${ids.system}/ai/capabilities`, { name: "X" })).status).toBe(404);
  },
  "PATCH /systems/:id/ai/capabilities/:capabilityId": async () => {
    for (const system of [ids.system, await ourTool()]) {
      const path = `/systems/${system}/ai/capabilities/${ids.capability}`;
      expect((await a.call("PATCH", path, { ruling: "prohibited" })).status).toBe(404);
    }
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.capabilities).toMatchObject([
      { ruling: "approved" },
    ]);
  },
  "DELETE /systems/:id/ai/capabilities/:capabilityId": async () => {
    for (const system of [ids.system, await ourTool()]) {
      expect((await a.call("DELETE", `/systems/${system}/ai/capabilities/${ids.capability}`)).status).toBe(404);
    }
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.capabilities).toHaveLength(1);
  },
  "POST /systems/:id/ai/usage": async () => {
    const usage = { day: "2026-11-01", activeUsers: 1 };
    expect((await a.call("POST", `/systems/${ids.system}/ai/usage`, usage)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.usage).toMatchObject([{ activeUsers: 5 }]);
  },
  "DELETE /systems/:id/ai/usage/:usageId": async () => {
    for (const system of [ids.system, await ourTool()]) {
      expect((await a.call("DELETE", `/systems/${system}/ai/usage/${ids.usage}`)).status).toBe(404);
    }
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.usage).toHaveLength(1);
  },
  "PUT /systems/:id/ai/rollouts/:teamId": async () => {
    const set = (system: string | undefined, team: string | undefined) =>
      a.call("PUT", `/systems/${system}/ai/rollouts/${team}`, { status: "adopted" });
    const ourTeam = (await a.call("POST", "/teams", { name: "Our rollout team" })).body.id;
    expect((await set(await ourTool(), ids.team)).status).toBe(404);
    expect((await set(ids.system, ourTeam)).status).toBe(404);
    expect((await b.call("GET", `/systems/${ids.system}/ai`)).body.rollouts).toMatchObject([{ status: "not_started" }]);
  },
  "GET /ai/requests": async () => {
    expect((await b.call("GET", "/ai/requests")).body).toHaveLength(1);
    await seesNothing("/ai/requests");
  },
  "POST /ai/requests": async () => {
    await staysHome("/ai/requests", tool);
    for (const ref of [{ systemId: ids.system }, { teamId: ids.team }]) {
      expect((await a.call("POST", "/ai/requests", { ...tool, ...ref })).status).toBe(400);
    }
  },
  "GET /ai/requests/:id": async () => {
    expect((await b.call("GET", `/ai/requests/${ids.aiRequest}`)).body.title).toBe("Secret B tool");
    expect((await a.call("GET", `/ai/requests/${ids.aiRequest}`)).status).toBe(404);
  },
  "PATCH /ai/requests/:id": async () => {
    expect((await a.call("PATCH", `/ai/requests/${ids.aiRequest}`, { ...tool, version: 1 })).status).toBe(404);
  },
  "POST /ai/requests/:id/decision": async () => {
    const input = { decision: "approve", version: 1 };
    expect((await a.call("POST", `/ai/requests/${ids.aiRequest}/decision`, input)).status).toBe(404);
    expect((await b.call("GET", `/ai/requests/${ids.aiRequest}`)).body.status).toBe("in_review");
  },
  "POST /ai/requests/:id/comments": async () => {
    expect((await a.call("POST", `/ai/requests/${ids.aiRequest}/comments`, { comment: "x" })).status).toBe(404);
    expect((await b.call("GET", `/ai/requests/${ids.aiRequest}`)).body.events).toHaveLength(1);
  },
  "POST /ai/requests/:id/withdraw": async () => {
    expect((await a.call("POST", `/ai/requests/${ids.aiRequest}/withdraw`, { version: 1 })).status).toBe(404);
  },
  "GET /ai/council": async () => {
    expect((await b.call("GET", "/ai/council")).body).toHaveLength(1);
    await seesNothing("/ai/council");
  },
  "POST /ai/council/stages": async () => {
    const theirs = { name: "X", memberIds: [ids.member] };
    expect((await a.call("POST", "/ai/council/stages", theirs)).status).toBe(400);
    expect((await a.call("POST", "/ai/council/stages", { name: "Ours" })).status).toBe(201);
    expect((await b.call("GET", "/ai/council")).body).toHaveLength(1);
  },
  "PATCH /ai/council/stages/:id": async () => {
    expect((await a.call("PATCH", `/ai/council/stages/${ids.stage}`, { name: "Taken" })).status).toBe(404);
    const ours = (await a.call("GET", "/ai/council")).body[0].id;
    const borrowed = { memberIds: [ids.member] };
    expect((await a.call("PATCH", `/ai/council/stages/${ours}`, borrowed)).status).toBe(400);
  },
  "PUT /ai/council/order": async () => {
    expect((await a.call("PUT", "/ai/council/order", { ids: [ids.stage] })).status).toBe(409);
  },
  "DELETE /ai/council/stages/:id": async () => {
    expect((await a.call("DELETE", `/ai/council/stages/${ids.stage}`)).status).toBe(404);
    expect((await b.call("GET", "/ai/council")).body[0].members).toHaveLength(1);
  },
  "GET /incidents": async () => {
    expect((await b.call("GET", "/incidents")).body).toHaveLength(1);
    await seesNothing("/incidents");
  },
  "POST /incidents": async () => {
    await staysHome("/incidents", { title: "Ours" });
    expect((await a.call("POST", "/incidents", { title: "X", vendorId: ids.vendor })).status).toBe(400);
  },
  "GET /incidents/:id": async () => {
    expect((await b.call("GET", `/incidents/${ids.incident}`)).body.impacts).toHaveLength(1);
    expect((await a.call("GET", `/incidents/${ids.incident}`)).status).toBe(404);
  },
  "PATCH /incidents/:id": async () => {
    expect((await a.call("PATCH", `/incidents/${ids.incident}`, { title: "Taken" })).status).toBe(404);
    const ours = (await a.call("GET", "/incidents")).body[0].id;
    expect((await a.call("PATCH", `/incidents/${ours}`, { vendorId: ids.vendor })).status).toBe(400);
  },
  "DELETE /incidents/:id": async () => {
    expect((await a.call("DELETE", `/incidents/${ids.incident}`)).status).toBe(404);
    expect((await b.call("GET", "/incidents")).body).toHaveLength(1);
  },
  "PUT /incidents/:id/impacts/:systemId": async () => {
    const [incident, system] = [
      (await a.call("GET", "/incidents")).body[0].id,
      (await a.call("POST", "/systems", { name: "Our other platform" })).body.id,
    ];
    const set = (i: string | undefined, s: string | undefined) =>
      a.call("PUT", `/incidents/${i}/impacts/${s}`, { impact: "affected" });
    expect((await set(incident, system)).status).toBe(200);
    expect((await set(ids.incident, system)).status).toBe(404);
    expect((await set(incident, ids.system)).status).toBe(404);
    expect((await b.call("GET", `/incidents/${ids.incident}`)).body.impacts).toMatchObject([{ impact: "unknown" }]);
  },
  "DELETE /incidents/:id/impacts/:systemId": async () => {
    expect((await a.call("DELETE", `/incidents/${ids.incident}/impacts/${ids.system}`)).status).toBe(404);
    expect((await b.call("GET", `/incidents/${ids.incident}`)).body.impacts).toHaveLength(1);
  },
  "POST /repo-inspections": async () => {
    // B's connection opens this private repository. A can't use it, or what B already read.
    const res = await a.call("POST", "/repo-inspections", { repo: "ridgeline/invoice-matcher" });
    expect(res.status).toBe(400);
    const taken = await a.call("POST", "/apps", { name: "X", riskTier: "team", inspectionId: ids.inspection });
    expect(taken.status).toBe(400);
  },
  "GET /connections": async () => expect((await a.call("GET", "/connections")).body.connections).toEqual([]),
  "POST /connections/github": async () => {
    const { url } = (await a.call("POST", "/connections/github", { installed: false })).body;
    const state = new URL(url).searchParams.get("state") ?? "";
    expect(JSON.parse(Buffer.from(state.split(".")[0] ?? "", "base64url").toString()).organizationId).toBe(a.id);
  },
  "GET /connections/:id/repositories": async () => {
    const before = github.requests.length;
    expect((await a.call("GET", `/connections/${ids.connection}/repositories`)).status).toBe(404);
    expect(github.requests.length).toBe(before);
  },
  "DELETE /connections/:id": async () =>
    expect((await a.call("DELETE", `/connections/${ids.connection}`)).status).toBe(404),
  "POST /people": () => staysHome("/people", { name: "A person" }),
  "POST /teams": () => staysHome("/teams", { name: "A team" }),
  "POST /invitations": () => staysHome("/invitations", { email: uniqueEmail(), role: "member" }),
  "PATCH /members/:id": async () =>
    expect((await a.call("PATCH", `/members/${ids.member}`, { role: "member" })).status).toBe(404),
  "GET /members/:id/apps": async () => expect((await a.call("GET", `/members/${ids.member}/apps`)).status).toBe(404),
  "DELETE /members/:id": async () => {
    expect((await a.call("DELETE", `/members/${ids.member}`)).status).toBe(404);
    // Nor can someone's own apps go to a person in another organization.
    const { body: mine } = await a.call("POST", "/apps", { name: "Ours", riskTier: "team" });
    const { body: theirs } = await b.call("GET", "/people");
    const leaving = await join(a.id, "member");
    const { body: members } = await a.call("GET", "/members");
    const { body: people } = await a.call("GET", "/people");
    const idIn = (list: { id: string; email: string }[]) => list.find((p) => p.email === leaving.email)?.id;
    await a.call("PATCH", `/apps/${mine.id}`, { ownerId: idIn(people) });
    for (const owners of [[{ appId: mine.id, ownerId: theirs[0].id }], [{ appId: ids.app, ownerId: people[0].id }]]) {
      const { status } = await a.call("DELETE", `/members/${idIn(members)}`, { owners });
      expect([400, 409]).toContain(status);
    }
  },
  "POST /apps/:id/confirm": async () => expect((await a.call("POST", `/apps/${ids.app}/confirm`)).status).toBe(404),
  "DELETE /members/:id/two-step": async () => {
    expect((await a.call("DELETE", `/members/${ids.member}/two-step`)).status).toBe(404);
    expect((await b.call("GET", "/members")).body[0].twoStep).toBe(true);
  },
  "GET /tokens": () => seesNothing("/tokens"),
  "POST /tokens": () => staysHome("/tokens", { name: "Ours" }),
  "DELETE /tokens/:id": async () => {
    expect((await a.call("DELETE", `/tokens/${ids.token}`)).status).toBe(404);
    expect((await b.call("GET", "/tokens")).body).toHaveLength(1);
  },
  "DELETE /invitations/:id": async () =>
    expect((await a.call("DELETE", `/invitations/${ids.invitation}`)).status).toBe(404),
  "GET /export/:dataset": async () => {
    for (const dataset of ["systems", "people", "vendors", "ai-inventory"]) {
      expect(await (await b.raw(`/export/${dataset}`)).text()).toContain("Secret B");
      const ours = await a.raw(`/export/${dataset}`);
      expect(ours.status).toBe(200);
      expect(await ours.text()).not.toContain("Secret B");
    }
  },
  "POST /import/:dataset": async () => {
    const before = await Promise.all(
      ["/systems", "/people", "/vendors", "/ai/tools"].map((path) => b.call("GET", path)),
    );
    // The same names as B's, which are new here and never reach B's records.
    const files = {
      systems: "Name,Vendor,Category,Owners\nSecret B system,Secret B vendor,Taken,Secret B person",
      people: "Name,Job title,Team\nSecret B person,Taken,Secret B team",
      vendors: "Name,Notes\nSecret B vendor,Taken",
      "ai-inventory": "System,Notes\nSecret B system,Taken",
    };
    for (const [dataset, csv] of Object.entries(files)) {
      const input = { csv, apply: true };
      const theirs = await a.call("POST", `/import/${dataset}`, input, { "palouse-organization": b.id });
      expect(theirs.status).toBe(403);
      expect((await a.call("POST", `/import/${dataset}`, { csv })).body.rows[0].error).toBeNull();
      expect((await a.call("POST", `/import/${dataset}`, input)).body.applied).toBe(true);
    }
    const after = await Promise.all(
      ["/systems", "/people", "/vendors", "/ai/tools"].map((path) => b.call("GET", path)),
    );
    expect(after.map((r) => r.body)).toEqual(before.map((r) => r.body));
  },
  "GET /integrations": async () => {
    await ownerDb
      .insert(schema.identityConnection)
      .values({ organizationId: b.id, provider: "entra", tenantId: TENANT });
    expect((await b.call("GET", "/integrations")).body.entra.connection.tenantId).toBe(TENANT);
    expect((await a.call("GET", "/integrations")).body.entra.connection).toBeNull();
  },
  "POST /integrations/entra/connect": async () => {
    const { url } = (await a.call("POST", "/integrations/entra/connect")).body;
    const state = new URL(url).searchParams.get("state") ?? "";
    expect(JSON.parse(Buffer.from(state.split(".")[0] ?? "", "base64url").toString()).organizationId).toBe(a.id);
  },
  "GET /integrations/entra/apps": async () => {
    expect((await b.call("GET", "/integrations/entra/apps")).body.length).toBeGreaterThan(0);
    const before = microsoft.requests.length;
    expect((await a.call("GET", "/integrations/entra/apps")).status).toBe(409);
    expect(microsoft.requests.length).toBe(before);
  },
  "DELETE /integrations/entra": async () => {
    expect((await a.call("DELETE", "/integrations/entra")).status).toBe(404);
    expect((await b.call("GET", "/integrations")).body.entra.connection).not.toBeNull();
    expect((await b.call("DELETE", "/integrations/entra")).status).toBe(204);
  },
  "GET /connected-agents": () => seesNothing("/connected-agents"),
  "DELETE /connected-agents/:id": async () => {
    expect((await a.call("DELETE", `/connected-agents/${ids.agent}`)).status).toBe(404);
    expect((await b.call("GET", "/connected-agents")).body).toHaveLength(1);
  },
  "GET /getting-started": async () => {
    const { id } = await newOrganization("Empty");
    const { call } = await join(id, "admin");
    await useSystems(call);
    expect((await call("GET", "/getting-started")).body).toEqual({
      show: true,
      steps: { systems: false, owners: false, team: false },
      withoutOwner: 0,
    });
    expect((await b.call("GET", "/getting-started")).body.steps.systems).toBe(true);
  },
  "POST /getting-started/dismiss": async () => {
    expect((await a.call("POST", "/getting-started/dismiss")).status).toBe(204);
    const dismissed = async (organizationId: string) => {
      const { organizationSettings: settings } = schema;
      const [row] = await ownerDb.select().from(settings).where(eq(settings.organizationId, organizationId));
      return row?.checklistDismissedAt;
    };
    expect([await dismissed(a.id), await dismissed(b.id)]).toEqual([expect.any(Date), null]);
  },
};
/** Routes that aren't inside one organization. sign-in, sign-up, github, entra and mcp-oauth.test.ts cover them. */
const outside = [
  "GET /connections/github/callback",
  "GET /integrations/entra/callback",
  "GET /me",
  "POST /me/two-step",
  "POST /me/two-step-skip",
  "POST /invitations/preview",
  "POST /invitations/accept",
  "GET /sign-up",
  "POST /sign-up",
  "POST /sign-up/preview",
  "POST /sign-up/complete",
  "POST /sign-up/ask",
  "POST /connected-agents/asking",
  "POST /connected-agents/answer",
  // Signed by GitHub, with nobody signed in. See github-hook.test.ts.
  "POST /hooks/github",
  "GET /policy/schema.json",
];

/** One of A's own systems, on its list of AI tools. */
async function ourTool(): Promise<string> {
  const name = "Our AI tool";
  await a.call("POST", "/systems", { name });
  const { id } = (await a.call("GET", "/systems")).body.find((s: { name: string }) => s.name === name);
  await a.call("PUT", `/systems/${id}/ai`, {});
  return id;
}
async function seesNothing(path: string) {
  const res = await a.call("GET", path);
  expect(res.status).toBe(200);
  expect(JSON.stringify(res.body)).not.toContain("Secret B");
}
async function staysHome(path: string, json: unknown) {
  const count = async () => (await b.call("GET", path)).body.length;
  const before = await count();
  expect((await a.call("POST", path, json)).status).toBe(201);
  expect(await count()).toBe(before);
}

describe("one organization can't reach another's data", () => {
  it.each(Object.entries(cases))("%s", (_, run) => run());

  it("has a case for every route", () => {
    const routes = server.routes
      .filter((r) => r.path.startsWith("/api/v1/") && r.method !== "ALL")
      .map((r) => `${r.method} ${r.path.replace("/api/v1", "")}`);
    expect([...new Set(routes)].sort()).toEqual([...Object.keys(cases), ...outside].sort());
  });

  it("refuses an organization the person isn't in", async () => {
    const res = await a.call("GET", "/apps", undefined, { "palouse-organization": b.id });
    expect(res.status).toBe(403);
  });
});

describe("the database enforces it without the app's help", () => {
  it("protects every table that has an organization", async () => {
    const tables = await ownerDb.execute<{ name: string; forced: boolean; policies: number }>(sql`
      select c.relname as name, c.relrowsecurity and c.relforcerowsecurity as forced,
        (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and (c.relname = 'organization' or exists (
        select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped))`);
    expect(tables.length).toBeGreaterThanOrEqual(8);
    expect(tables.filter((t) => !t.forced || t.policies === 0)).toEqual([]);
  });

  it("lists the tables that have no organization, so a new one is a deliberate choice", async () => {
    const tables = await ownerDb.execute<{ name: string }>(sql`
      select t.table_name as name from information_schema.tables t
      where t.table_schema = 'public' and t.table_type = 'BASE TABLE' and not exists (
        select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = 'organization_id')`);
    expect(tables.map((t) => t.name).sort()).toEqual([
      "account",
      "attempt",
      "jwks",
      "oauth_access_token",
      "oauth_client",
      "oauth_client_assertion",
      "oauth_client_resource",
      "oauth_consent",
      "oauth_refresh_token",
      "oauth_resource",
      "organization",
      "security_event",
      "session",
      "two_factor",
      "user",
      "verification",
    ]);
  });

  it("returns only the current tenant for a query with no filter, and nothing with no tenant", async () => {
    const rows = await withScope(db, { organizationId: a.id }, (tx) => tx.select().from(schema.person));
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.organizationId))).toEqual(new Set([a.id]));
    expect(await db.select().from(schema.person)).toEqual([]);
  });

  it("doesn't carry a tenant over to the next user of a connection", async () => {
    await Promise.all(
      Array.from({ length: 20 }, () => withScope(db, { organizationId: a.id }, (tx) => tx.select().from(schema.app))),
    );
    const counts = await Promise.all(Array.from({ length: 20 }, () => db.select().from(schema.app)));
    expect(counts.flat()).toEqual([]);
  });

  it("lets the scan queue see that work is waiting, and nothing else", async () => {
    await withScope(db, { worker: true }, async (tx) => {
      const waiting = await tx.select({ id: schema.scan.id }).from(schema.scan);
      expect(waiting.map((s) => s.id)).toContain(ids.scan);
      expect(await tx.select().from(schema.finding)).toEqual([]);
      expect(await tx.select().from(schema.app)).toEqual([]);
      expect(await tx.update(schema.scan).set({ status: "failed" }).returning()).toEqual([]);
    });
    expect(await db.select().from(schema.scan)).toEqual([]);
  });

  it("lets the job queue see that work is waiting, and change only its own", async () => {
    const add = (organizationId: string) =>
      withScope(db, { organizationId }, (tx) => addJob(tx, { organizationId, type: "secret-b" }));
    await add(b.id);
    await addScheduled(db, "palouse-own", new Date());
    const typesIn = (tx: Tx) => tx.select({ type: schema.job.type }).from(schema.job);
    await withScope(db, { worker: true }, async (tx) => {
      const waiting = (await typesIn(tx)).map((j) => j.type);
      expect(waiting).toEqual(expect.arrayContaining(["secret-b", "palouse-own"]));
      const changed = await tx.update(schema.job).set({ attempts: 9 }).returning();
      expect(changed.every((j) => j.organizationId === null)).toBe(true);
      expect(await tx.select().from(schema.app)).toEqual([]);
    });
    await withScope(db, { organizationId: a.id }, async (tx) => {
      // Its apps have jobs of their own.
      const seen = await tx.select({ organizationId: schema.job.organizationId }).from(schema.job);
      expect(seen.every((j) => j.organizationId === a.id)).toBe(true);
    });
    expect(await typesIn(db as unknown as Tx)).toEqual([]);
    await expect(
      withScope(db, { organizationId: a.id }, (tx) => addJob(tx, { organizationId: b.id, type: "x" })),
    ).rejects.toThrow();
    await expect(
      withScope(db, { organizationId: a.id }, (tx) => addJob(tx, { organizationId: null, type: "x" })),
    ).rejects.toThrow();
  });

  it("shows someone signing up their own company, and nothing in it", async () => {
    const domain = `secret-${a.id}.test`;
    await ownerDb.update(schema.organization).set({ domain }).where(eq(schema.organization.id, b.id));
    await withScope(db, { domain }, async (tx) => {
      expect((await tx.select().from(schema.organization)).map((o) => o.id)).toEqual([b.id]);
      expect(await tx.select().from(schema.app)).toEqual([]);
      expect(await tx.select().from(schema.member)).toEqual([]);
      expect(await tx.update(schema.organization).set({ name: "Taken" }).returning()).toEqual([]);
    });
    await withScope(db, { domain: "nobody.test" }, async (tx) =>
      expect(await tx.select().from(schema.organization)).toEqual([]),
    );
  });

  it("refuses writes into another tenant", async () => {
    await expect(
      withScope(db, { organizationId: a.id }, (tx) =>
        tx.insert(schema.team).values({ organizationId: b.id, name: "Planted" }),
      ),
    ).rejects.toThrow();
    await expect(
      withScope(db, { organizationId: a.id }, (tx) => tx.update(schema.person).set({ organizationId: b.id })),
    ).rejects.toThrow();
  });

  it("shows people the modules of their own organizations before one is chosen, and no others", async () => {
    const [who] = await ownerDb.select().from(schema.member).where(eq(schema.member.organizationId, a.id));
    const rows = await withScope(db, { userId: who?.userId ?? "" }, (tx) =>
      tx.select().from(schema.organizationSettings),
    );
    const theirs = {
      organizationId: a.id,
      modules: ["systems", "services", "vendors", "use_cases", "artifacts", "incidents", "ai"],
    };
    expect(rows).toEqual([
      {
        ...theirs,
        checklistDismissedAt: expect.any(Date),
        selfApproval: false,
        baseImages: [],
        aiReviewPushes: false,
        reviewDays: null,
      },
    ]);
    expect(await db.select().from(schema.organizationSettings)).toEqual([]);
  });

  it("refuses a system, logo, update or vendor link that belongs to another tenant, even from the owner", async () => {
    const theirs = { organizationId: a.id, systemId: ids.system ?? "" };
    const update = { ...theirs, status: "outage", message: "x", userId: "x" } as const;
    await expect(ownerDb.insert(schema.systemUpdate).values(update)).rejects.toThrow();
    const logo = { ...theirs, contentType: "image/png", image: Buffer.from("x") };
    await expect(ownerDb.insert(schema.systemLogo).values(logo)).rejects.toThrow();
    const borrowed = { organizationId: a.id, name: "x", nameKey: "x", vendorId: ids.vendor ?? "" };
    await expect(ownerDb.insert(schema.system).values(borrowed)).rejects.toThrow();
  });

  it("refuses a link from a use case, artifact or incident to another tenant's row, even from the owner", async () => {
    const [mine] = await ownerDb.select().from(schema.useCase).where(eq(schema.useCase.organizationId, a.id));
    const link = { organizationId: a.id, useCaseId: mine?.id ?? "" };
    await expect(
      ownerDb.insert(schema.useCaseSystem).values({ ...link, systemId: ids.system ?? "" }),
    ).rejects.toThrow();
    await expect(
      ownerDb.insert(schema.useCaseArtifact).values({ ...link, artifactId: ids.artifact ?? "" }),
    ).rejects.toThrow();
    const [incident] = await ownerDb.select().from(schema.incident).where(eq(schema.incident.organizationId, a.id));
    const impact = { organizationId: a.id, incidentId: incident?.id ?? "", systemId: ids.system ?? "" };
    await expect(ownerDb.insert(schema.incidentImpact).values(impact)).rejects.toThrow();
    for (const table of [schema.useCase, schema.artifact, schema.incident, schema.incidentImpact]) {
      expect(await db.select().from(table)).toEqual([]);
    }
  });

  it("shows the app no vendor, update, logo or icon without its organization", async () => {
    for (const table of [schema.vendor, schema.systemUpdate, schema.systemLogo, schema.siteIcon]) {
      expect(await db.select().from(table)).toEqual([]);
      const seen = await withScope(db, { organizationId: a.id }, (tx) => tx.select().from(table));
      expect(seen.filter((row) => row.organizationId !== a.id)).toEqual([]);
    }
  });

  it("refuses a reference to another tenant's row, even from the owner", async () => {
    await expect(
      ownerDb
        .insert(schema.systemOwner)
        .values({ organizationId: b.id, systemId: ids.system ?? "", personId: randomUUID(), kind: "business" }),
    ).rejects.toThrow();
    const [ours] = await ownerDb.select().from(schema.person).where(eq(schema.person.organizationId, a.id));
    await expect(
      ownerDb
        .insert(schema.systemOwner)
        .values({ organizationId: b.id, systemId: ids.system ?? "", personId: ours?.id ?? "", kind: "business" }),
    ).rejects.toThrow();
    await expect(
      ownerDb
        .insert(schema.app)
        .values({ organizationId: a.id, name: "x", slug: "x", sourceKind: "url", riskTier: "team", teamId: ids.team }),
    ).rejects.toThrow();
  });

  it("won't let the app change published rules, or what they said about an app", async () => {
    const rules = policySchema.parse(DEFAULT_POLICY);
    const own = { organizationId: a.id, version: 7, yaml: "", rules, publishedBy: "x", publishedAt: new Date() };
    await withScope(db, { organizationId: a.id }, (tx) => tx.insert(schema.policyVersion).values(own));
    type Run = Parameters<Parameters<typeof db.transaction>[0]>[0];
    const tamper = [
      (tx: Run) => tx.update(schema.policyVersion).set({ yaml: "changed" }),
      (tx: Run) => tx.delete(schema.policyVersion),
      (tx: Run) => tx.update(schema.policyEvaluation).set({ outcome: "passed" }),
      (tx: Run) => tx.delete(schema.policyEvaluation),
    ];
    for (const attempt of tamper) {
      await expect(withScope(db, { organizationId: a.id }, async (tx) => void (await attempt(tx)))).rejects.toThrow();
    }
  });

  it("won't let the app change or delete audit events, or skip row-level security", async () => {
    const tamper = [
      (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
        tx.update(schema.auditEvent).set({ actorName: "Nobody" }).where(eq(schema.auditEvent.organizationId, a.id)),
      (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => tx.delete(schema.auditEvent),
      (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => tx.execute(sql`truncate audit_event`),
      (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
        tx.execute(sql`alter table app disable row level security`),
    ];
    for (const attempt of tamper) {
      await expect(withScope(db, { organizationId: a.id }, async (tx) => void (await attempt(tx)))).rejects.toThrow();
    }
  });
});
