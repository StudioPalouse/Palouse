import { matchApp } from "@palouse/core";
import { schema } from "@palouse/db";
import { createEntra } from "@palouse/ingest";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer } from "../src/app.ts";
import { config } from "../src/config.ts";
import { openConsent, openSignIn, sealConsent, sealSignIn } from "../src/entra-state.ts";
import { TENANT } from "./fake-microsoft.ts";
import { auth, type Client, db, githubClient, join, microsoft, newOrganization, ownerDb } from "./helpers.ts";

type Person = Awaited<ReturnType<typeof join>>;
const { identityConnection } = schema;
const OTHER = "99999999-8888-7777-6666-555555555555";
let org: { id: string };
let admin: Person;
let reviewer: Person;
let member: Person;
const CALLBACK = "/integrations/entra/callback";
const turn = (systems: boolean) => admin.call("PATCH", "/organization", { modules: { systems } });
const saved = () => ownerDb.select().from(identityConnection).where(eq(identityConnection.organizationId, org.id));
const save = () =>
  ownerDb.insert(identityConnection).values({ organizationId: org.id, provider: "entra", tenantId: TENANT });
beforeEach(async () => {
  org = await newOrganization();
  [admin, reviewer, member] = await Promise.all([
    join(org.id, "admin", "Ada"),
    join(org.id, "reviewer", "Ravi"),
    join(org.id, "member", "Mia"),
  ]);
  await turn(true);
});
afterEach(() => {
  Object.assign(microsoft.says, { claims: {}, down: false, refuses: false, next: undefined });
});

/** Goes where Microsoft sends the browser. */
const visit = async (url: string) =>
  (await fetch(url, { redirect: "manual" })).headers.get("location")?.replace(/^.*(?=\/integrations)/, "") ?? "";
const follow = async (call: Client, path: string) =>
  (await call("GET", path, undefined, { "palouse-organization": "" })).headers.get("location") ?? "";
/** Up to Microsoft's consent page and back, which ends at its sign-in page. */
async function consent(call = admin.call) {
  const { url } = (await call("POST", "/integrations/entra/connect")).body;
  return follow(call, await visit(url));
}
const how = (location: string) => location.replace(/^\/org-[^/]+\/import\?entra=/, "");

describe("connecting Entra", () => {
  it("saves the tenant only after its admin has signed in to it", async () => {
    const signIn = await consent();
    expect(new URL(signIn).pathname).toBe(`/${TENANT}/oauth2/v2.0/authorize`);
    // The tenant in the address connects nothing by itself.
    expect(await saved()).toEqual([]);
    expect(how(await follow(admin.call, await visit(signIn)))).toBe("connected");
    expect(await saved()).toMatchObject([{ provider: "entra", tenantId: TENANT, lastCheckedAt: null }]);
    const [entry] = (await admin.call("GET", "/audit")).body;
    expect(entry).toMatchObject({
      action: "connection.added",
      entityName: "Microsoft Entra ID",
      after: { provider: "entra" },
    });
    expect(JSON.stringify(entry)).not.toContain(TENANT);
  });

  it.each([
    ["another tenant", { tid: OTHER }],
    ["a guest or an ordinary user", { wids: ["b79fbf4d-3ef9-4689-8143-76b194e85509"] }],
    ["no roles", { wids: undefined }],
    ["a replayed token", { nonce: "other" }],
    ["another app's token", { aud: "someone-else" }],
    ["an expired token", { exp: 1 }],
    ["a token with no end", { exp: undefined }],
  ])("refuses %s", async (_, claims) => {
    microsoft.says.claims = claims;
    expect(how(await follow(admin.call, await visit(await consent())))).toBe("not-admin");
    expect(await saved()).toEqual([]);
  });

  it("stops when nothing was approved, or the tenant isn't one", async () => {
    const back = async (query: Record<string, string>) => {
      const { url } = (await admin.call("POST", "/integrations/entra/connect")).body;
      const state = new URL(url).searchParams.get("state") ?? "";
      return how(await follow(admin.call, `${CALLBACK}?${new URLSearchParams({ ...query, state })}`));
    };
    expect(await back({ error: "access_denied", error_description: "<b>x</b>" })).toBe("canceled");
    expect(await back({ admin_consent: "True" })).toBe("canceled");
    expect(await back({ admin_consent: "True", tenant: "../common" })).toBe("canceled");
    expect(await back({ admin_consent: "True", tenant: `${TENANT}/..` })).toBe("canceled");
    expect(await saved()).toEqual([]);
  });

  it("can only be finished by whoever started it, while they're still an admin", async () => {
    const other = await join(org.id, "admin", "Omar");
    const signIn = await consent();
    const back = await visit(signIn);
    expect(await follow(other.call, back)).toBe("/import?entra=expired");
    await ownerDb
      .update(schema.member)
      .set({ role: "member" })
      .where(eq(schema.member.userId, await idOf(admin)));
    expect(how(await follow(admin.call, back))).toBe("not-allowed");
    expect(await saved()).toEqual([]);
  });

  it("needs the module, and says so when Microsoft is down", async () => {
    const back = await visit(await consent());
    microsoft.says.down = true;
    expect(how(await follow(admin.call, back))).toBe("failed");
    microsoft.says.down = false;
    const again = await visit(await consent());
    await turn(false);
    expect(how(await follow(admin.call, again))).toBe("not-allowed");
    expect(await saved()).toEqual([]);
  });

  it("keeps the two steps apart, and refuses what's been changed or is too old", () => {
    const secret = "s".repeat(40);
    const consentState = { organizationId: "o", userId: "u" };
    const signInState = { ...consentState, tenantId: TENANT, nonce: "n" };
    expect(openConsent(sealConsent(consentState, secret), secret)).toEqual(consentState);
    expect(openSignIn(sealSignIn(signInState, secret), secret)).toEqual(signInState);
    expect(openSignIn(sealConsent(consentState, secret), secret)).toBeNull();
    expect(openConsent(sealSignIn(signInState, secret), secret)).toBeNull();
    const [, signature] = sealSignIn(signInState, secret).split(".");
    const forged = Buffer.from(JSON.stringify({ ...signInState, tenantId: OTHER, expires: Date.now() + 60_000 }));
    expect(openSignIn(`${forged.toString("base64url")}.${signature}`, secret)).toBeNull();
    expect(openSignIn(sealSignIn(signInState, secret, Date.now() - 16 * 60_000), secret)).toBeNull();
    expect(openSignIn(undefined, secret)).toBeNull();
  });
});
const idOf = async (who: Person) => (await who.call("GET", "/me")).body.user.id as string;

