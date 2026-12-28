import { deleteExpired } from "@palouse/core";
import { schema } from "@palouse/db";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agentFor, client, db, invite, join, newOrganization, ownerDb, uniqueEmail } from "./helpers.ts";

const has = async (email: string) =>
  (await ownerDb.select().from(schema.user).where(eq(schema.user.email, email))).length > 0;
const stored = async (id: string) =>
  (await ownerDb.select().from(schema.organization).where(eq(schema.organization.id, id)))[0];
const monthsAgo = (id: string, months: number) =>
  ownerDb.execute(
    sql`update organization set deleted_at = now() - make_interval(months => ${months}) - interval '1 day' where id = ${id}`,
  );

const MODULES = {
  systems: true,
  services: true,
  vendors: true,
  use_cases: true,
  artifacts: true,
  incidents: true,
  ai: true,
};

describe("organization settings", () => {
  it("are for admins, and changes are recorded", async () => {
    const { id } = await newOrganization("Old name");
    const [admin, reviewer, member] = [await join(id, "admin"), await join(id, "reviewer"), await join(id, "member")];
    for (const { call } of [reviewer, member]) {
      expect((await call("PATCH", "/organization", { name: "Mine" })).status).toBe(403);
      expect((await call("DELETE", "/organization", { name: "Old name" })).status).toBe(403);
    }
    expect((await admin.call("PATCH", "/organization", { name: "  " })).status).toBe(400);
    expect((await admin.call("PATCH", "/organization", { name: "New name" })).status).toBe(204);
    expect((await member.call("GET", "/me")).body.organizations[0].name).toBe("New name");
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({
      action: "organization.renamed",
      before: { name: "Old name" },
      after: { name: "New name" },
    });
  });
});

