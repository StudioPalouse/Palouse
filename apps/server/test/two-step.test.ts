import { schema } from "@palouse/db";
import { desc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { client, invite, newOrganization, ownerDb, PASSWORD, signIn, uniqueEmail } from "./helpers.ts";
import { totp } from "./totp.ts";

let org: { id: string };
beforeAll(async () => {
  org = await newOrganization("Two step");
});

const cookiesOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c))
    .map((c) => c.split(";")[0])
    .join("; ");
const TF = "/api/auth/two-factor";
const userRow = async (email: string) =>
  (await ownerDb.select().from(schema.user).where(eq(schema.user.email, email)))[0] as typeof schema.user.$inferSelect;
/** As if the person signed in and then left the page open for an hour. */
const leaveOpen = async (email: string) => {
  const hourAgo = new Date(Date.now() - 3_600_000);
  await ownerDb
    .update(schema.session)
    .set({ createdAt: hourAgo, confirmedAt: hourAgo })
    .where(eq(schema.session.userId, (await userRow(email)).id));
};
async function newPerson(role: "admin" | "reviewer" | "member", organizationId = org.id) {
  const email = uniqueEmail();
  const token = await invite(organizationId, email, role);
  await client()("POST", "/invitations/accept", { token, name: "Dana", password: PASSWORD });
  return { email, call: client((await signIn(email)).cookie, organizationId) };
}
async function withTwoStep(role: "admin" | "reviewer" | "member", organizationId = org.id) {
  const person = await newPerson(role, organizationId);
  const { body } = await person.call("POST", "/me/two-step");
  const on = await person.call("POST", `${TF}/verify-totp`, { code: totp(body.uri) });
  expect([on.status, on.body]).toEqual([200, { ok: true }]);
  const cookie = cookiesOf(on.headers);
  return {
    ...person,
    uri: body.uri as string,
    backupCodes: body.backupCodes as string[],
    cookie,
    call: client(cookie, organizationId),
  };
}
const startSignIn = async (email: string) => {
  const res = await client()("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });
  return { ...res, pending: client(cookiesOf(res.headers)) };
};

describe("two-step sign-in", () => {
  it("has to be set up before an admin or reviewer can do anything", async () => {
    for (const role of ["admin", "reviewer"] as const) {
      const { call } = await newPerson(role);
      const res = await call("GET", "/apps");
      expect([res.status, res.body.code]).toEqual([403, "two_step"]);
      expect((await call("GET", "/me")).body.user).toMatchObject({ twoStep: false, twoStepSkipUntil: null });
    }
    expect((await (await newPerson("member")).call("GET", "/apps")).status).toBe(200);
  });

  it("starts without the password, and needs a working code to finish", async () => {
    const { call } = await newPerson("admin");
    expect((await client()("POST", "/me/two-step")).status).toBe(401);
    expect((await call("POST", "/me/two-step", undefined, { origin: "https://evil.example" })).status).toBe(403);
    // The library's own way in asks for the password, and isn't open.
    expect((await call("POST", `${TF}/enable`, { password: PASSWORD })).status).toBe(404);
    await call("POST", "/me/two-step");
    // Starting over replaces the first key, which was never used.
    const { body } = await call("POST", "/me/two-step");
    expect(new URL(body.uri).searchParams.get("issuer")).toBe("Palouse");
    expect(body.backupCodes).toHaveLength(10);
    const wrong = await call("POST", `${TF}/verify-totp`, { code: "000000" });
    expect([wrong.status, wrong.body.code]).toEqual([401, "INVALID_CODE"]);
    expect((await call("GET", "/apps")).status).toBe(403);
  });

  it("can't be started again once it's on, so an open session can't swap the phone", async () => {
    const { email, call, uri } = await withTwoStep("admin");
    const again = await call("POST", "/me/two-step");
    expect([again.status, again.body.uri]).toEqual([409, undefined]);
    const { pending } = await startSignIn(email);
    expect((await pending("POST", `${TF}/verify-totp`, { code: totp(uri, 1) })).status).toBe(200);
  });

  it("signs out sessions opened with only a password when it's turned on", async () => {
    const person = await newPerson("reviewer");
    const elsewhere = client((await signIn(person.email)).cookie);
    const { body } = await person.call("POST", "/me/two-step");
    const on = await person.call("POST", `${TF}/verify-totp`, { code: totp(body.uri) });
    expect((await client(cookiesOf(on.headers))("GET", "/apps")).status).toBe(200);
    expect((await elsewhere("GET", "/me")).status).toBe(401);
  });

  it("gives no session for the password alone", async () => {
    const { email, uri } = await withTwoStep("admin");
    const { status, body, pending } = await startSignIn(email);
    expect([status, body]).toEqual([200, { ok: true, twoStep: true }]);
    expect((await pending("GET", "/me")).status).toBe(401);
    const done = await pending("POST", `${TF}/verify-totp`, { code: ` ${totp(uri, 1)} `, trustDevice: true });
    expect([done.status, done.body]).toEqual([200, { ok: true }]);
    expect(done.headers.get("set-cookie")).not.toContain("trust_device");
    expect((await client(cookiesOf(done.headers))("GET", "/apps")).status).toBe(200);
  });

  it("takes each code once", async () => {
    const { email, uri } = await withTwoStep("admin");
    const code = totp(uri, 1);
    const [first, second] = [await startSignIn(email), await startSignIn(email)];
    const ok = await first.pending("POST", `${TF}/verify-totp`, { code });
    expect(ok.status).toBe(200);
    const again = await second.pending("POST", `${TF}/verify-totp`, { code });
    expect([again.status, again.body.error]).toEqual([401, expect.stringMatching(/already used/)]);
    expect(again.headers.get("set-cookie")).toBeNull();
    const { id } = await userRow(email);
    expect(await ownerDb.select().from(schema.session).where(eq(schema.session.userId, id))).toHaveLength(2);
  });

  it("locks after 10 wrong codes, however many times the person starts over", async () => {
    const { email, uri } = await withTwoStep("admin");
    for (let round = 0; round < 2; round++) {
      const { pending } = await startSignIn(email);
      for (let i = 0; i < 5; i++) {
        expect((await pending("POST", `${TF}/verify-totp`, { code: "000000" })).status).toBe(401);
      }
    }
    const { pending } = await startSignIn(email);
    expect((await pending("POST", `${TF}/verify-totp`, { code: totp(uri, 1) })).status).toBe(429);
  });

  it("limits guesses from an open session too", async () => {
    const { call } = await withTwoStep("admin");
    const tries = await Promise.all(
      Array.from({ length: 13 }, () => call("POST", `${TF}/verify-totp`, { code: "000000" })),
    );
    expect(tries.filter((t) => t.status === 429)).toHaveLength(3);
  });

  it("accepts each backup code once", async () => {
    const { email, backupCodes } = await withTwoStep("reviewer");
    const use = async () =>
      (await startSignIn(email)).pending("POST", `${TF}/verify-backup-code`, { code: backupCodes[0] });
    expect((await use()).status).toBe(200);
    expect((await use()).status).toBe(401);
  });

  it("keeps the secret and backup codes unreadable in the database", async () => {
    const { email, uri, backupCodes } = await withTwoStep("member");
    const { id } = await userRow(email);
    const stored = JSON.stringify(await ownerDb.select().from(schema.twoFactor).where(eq(schema.twoFactor.userId, id)));
    expect(stored).not.toContain(new URL(uri).searchParams.get("secret"));
    for (const code of backupCodes) expect(stored).not.toContain(code);
  });

  it("leaves a record", async () => {
    const { email } = await withTwoStep("admin");
    const { id } = await userRow(email);
    const events = await ownerDb
      .select()
      .from(schema.securityEvent)
      .where(eq(schema.securityEvent.userId, id))
      .orderBy(desc(schema.securityEvent.at));
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["two_step_started", "two_step_on"]));
  });
});