describe("apps from Entra", () => {
  it("are for admins only", async () => {
    await save();
    for (const { call } of [reviewer, member]) {
      expect((await call("GET", "/integrations")).status).toBe(403);
      expect((await call("POST", "/integrations/entra/connect")).status).toBe(403);
      expect((await call("GET", "/integrations/entra/apps")).status).toBe(403);
      expect((await call("DELETE", "/integrations/entra")).status).toBe(403);
    }
    expect(await saved()).toHaveLength(1);
  });

  it("leave out Microsoft's own and disabled ones, and are matched to well-known systems", async () => {
    await admin.call("POST", "/systems", { name: "Slack" });
    await save();
    const { body } = await admin.call("GET", "/integrations/entra/apps");
    const seen = body.map((a: Record<string, unknown>) => [a.name, a.vendorName, a.url, a.known, a.listed]);
    expect(seen).toEqual([
      // A link that isn't https is dropped.
      ["Acme Timesheets", null, null, false, false],
      // Hidden characters are taken out, and a name with no letters is left out.
      ["Load planner", null, "https://planner.example", false, false],
      ["Salesforce - Production", "Salesforce", "https://acme.my.salesforce.com", false, false],
      ["Slack", "Salesforce", expect.stringMatching(/^https:/), true, true],
    ]);
    expect((await saved())[0]?.lastCheckedAt).toBeInstanceOf(Date);
    const picked = body
      .filter((a: { listed: boolean }) => !a.listed)
      .map(({ name, vendorName, category, url }: Record<string, unknown>) => ({ name, vendorName, category, url }));
    expect((await admin.call("POST", "/systems/bulk", { systems: picked })).body.created).toHaveLength(3);
    const again = (await admin.call("GET", "/integrations/entra/apps")).body;
    expect(again.every((a: { listed: boolean }) => a.listed)).toBe(true);
  });

  it("explain what went wrong at Microsoft", async () => {
    expect((await admin.call("GET", "/integrations/entra/apps")).body.error).toMatch(/^Connect Microsoft Entra ID/);
    await save();
    microsoft.says.refuses = true;
    const refused = await admin.call("GET", "/integrations/entra/apps");
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringMatching(/Disconnect Entra ID/)]);
    microsoft.says.refuses = false;
    microsoft.says.down = true;
    expect((await admin.call("GET", "/integrations/entra/apps")).status).toBe(503);
    microsoft.says.down = false;
    // The token never follows a link to somewhere else.
    microsoft.says.next = "https://elsewhere.example/v1.0/servicePrincipals";
    expect((await admin.call("GET", "/integrations/entra/apps")).status).toBe(503);
    expect((await saved())[0]?.lastCheckedAt).toBeNull();
  });

  it("are gone once it's disconnected, and that's logged", async () => {
    await save();
    expect((await admin.call("DELETE", "/integrations/entra")).status).toBe(204);
    expect(await saved()).toEqual([]);
    expect((await admin.call("GET", "/audit")).body[0]).toMatchObject({ action: "connection.removed" });
    expect((await admin.call("DELETE", "/integrations/entra")).status).toBe(404);
  });

  it("aren't offered where nobody set up an app at Microsoft", async () => {
    const without = createServer({ db, auth, config, github: githubClient, entra: createEntra() });
    const ask = (method: string, path: string) =>
      without.request(`/api/v1${path}`, {
        method,
        headers: { cookie: admin.cookie, origin: config.baseUrl, "palouse-organization": org.id },
      });
    expect(await (await ask("GET", "/integrations")).json()).toEqual({ entra: { available: false, connection: null } });
    expect((await ask("POST", "/integrations/entra/connect")).status).toBe(404);
  });

  it.each([
    ["Slack SSO", "Slack", "Salesforce"],
    ["Zoom (Production)", "Zoom", "Zoom"],
    ["Salesforce - Production", undefined, "Salesforce"],
    ["Acme Timesheets", undefined, undefined],
    ["SSO", undefined, undefined],
  ])("matches %s", (name, system, vendor) => {
    const found = matchApp(name);
    expect([found.system?.name, found.vendor]).toEqual([system, vendor]);
  });
});