describe("deleting an organization", () => {
  it("needs its exact name, then closes it to everyone and leaves other organizations alone", async () => {
    const [gone, kept] = [await newOrganization("Gone"), await newOrganization("Kept")];
    const admin = await join(gone.id, "admin");
    const both = await join(gone.id, "member");
    expect(
      (await both.call("POST", "/invitations/accept", { token: await invite(kept.id, both.email, "member") })).status,
    ).toBe(200);
    const app = (await admin.call("POST", "/apps", { name: "App", riskTier: "team" })).body.id;
    await ownerDb.insert(schema.scan).values({
      organizationId: gone.id,
      appId: app,
      status: "running",
      trigger: "manual",
      attempts: 1,
      leaseUntil: new Date(Date.now() + 600_000),
      repoId: "1",
      fullName: "a/b",
      branch: "main",
      folder: "",
    });
    await ownerDb.insert(schema.sourceConnection).values({
      organizationId: gone.id,
      provider: "github",
      installationId: "99001",
      accountLogin: "gone",
      accountType: "Organization",
    });
    const tenant = { organizationId: gone.id, provider: "entra", tenantId: "t" } as const;
    await ownerDb.insert(schema.identityConnection).values(tenant);
    const waiting = await invite(gone.id, uniqueEmail(), "admin");

    expect((await admin.call("DELETE", "/organization", { name: "gone" })).status).toBe(400);
    expect((await admin.call("DELETE", "/organization", { name: "Gone" })).status).toBe(204);

    expect((await admin.call("GET", "/me")).body.organizations).toEqual([]);
    expect((await admin.call("GET", "/apps")).status).toBe(403);
    expect((await both.call("GET", "/apps")).status).toBe(403);
    expect((await client(both.cookie, kept.id)("GET", "/apps")).status).toBe(200);
    expect((await client()("POST", "/invitations/preview", { token: waiting })).status).toBe(404);
    const [scan] = await ownerDb.select().from(schema.scan).where(eq(schema.scan.organizationId, gone.id));
    expect(scan?.status).toBe("failed");
    for (const table of [schema.sourceConnection, schema.identityConnection]) {
      expect(await ownerDb.select().from(table).where(eq(table.organizationId, gone.id))).toEqual([]);
    }
    const log = await ownerDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.organizationId, gone.id));
    expect(log.map((e) => e.action)).toContain("organization.deleted");
  });

  it("erases everything six months later, with accounts that belonged to nothing else", async () => {
    const [gone, kept] = [await newOrganization("Erase me"), await newOrganization("Stays")];
    const admin = await join(gone.id, "admin");
    const both = await join(gone.id, "member");
    await both.call("POST", "/invitations/accept", { token: await invite(kept.id, both.email, "member") });
    const owner = (await admin.call("POST", "/people", { name: "Owner" })).body.id;
    const team = (await admin.call("POST", "/teams", { name: "Team" })).body.id;
    const systems = [{ name: "NetSuite", classification: "internal" }];
    const made = await admin.call("POST", "/apps", {
      name: "App",
      riskTier: "team",
      ownerId: owner,
      teamId: team,
      systems,
    });
    const [app, system] = [made.body.id, made.body.systems[0].id];
    await admin.call("PATCH", "/organization", { modules: MODULES });
    await admin.call("PATCH", `/people/${owner}`, { title: "Controller", teamId: team });
    await admin.call("PATCH", `/systems/${system}`, { supportTeamId: team, vendorName: "Oracle" });
    await admin.call("POST", `/systems/${system}/owners`, { personId: owner, kind: "business" });
    await admin.call("POST", `/systems/${system}/updates`, { status: "outage", message: "Down" });
    await ownerDb
      .insert(schema.systemLogo)
      .values({ organizationId: gone.id, systemId: system, contentType: "image/png", image: Buffer.from("x") });
    await ownerDb.insert(schema.siteIcon).values({ organizationId: gone.id, domain: "netsuite.com" });
    await agentFor(gone.id, "Helper");
    await admin.call("POST", "/getting-started/dismiss");
    await ownerDb
      .insert(schema.identityConnection)
      .values({ organizationId: gone.id, provider: "entra", tenantId: "t" });
    const flow = { name: "Approvals", systemId: system, ownerId: owner };
    const artifact = (await admin.call("POST", "/artifacts", flow)).body.id;
    await admin.call("POST", "/apps", { name: "Approvals app", riskTier: "team", artifactId: artifact });
    const use = { title: "Invoices", teamId: team, systemIds: [system], artifactIds: [artifact] };
    await admin.call("POST", "/use-cases", use);
    await both.call("POST", "/use-cases", { title: "Expenses" });
    const { vendor } = (await admin.call("GET", `/systems/${system}`)).body;
    await admin.call("POST", "/incidents", { title: "Breach", vendorId: vendor.id });
    const seat = (await admin.call("GET", "/members")).body[0].id;
    await admin.call("POST", "/ai/council/stages", { name: "Security", memberIds: [seat] });
    const wish = { title: "Helper", capability: "Write", businessCase: "Faster", systemId: system, teamId: team };
    await admin.call("POST", "/ai/requests", wish);
    await admin.call("PUT", `/systems/${system}/ai`, {});
    await admin.call("POST", `/systems/${system}/ai/capabilities`, { name: "Write drafts" });
    await admin.call("POST", `/systems/${system}/ai/usage`, { day: "2026-11-01", activeUsers: 1 });
    await admin.call("PUT", `/systems/${system}/ai/rollouts/${team}`, { status: "adopted" });
    const ai = [
      schema.aiCouncilStage,
      schema.aiCouncilMember,
      schema.aiRequest,
      schema.aiRequestStep,
      schema.aiRequestEvent,
      schema.aiProfile,
      schema.aiCapability,
      schema.aiUsage,
      schema.aiRollout,
    ];
    const filled = [schema.vendor, schema.systemOwner, schema.systemUpdate, schema.systemLogo, schema.siteIcon];
    const newer = [
      schema.artifact,
      schema.useCaseSystem,
      schema.useCaseArtifact,
      schema.incident,
      schema.incidentImpact,
    ];
    for (const table of [
      ...filled,
      ...newer,
      ...ai,
      schema.agentConnection,
      schema.identityConnection,
      schema.organizationSettings,
    ]) {
      expect(await ownerDb.select().from(table).where(eq(table.organizationId, gone.id))).toHaveLength(1);
    }
    const base = { organizationId: gone.id, appId: app };
    const [scan] = await ownerDb
      .insert(schema.scan)
      .values({ ...base, status: "done", trigger: "manual", repoId: "1", fullName: "a/b", branch: "main", folder: "" })
      .returning();
    const [finding] = await ownerDb
      .insert(schema.finding)
      .values({
        ...base,
        fingerprint: "f",
        category: "code",
        severity: "high",
        confidence: "high",
        ruleId: "r",
        title: "t",
        message: "m",
        path: "a.ts",
        tools: ["opengrep"],
        state: "open",
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
        lastScanId: scan?.id ?? "",
      })
      .returning();
    await ownerDb.insert(schema.findingEvent).values({
      organizationId: gone.id,
      findingId: finding?.id ?? "",
      scanId: scan?.id ?? "",
      type: "opened",
      at: new Date(),
    });
    expect((await admin.call("DELETE", "/organization", { name: "Erase me" })).status).toBe(204);

    await monthsAgo(gone.id, 5);
    await deleteExpired(db);
    expect(await stored(gone.id)).toBeDefined();
    expect(await has(admin.email)).toBe(true);

    await monthsAgo(gone.id, 6);
    await deleteExpired(db);
    expect(await stored(gone.id)).toBeUndefined();
    const tables = await ownerDb.execute<{ name: string }>(sql`
      select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'organization_id'`);
    for (const { name } of tables) {
      const left = await ownerDb.execute(
        sql`select 1 from ${sql.identifier(name)} where organization_id = ${gone.id} limit 1`,
      );
      expect([name, left.length]).toEqual([name, 0]);
    }
    expect(await has(admin.email)).toBe(false);
    expect(await has(both.email)).toBe(true);
    expect(await stored(kept.id)).toBeDefined();
  });

  it("can't be hurried by the app", async () => {
    const { id } = await newOrganization("Not yet");
    await expect(
      db.transaction(async (tx) => void (await tx.delete(schema.organization).where(eq(schema.organization.id, id)))),
    ).rejects.toThrow();
  });
});
