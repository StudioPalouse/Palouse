import { ensureFirstStaff } from "@palouse/core";
import { createDb, schema } from "@palouse/db";
import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createAdminServer, createStaffAuth } from "../src/admin-app.ts";
import { config } from "../src/config.ts";
import { agentFor, client, db, join, newOrganization, ownerDb, PASSWORD, signIn, uniqueEmail } from "./helpers.ts";
import { totp } from "./totp.ts";

const url = process.env.TEST_STAFF_URL ?? "";
const staffDb = createDb(url, 3);
const accounts = createDb(url, 3, "staff");
/** The owner, looking at staff accounts. For setting up and for simulating time passing. */
const ownerAccounts = createDb(process.env.TEST_OWNER_URL ?? "", 2, "staff");
const adminConfig = { ...config, customerUrl: "https://customers.example" };
const admin = createAdminServer({
  db: staffDb,
  accounts,
  auth: createStaffAuth(accounts, adminConfig),
  config: adminConfig,
});

function portal(cookie = "", headers: Record<string, string> = {}) {
  return async (method: string, path: string, json?: unknown) => {
    const res = await admin.request(path.startsWith("/api") ? path : `/api/v1${path}`, {
      method,
      headers: { cookie, origin: config.baseUrl, "content-type": "application/json", ...headers },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    const text = await res.text();
    // biome-ignore lint/suspicious/noExplicitAny: response shapes are what the tests check
    return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as any };
  };
}
const cookiesOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c))
    .map((c) => c.split(";")[0])
    .join("; ");