describe("putting it off", () => {
  it("lets someone work for a week, once", async () => {
    const { email, call } = await newPerson("admin");
    const { status, body } = await call("POST", "/me/two-step-skip");
    expect(status).toBe(200);
    expect(new Date(body.until).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(new Date(body.until).getTime() - Date.now()).toBeLessThan(7.1 * 86_400_000);
    expect((await call("GET", "/apps")).status).toBe(200);
    expect((await call("GET", "/me")).body.user.twoStepSkipUntil).toBe(body.until);
    expect((await call("POST", "/me/two-step-skip")).status).toBe(409);

    await ownerDb
      .update(schema.user)
      .set({ twoStepSkipUntil: new Date(Date.now() - 1_000) })
      .where(eq(schema.user.email, email));
    expect((await call("GET", "/apps")).body.code).toBe("two_step");
    expect((await call("POST", "/me/two-step-skip")).status).toBe(409);
  });

  it("doesn't let them change who has access, even right after signing in", async () => {
    const { call } = await newPerson("admin");
    await call("POST", "/me/two-step-skip");
    const id = crypto.randomUUID();
    for (const [method, path, body] of [
      ["POST", "/invitations", { email: uniqueEmail(), role: "admin" }],
      ["DELETE", `/invitations/${id}`],
      ["PATCH", `/members/${id}`, { role: "admin" }],
      ["DELETE", `/members/${id}`],
      ["DELETE", `/members/${id}/two-step`],
      ["DELETE", `/connections/${id}`],
      ["PATCH", "/organization", { name: "Mine" }],
      ["DELETE", "/organization", { name: "Two step" }],
    ] as const) {
      const res = await call(method, path, body);
      expect([path, res.status, res.body?.code]).toEqual([path, 403, "two_step"]);
    }
  });

  it("doesn't stop an admin from connecting GitHub, with or without a fresh sign-in", async () => {
    const { email, call } = await newPerson("admin");
    await call("POST", "/me/two-step-skip");
    await leaveOpen(email);
    expect((await call("POST", "/connections/github", { installed: true })).status).toBe(200);
  });

  it("isn't offered again after it was on, or to someone who isn't signed in", async () => {
    const { call } = await withTwoStep("admin");
    expect((await call("POST", "/me/two-step-skip")).status).toBe(409);
    const off = await call("POST", `${TF}/disable`, { password: PASSWORD });
    const after = client(cookiesOf(off.headers), org.id);
    expect((await after("POST", "/me/two-step-skip")).status).toBe(409);
    expect((await after("GET", "/apps")).body.code).toBe("two_step");
    expect((await client()("POST", "/me/two-step-skip")).status).toBe(401);
  });
});

describe("a session left open", () => {
  it("needs a fresh code before changing who has access", async () => {
    const admin = await withTwoStep("admin");
    await leaveOpen(admin.email);
    const id = crypto.randomUUID();
    for (const [method, path, body] of [
      ["POST", "/invitations", { email: uniqueEmail(), role: "admin" }],
      ["DELETE", `/invitations/${id}`],
      ["PATCH", `/members/${id}`, { role: "admin" }],
      ["DELETE", `/members/${id}`],
      ["DELETE", `/members/${id}/two-step`],
      ["DELETE", `/connections/${id}`],
      ["PATCH", "/organization", { name: "Mine" }],
      ["DELETE", "/organization", { name: "Two step" }],
      ["POST", `${TF}/disable`, { password: PASSWORD }],
      ["POST", `${TF}/generate-backup-codes`, { password: PASSWORD }],
    ] as const) {
      const res = await admin.call(method, path, body);
      expect([path, res.status, res.body?.code]).toEqual([path, 403, "confirm"]);
    }
    expect((await admin.call("GET", "/members")).status).toBe(200);
    expect((await admin.call("POST", `${TF}/verify-totp`, { code: totp(admin.uri, 1) })).status).toBe(200);
    const invited = await admin.call("POST", "/invitations", { email: uniqueEmail(), role: "member" });
    expect(invited.status).toBe(201);
  });

  it("still needs a code after the password is changed", async () => {
    const admin = await withTwoStep("admin");
    const change = async (call: typeof admin.call, currentPassword: string, newPassword: string) => {
      const res = await call("POST", "/api/auth/change-password", { currentPassword, newPassword });
      expect([res.status, res.body]).toEqual([200, { ok: true }]);
      return client(cookiesOf(res.headers), org.id);
    };
    const invitation = () => ({ email: uniqueEmail(), role: "member" });
    // A code entered just before still counts.
    const fresh = await change(admin.call, PASSWORD, "another long password");
    expect((await fresh("POST", "/invitations", invitation())).status).toBe(201);

    await leaveOpen(admin.email);
    const stale = await change(fresh, "another long password", PASSWORD);
    expect((await stale("GET", "/members")).status).toBe(200);
    for (const [path, body] of [
      ["/invitations", invitation()],
      [`${TF}/disable`, { password: PASSWORD }],
      [`${TF}/generate-backup-codes`, { password: PASSWORD }],
    ] as const) {
      const res = await stale("POST", path, body);
      expect([path, res.status, res.body?.code]).toEqual([path, 403, "confirm"]);
    }
    expect((await stale("POST", `${TF}/verify-totp`, { code: totp(admin.uri, 1) })).status).toBe(200);
    expect((await stale("POST", "/invitations", invitation())).status).toBe(201);
  });
});

describe("a lost phone", () => {
  it("can be replaced by the person, with their password", async () => {
    const admin = await withTwoStep("admin");
    expect((await admin.call("POST", `${TF}/disable`, { password: "wrong wrong wrong" })).status).toBe(400);
    const off = await admin.call("POST", `${TF}/disable`, { password: PASSWORD });
    expect(off.status).toBe(200);
    const call = client(cookiesOf(off.headers), org.id);
    expect((await call("GET", "/apps")).body.code).toBe("two_step");
    expect((await call("POST", "/me/two-step")).body.backupCodes).toHaveLength(10);
  });

  it("can be cleared by an admin, which signs the person out and is recorded", async () => {
    const own = await newOrganization("Lost phone");
    const [admin, reviewer] = [await withTwoStep("admin", own.id), await withTwoStep("reviewer", own.id)];
    const list = async () => (await admin.call("GET", "/members")).body;
    const find = async (email: string) => (await list()).find((m: { email: string }) => m.email === email);
    const { id } = await find(reviewer.email);
    expect((await reviewer.call("DELETE", `/members/${id}/two-step`)).status).toBe(403);
    expect((await admin.call("DELETE", `/members/${(await find(admin.email)).id}/two-step`)).status).toBe(409);
    expect((await admin.call("DELETE", `/members/${id}/two-step`)).status).toBe(204);
    expect((await reviewer.call("GET", "/me")).status).toBe(401);
    expect((await find(reviewer.email)).twoStep).toBe(false);
    expect((await admin.call("GET", "/audit")).body[0].action).toBe("member.two_step_reset");
    expect((await startSignIn(reviewer.email)).body).toEqual({ ok: true });
  });

  it("can't be cleared by one organization when the person belongs to another", async () => {
    const [one, two] = [await newOrganization("One"), await newOrganization("Two")];
    const admin = await withTwoStep("admin", one.id);
    const shared = await withTwoStep("member", one.id);
    const token = await invite(two.id, shared.email, "admin");
    expect((await shared.call("POST", "/invitations/accept", { token })).status).toBe(200);
    const members = (await admin.call("GET", "/members")).body;
    const { id } = members.find((m: { email: string }) => m.email === shared.email);
    expect((await admin.call("DELETE", `/members/${id}/two-step`)).status).toBe(409);
    expect((await shared.call("GET", "/me")).body.user.twoStep).toBe(true);
  });
});