/** What was printed instead of emailed while `run` ran. */
async function mailDuring(run: () => Promise<unknown>) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await run();
  const text = log.mock.calls.flat().join("\n");
  log.mockRestore();
  return text;
}
/** From being on the list to being signed in, the way a real person does it. */
async function choosePassword(email: string) {
  const mail = await mailDuring(async () => {
    await portal()("POST", "/api/auth/request-password-reset", { email });
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  const token = /reset-password#(\S+)/.exec(mail)?.[1];
  const reset = await portal()("POST", "/api/auth/reset-password", { token, newPassword: PASSWORD });
  expect(reset.status).toBe(200);
  const signedIn = await portal()("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });
  expect(signedIn.status).toBe(200);
  return cookiesOf(signedIn.headers);
}
async function setUpTwoStep(cookie: string) {
  const { body } = await portal(cookie)("POST", "/me/two-step");
  expect(body.uri).toContain("Palouse%20Admin");
  const on = await portal(cookie)("POST", "/api/auth/two-factor/verify-totp", { code: totp(body.uri) });
  expect(on.status).toBe(200);
  return cookiesOf(on.headers);
}

const FIRST = "first@studio.example";
let cookie = "";
let call: ReturnType<typeof portal>;
const reason = "They asked on the phone";
beforeAll(async () => {
  await ensureFirstStaff(accounts, FIRST);
  cookie = await setUpTwoStep(await choosePassword(FIRST));
  call = portal(cookie);
});

/** Hono lists a route once for each step it goes through. */
const everyRoute = () => [
  ...new Map(
    admin.routes
      .filter((r) => r.path.startsWith("/api/v1") && !r.path.includes("*"))
      .map(({ method, path }) => [`${method} ${path}`, { method, path }]),
  ).values(),
];
const at = (path: string) => path.replace("/api/v1", "").replace(/:\w+/g, crypto.randomUUID());

describe("who can open the admin portal", () => {
  it("is the first person, and only the first time", async () => {
    await ensureFirstStaff(accounts, "someone-else@studio.example");
    expect((await call("GET", "/staff")).body.map((p: { email: string }) => p.email)).toEqual([FIRST]);
  });

  it("needs a staff session on every route", async () => {
    const routes = everyRoute().filter((r) => r.path !== "/api/v1/sign-up");
    expect(routes.length).toBeGreaterThan(8);
    for (const { method, path } of routes) {
      expect([method, path, (await portal()(method, at(path), method === "GET" ? undefined : {})).status]).toEqual([
        method,
        path,
        401,
      ]);
    }
  });

  it("isn't a customer, whatever their role", async () => {
    const org = await newOrganization("Curious");
    const customer = await join(org.id, "admin");
    const renamed = customer.cookie.replaceAll("better-auth", "palouse-admin");
    for (const cookie of [customer.cookie, renamed]) {
      expect((await portal(cookie)("GET", "/customers")).status).toBe(401);
    }
    const tried = await portal()("POST", "/api/auth/sign-in/email", { email: customer.email, password: PASSWORD });
    expect(tried.status).toBe(401);
    // And staff accounts open nothing on the customer side.
    expect((await signIn(FIRST)).status).toBe(401);
    expect((await client(cookie.replaceAll("palouse-admin", "better-auth"))("GET", "/me")).status).toBe(401);
  });

  it("doesn't let anyone sign up", async () => {
    const { status } = await portal()("POST", "/api/auth/sign-up/email", {
      email: uniqueEmail(),
      name: "x",
      password: PASSWORD,
    });
    expect(status).toBe(404);
  });

  it("needs two-step sign-in, with no way to put it off", async () => {
    const email = uniqueEmail();
    expect((await call("POST", "/staff", { name: "New person", email })).status).toBe(201);
    const theirs = await choosePassword(email);
    for (const { method, path } of everyRoute().filter((r) => !/\/(me|sign-up|two-step)$/.test(r.path))) {
      const { status, body } = await portal(theirs)(method, at(path), method === "GET" ? undefined : {});
      expect([path, status, body.code]).toEqual([path, 403, "two_step"]);
    }
    expect((await portal(theirs)("POST", "/me/two-step-skip")).body.code).toBe("two_step");
    expect((await portal(await setUpTwoStep(theirs))("GET", "/customers")).status).toBe(200);
  });

  it("asks for a fresh code before every change", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000);
    const before = await ownerAccounts.select().from(schema.session);
    await ownerAccounts.update(schema.session).set({ createdAt: hourAgo, confirmedAt: hourAgo });
    const changes = everyRoute().filter((r) => r.method !== "GET" && !r.path.endsWith("/two-step"));
    expect(changes).toHaveLength(4);
    for (const { method, path } of changes) {
      expect([path, (await call(method, at(path), {})).body.code]).toEqual([path, "confirm"]);
    }
    for (const { id, createdAt, confirmedAt } of before) {
      await ownerAccounts.update(schema.session).set({ createdAt, confirmedAt }).where(eq(schema.session.id, id));
    }
  });

  it("refuses requests from other sites", async () => {
    const other = portal(cookie, { origin: "https://evil.example" });
    expect((await other("POST", "/staff", { name: "x", email: uniqueEmail() })).status).toBe(403);
  });

  it("ends at once for someone who's removed, and never leaves nobody", async () => {
    const email = uniqueEmail();
    const mail = await mailDuring(() => call("POST", "/staff", { name: "Sam", email }));
    expect(mail).toContain("/forgot-password");
    expect((await call("POST", "/staff", { name: "Sam", email })).status).toBe(409);
    const theirs = portal(await setUpTwoStep(await choosePassword(email)));
    const people = (await theirs("GET", "/staff")).body as { id: string; email: string; isYou: boolean }[];
    const sam = people.find((p) => p.email === email);
    const me = people.find((p) => p.email === FIRST);
    expect(sam?.isYou).toBe(true);
    expect((await call("DELETE", `/staff/${me?.id}`)).status).toBe(409);
    expect((await call("DELETE", `/staff/${sam?.id}`)).status).toBe(204);
    expect((await theirs("GET", "/customers")).status).toBe(401);
    const actions = (await call("GET", "/actions")).body.map((a: { action: string }) => a.action);
    expect(actions.slice(0, 2)).toEqual(["staff.removed", "staff.added"]);
  });
});

describe("the database", () => {
  const code = (run: Promise<unknown>) =>
    run.then(
      () => "allowed",
      (error) => error.cause?.code ?? error.code,
    );
  const DENIED = "42501";

  it("keeps the customer app away from staff accounts", async () => {
    for (const table of ['"user"', "session", "action", "security_event"]) {
      expect([table, await code(db.execute(sql.raw(`select 1 from staff.${table}`)))]).toEqual([table, DENIED]);
    }
  });

  it("keeps staff away from findings, code, names of apps and ways to sign in", async () => {
    const closed = [
      "select title from finding",
      "select 1 from app_source",
      "select 1 from repo_inspection",
      "select 1 from source_connection",
      "select 1 from identity_connection",
      "select 1 from standard",
      "select 1 from organization_settings",
      "select 1 from system",
      "select 1 from system_owner",
      "select 1 from system_update",
      "select 1 from system_logo",
      "select 1 from site_icon",
      "select 1 from vendor",
      "select 1 from use_case",
      "select 1 from use_case_system",
      "select 1 from use_case_artifact",
      "select 1 from artifact",
      "select 1 from incident",
      "select 1 from incident_impact",
      "select 1 from ai_council_stage",
      "select 1 from ai_council_member",
      "select 1 from ai_request",
      "select 1 from ai_request_step",
      "select 1 from ai_request_event",
      "select 1 from ai_profile",
      "select 1 from ai_capability",
      "select 1 from ai_usage",
      "select 1 from ai_rollout",
      "select 1 from person",
      "select 1 from team",
      "select 1 from invitation",
      "select name from app",
      "select full_name from scan",
      "select counts from scan",
      "select token from session",
      "select secret from two_factor",
      "select password from account",
      "select entity_name from audit_event",
      "select ip from security_event",
      `update "user" set email = 'x'`,
      "update organization set name = 'x'",
      "update member set role = 'admin'",
      "delete from organization",
      "update audit_event set hash = ''",
      "update staff.action set reason = ''",
      "delete from staff.action",
    ];
    for (const query of closed) {
      expect([query, await code(staffDb.execute(sql.raw(query)))]).toEqual([query, DENIED]);
    }
  });

  it("only lets staff change an organization they named", async () => {
    const org = await newOrganization("Not named");
    await staffDb.execute(sql`update organization set suspended_at = now()`);
    const [row] = await ownerDb.select().from(schema.organization).where(eq(schema.organization.id, org.id));
    expect(row?.suspendedAt).toBeNull();
  });

  it("has the same sign-in tables for staff and customers", async () => {
    const tables = ["user", "session", "account", "verification", "two_factor", "attempt", "security_event"];
    const shape = (name: string) =>
      ownerDb.execute(sql`select table_name, column_name, data_type, is_nullable, column_default
        from information_schema.columns where table_schema = ${name}
          and table_name in (${sql.join(
            tables.map((t) => sql`${t}`),
            sql`, `,
          )})
        order by table_name, column_name`);
    const ours = [...(await shape("staff"))];
    expect(ours.length).toBeGreaterThan(40);
    expect(ours).toEqual([...(await shape("public"))]);
  });
});

async function customer(name: string, domain?: string) {
  const org = await newOrganization(name);
  if (domain) {
    await ownerDb.update(schema.organization).set({ domain }).where(eq(schema.organization.id, org.id));
  }
  return { ...org, admin: await join(org.id, "admin", "Dana") };
}
const change = (id: string, what: string) => call("POST", `/customers/${id}/changes`, { change: what, reason });
const find = async (q: string) => (await call("GET", `/customers?q=${encodeURIComponent(q)}`)).body;

describe("customers", () => {
  it("are listed and found by name, domain or someone's email", async () => {
    const org = await customer("Harrow & Finch 100%", "harrow-finch.example");
    for (const q of ["harrow & f", "100%", "HARROW-finch.ex", org.admin.email]) {
      const { customers, matching } = await find(q);
      expect([q, matching, customers.map((c: { id: string }) => c.id)]).toEqual([q, 1, [org.id]]);
    }
    const { customers, totals } = await find("harrow-finch");
    expect(customers[0]).toMatchObject({
      state: "active",
      people: 1,
      apps: 0,
      scans: 0,
      domain: "harrow-finch.example",
    });
    expect(customers[0].lastSignInAt).toBeTruthy();
    expect(totals.active).toBeGreaterThan(0);
    expect((await find("nobody-has-this")).customers).toEqual([]);
  });

  it("show whether scans work, and nothing about what they found", async () => {
    const org = await customer("Scanned");
    const { body: app } = await org.admin.call("POST", "/apps", { name: "Private app name", riskTier: "team" });
    await ownerDb.insert(schema.scan).values({
      organizationId: org.id,
      appId: app.id,
      status: "failed",
      error: "The scan took too long",
      trigger: "manual",
      repoId: "1",
      fullName: "scanned/private-repo",
      branch: "main",
      folder: "",
      finishedAt: new Date(),
    });
    const { status, body } = await call("GET", `/customers/${org.id}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ apps: 1, scans: 1, failedScans: 1 });
    expect(body.recentScans[0]).toMatchObject({ status: "failed", error: "The scan took too long" });
    expect(body.members[0]).toMatchObject({ name: "Dana", role: "admin", twoStep: true });
    expect(JSON.stringify(body)).not.toMatch(/Private app name|private-repo/);
    expect((await call("GET", `/customers/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it("can be suspended and opened again, and see it in their own log", async () => {
    const org = await customer("Paused");
    const other = await customer("Bystander");
    const { body: app } = await org.admin.call("POST", "/apps", { name: "App", riskTier: "team" });
    const [scan] = await ownerDb
      .insert(schema.scan)
      .values({
        organizationId: org.id,
        appId: app.id,
        // Running, so that no other test file's worker takes it.
        status: "running",
        leaseUntil: new Date(Date.now() + 600_000),
        trigger: "manual",
        repoId: "1",
        fullName: "a/b",
        branch: "main",
        folder: "",
      })
      .returning();
    expect((await call("POST", `/customers/${org.id}/changes`, { change: "suspend", reason: " " })).status).toBe(400);
    expect((await change(org.id, "suspend")).status).toBe(204);
    expect((await change(org.id, "suspend")).status).toBe(409);
    expect((await org.admin.call("GET", "/apps")).status).toBe(403);
    expect((await org.admin.call("GET", "/me")).body).toMatchObject({ organizations: [], suspended: ["Paused"] });
    expect((await other.admin.call("GET", "/apps")).status).toBe(200);
    const [stopped] = await ownerDb
      .select()
      .from(schema.scan)
      .where(eq(schema.scan.id, scan?.id ?? ""));
    expect(stopped).toMatchObject({ status: "failed", leaseUntil: null });

    expect((await change(org.id, "resume")).status).toBe(204);
    expect((await org.admin.call("GET", "/apps")).body).toHaveLength(1);
    const { body: log } = await org.admin.call("GET", "/audit");
    expect(log.slice(0, 2).map((e: { action: string; actorName: string }) => [e.action, e.actorName])).toEqual([
      ["organization.resumed", "Palouse Support"],
      ["organization.suspended", "Palouse Support"],
    ]);
    // The reason is for us.
    expect(JSON.stringify(log)).not.toContain(reason);
    expect((await org.admin.call("GET", "/audit/verify")).body.ok).toBe(true);
    const { actions } = (await call("GET", `/customers/${org.id}`)).body;
    expect(actions[1]).toMatchObject({
      action: "organization.suspended",
      staffName: "first",
      reason,
      target: "Paused",
    });
  });

  it("can be brought back after deleting, unless their domain is taken", async () => {
    const domain = `d${Date.now()}.example`;
    const org = await customer("Gone", domain);
    expect((await change(org.id, "restore")).status).toBe(409);
    expect((await org.admin.call("DELETE", "/organization", { name: "Gone" })).status).toBe(204);
    expect((await change(org.id, "suspend")).status).toBe(409);
    const detail = (await call("GET", `/customers/${org.id}`)).body;
    expect(detail.state).toBe("deleted");
    expect(new Date(detail.erasedOn).getTime()).toBeGreaterThan(Date.now() + 170 * 86_400_000);

    const again = await customer("Started again", domain);
    const refused = await change(org.id, "restore");
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining("Started again")]);
    expect((await change(again.id, "release_domain")).status).toBe(204);
    expect((await change(again.id, "release_domain")).status).toBe(409);
    expect((await change(org.id, "restore")).status).toBe(204);
    expect((await org.admin.call("GET", "/me")).body.organizations).toHaveLength(1);
    expect((await org.admin.call("GET", "/audit/verify")).body.ok).toBe(true);
  });
});

describe("people who can't sign in", () => {
  const memberOf = async (id: string) => (await call("GET", `/customers/${id}`)).body.members[0];

  it("can have two-step sign-in reset, and every organization they're in is told", async () => {
    const [one, two] = [await customer("One"), await customer("Two")];
    const { email } = one.admin;
    const [person] = await ownerDb.select().from(schema.user).where(eq(schema.user.email, email));
    const userId = person?.id ?? "";
    await ownerDb.insert(schema.member).values({ organizationId: two.id, userId, role: "member" });
    const member = await memberOf(one.id);
    const path = `/customers/${one.id}/members/${member.id}/changes`;
    // A member of one organization can't be reached through another.
    const wrong = `/customers/${two.id}/members/${member.id}/changes`;
    expect((await call("POST", wrong, { change: "sign_out", reason })).status).toBe(404);

    const mail = await mailDuring(async () => {
      expect((await call("POST", path, { change: "reset_two_step", reason })).status).toBe(204);
    });
    expect(mail).toContain(`To: ${email}`);
    expect(mail).toContain("Palouse Support turned off");
    expect(mail).toContain("https://customers.example");
    expect((await one.admin.call("GET", "/me")).status).toBe(401);
    const [after] = await ownerDb.select().from(schema.user).where(eq(schema.user.id, userId));
    expect(after?.twoFactorEnabled).toBe(false);
    // They can't put it off, so a password alone doesn't open anything.
    const back = client((await signIn(email)).cookie, one.id);
    expect((await back("GET", "/apps")).body.code).toBe("two_step");
    for (const { id } of [one, two]) {
      const events = await ownerDb
        .select()
        .from(schema.auditEvent)
        .where(eq(schema.auditEvent.organizationId, id))
        .orderBy(asc(schema.auditEvent.seq));
      expect(events.at(-1)).toMatchObject({ action: "member.two_step_reset", actorName: "Palouse Support" });
    }
    expect((await two.admin.call("GET", "/audit/verify")).body.ok).toBe(true);
  });

  it("can be signed out everywhere, keeping two-step sign-in", async () => {
    const org = await customer("Signed out");
    const member = await memberOf(org.id);
    const path = `/customers/${org.id}/members/${member.id}/changes`;
    expect((await org.admin.call("POST", "/tokens", { name: "Script" })).status).toBe(201);
    const other = await customer("Not signed out");
    await Promise.all([agentFor(org.id, "Helper"), agentFor(other.id, "Helper")]);
    // Staff can end tokens, but not look at them. Agents end by themselves, out of reach of staff.
    await expect(staffDb.execute(sql`select name from api_token`)).rejects.toThrow();
    for (const what of [sql`select 1 from agent_connection`, sql`delete from agent_connection`]) {
      await expect(staffDb.execute(what)).rejects.toThrow();
    }
    expect((await call("POST", path, { change: "sign_out", reason })).status).toBe(204);
    expect(await ownerDb.select().from(schema.apiToken).where(eq(schema.apiToken.organizationId, org.id))).toEqual([]);
    const agents = (await ownerDb.select().from(schema.agentConnection)).map((a) => a.organizationId);
    expect([agents.includes(org.id), agents.includes(other.id)]).toEqual([false, true]);
    expect((await org.admin.call("GET", "/me")).status).toBe(401);
    expect((await memberOf(org.id)).twoStep).toBe(true);
  });
});

describe("background jobs", () => {
  it("show that they failed and for whom, not what they were about or why", async () => {
    const org = await newOrganization("Jobless");
    await ownerDb.insert(schema.job).values([
      {
        organizationId: org.id,
        type: "send_something",
        payload: { finding: "secret-id" },
        status: "failed",
        error: "secret reason",
        attempts: 5,
        runAt: new Date(),
        finishedAt: new Date(),
      },
      { type: "late_work", runAt: new Date(Date.now() - 2 * 3_600_000) },
    ]);
    const { status, body } = await call("GET", "/jobs");
    expect(status).toBe(200);
    const mine = body.failed.find((j: { type: string }) => j.type === "send_something");
    expect(mine).toMatchObject({ organization: { id: org.id, name: "Jobless" }, attempts: 5 });
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(body.late).toBeGreaterThan(0);
    for (const column of ["payload", "error"]) {
      await expect(staffDb.execute(sql.raw(`select ${column} from job`))).rejects.toThrow();
    }
    await expect(staffDb.execute(sql`update job set attempts = 0`)).rejects.toThrow();
    await ownerDb.delete(schema.job).where(eq(schema.job.type, "late_work"));
  });
});
