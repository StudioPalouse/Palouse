import { createHash } from "node:crypto";
import { schema } from "@palouse/db";
import { createEntra, createGitHub } from "@palouse/ingest";
import { desc, eq, like } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/app.ts";
import { createAuth } from "../src/auth.ts";
import { config } from "../src/config.ts";
import { networkOf, oneAtATime, worthRecording } from "../src/limits.ts";
import { describeError } from "../src/log.ts";
import {
  auth,
  client,
  db,
  github,
  invite,
  join,
  newOrganization,
  ownerDb,
  PASSWORD,
  server,
  signIn,
  uniqueEmail,
} from "./helpers.ts";

let org: { id: string };
beforeAll(async () => {
  org = await newOrganization("Security");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const anyone = client();
const eventsFor = (email: string) =>
  ownerDb
    .select()
    .from(schema.securityEvent)
    .where(eq(schema.securityEvent.email, email))
    .orderBy(desc(schema.securityEvent.at));

describe("who did it", () => {
  it("can't be faked by taking someone else's name", async () => {
    const mallory = await join(org.id, "member", "Mallory");
    for (const path of ["update-user", "change-email", "delete-user", "verify-email", "list-sessions", "get-session"]) {
      for (const method of ["GET", "POST"]) {
        const res = await mallory.call(
          method,
          `/api/auth/${path}`,
          method === "POST" ? { name: "Alice Admin" } : undefined,
        );
        expect([path, res.status]).toEqual([path, 404]);
      }
    }
    await mallory.call("POST", "/apps", { name: "Mine", riskTier: "team" });
    const admin = await join(org.id, "admin");
    const { body } = await admin.call("GET", "/audit");
    const event = body.find((e: { action: string }) => e.action === "app.registered");
    expect(event).toMatchObject({ actorName: "Mallory", actorEmail: mallory.email });
  });

  it("can't be hidden with invisible characters", async () => {
    for (const name of ["Alice\u202eAdmin", "Alice\u200bAdmin", "Alice\u0000Admin"]) {
      const token = await invite(org.id, uniqueEmail(), "member");
      const res = await anyone("POST", "/invitations/accept", { token, name, password: PASSWORD });
      expect([res.status, res.body.field]).toEqual([400, "name"]);
    }
  });
});

describe("a page", () => {
  it("only runs our own scripts, and can't be shown inside another site", async () => {
    const policy = (await server.request("/healthz")).headers.get("content-security-policy") ?? "";
    for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "base-uri 'none'"]) {
      expect(policy).toContain(rule);
    }
    expect(policy).not.toContain("unsafe");
  });
});

describe("guessing a password", () => {
  it("stops after 10 tries on one account, from any number of addresses, known or not", async () => {
    const strict = { ...config, rateLimit: true, clientIpHeader: "fly-client-ip" };
    const server = createServer({
      db,
      auth: createAuth(db, strict),
      config: strict,
      github: createGitHub(),
      entra: createEntra(),
    });
    const { email } = await join(org.id, "member");
    const attempt = async (address: string, password: string, i: number) =>
      (
        await server.request("/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: config.baseUrl, "fly-client-ip": `198.51.100.${i}` },
          body: JSON.stringify({ email: address, password }),
        })
      ).status;
    for (const address of [email, uniqueEmail()]) {
      const tries = await Promise.all(Array.from({ length: 14 }, (_, i) => attempt(address, "wrong wrong wrong", i)));
      expect(tries.filter((s) => s === 401)).toHaveLength(10);
      expect(tries.filter((s) => s === 429)).toHaveLength(4);
    }
    expect(await attempt(email.toUpperCase(), PASSWORD, 99)).toBe(429);
  });

  it("starts over after signing in", async () => {
    const { email } = await join(org.id, "member");
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 6; i++) expect((await signIn(email, "wrong wrong wrong")).status).toBe(401);
      expect((await signIn(email)).status).toBe(200);
    }
  });

  it("leaves a record the app can't read or change", async () => {
    const { email } = await join(org.id, "member");
    await signIn(email, "wrong wrong wrong");
    const found = await eventsFor(email);
    expect(found.map((e) => [e.type, e.ok]).slice(0, 2)).toEqual([
      ["sign_in", false],
      ["sign_in", true],
    ]);
    expect(found[1]?.userId).toBeTruthy();
    await expect(db.select().from(schema.securityEvent)).rejects.toThrow();
    await expect(db.delete(schema.securityEvent)).rejects.toThrow();
  });
});

describe("a flood of requests from someone who isn't signed in", () => {
  const flood = (rateLimit: boolean) => {
    const strict = { ...config, rateLimit, clientIpHeader: "fly-client-ip" };
    const server = createServer({
      db,
      auth: createAuth(db, strict),
      config: strict,
      github: createGitHub(),
      entra: createEntra(),
    });
    return async (path: string, ip: string, body: object = {}) =>
      (
        await server.request(`/api/auth/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: config.baseUrl, "fly-client-ip": ip },
          body: JSON.stringify(body),
        })
      ).status;
  };
  const recordsFrom = (prefix: string) =>
    ownerDb
      .select()
      .from(schema.securityEvent)
      .where(like(schema.securityEvent.ip, `${prefix}%`));

  it("leaves a limited number of records, even from many addresses in one network", async () => {
    const send = flood(false);
    const prefix = `2001:db8:${Math.floor(Math.random() * 65_536).toString(16)}:1:`;
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        send("reset-password", `${prefix}:${i + 1}`, { token: "x", newPassword: "a long password" }),
      ),
    );
    expect(await recordsFrom(prefix)).toHaveLength(60);
    // Someone who really signs in from there is still recorded.
    const { email } = await join(org.id, "member");
    expect(await send("sign-in/email", `${prefix}:1`, { email, password: PASSWORD })).toBe(200);
    expect(await recordsFrom(prefix)).toHaveLength(61);
  });

  it("leaves no record of signing out when nobody was signed in", async () => {
    const ip = `2001:db8:${Math.floor(Math.random() * 65_536).toString(16)}:2::1`;
    expect(await flood(false)("sign-out", ip)).toBe(200);
    expect(await recordsFrom(ip)).toHaveLength(0);
  });

  it("is turned away before anything is saved", async () => {
    const send = flood(true);
    const ip = `2001:db8:${Math.floor(Math.random() * 65_536).toString(16)}:3::1`;
    for (let i = 0; i < 60; i++) await send("sign-out", ip);
    const email = uniqueEmail();
    expect(await send("sign-in/email", ip, { email, password: "wrong wrong wrong" })).toBe(429);
    const key = createHash("sha256").update(`sign-in:${email}`).digest("hex");
    expect(await ownerDb.$count(schema.attempt, eq(schema.attempt.key, key))).toBe(0);
    expect(await recordsFrom(ip)).toHaveLength(0);
  });

  it("can't fill the records from many networks, or hide what really happened", () => {
    const told = vi.spyOn(console, "error").mockImplementation(() => {});
    const keep = worthRecording();
    const failed = Array.from({ length: 800 }, (_, i) =>
      keep({ type: "sign_in", ok: false, ip: `198.51.${i >> 8}.${i & 255}` }),
    );
    expect(failed.filter(Boolean)).toHaveLength(500);
    expect(told).toHaveBeenCalledTimes(1);
    expect(keep({ type: "password_reset_requested", ok: true, ip: "203.0.113.1" })).toBe(false);
    expect(keep({ type: "password_reset", ok: true, ip: "203.0.113.1" })).toBe(true);
    expect(keep({ type: "sign_in", ok: true, userId: "a", ip: "203.0.113.1" })).toBe(true);
    // Counted apart, so strangers can't use up the records of someone who's signed in.
    const refused = Array.from({ length: 80 }, () => keep({ type: "refused", ok: false, userId: "a" }));
    expect(refused.filter(Boolean)).toHaveLength(60);
  });

  it("counts by network, because one connection often has countless IPv6 addresses", () => {
    expect(networkOf("2001:db8:1:2:3:4:5:6")).toBe(networkOf("2001:db8:1:2::9"));
    expect(networkOf("2001:db8::1")).toBe(networkOf("2001:db8:0:0:ffff::"));
    expect(networkOf("2001:db8:1:2::9")).not.toBe(networkOf("2001:db8:1:3::9"));
    expect(networkOf("::ffff:192.0.2.7")).toBe("192.0.2.7");
    expect(networkOf("192.0.2.7")).toBe("192.0.2.7");
    expect(networkOf(undefined)).toBe("unknown");
  });
});

describe("sessions and passwords", () => {
  it("never repeat the session token outside the cookie", async () => {
    const { email } = await join(org.id, "member");
    const res = await anyone("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });
    expect(res.body).toEqual({ ok: true });
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
  });

  it("end everywhere else when the password changes, even if the request says not to", async () => {
    const { email } = await join(org.id, "member");
    const [here, elsewhere] = [client((await signIn(email)).cookie), client((await signIn(email)).cookie)];
    const change = await here("POST", "/api/auth/change-password", {
      currentPassword: PASSWORD,
      newPassword: "another long password",
      revokeOtherSessions: false,
    });
    expect(change.status).toBe(200);
    expect((await elsewhere("GET", "/me")).status).toBe(401);
    expect((await signIn(email, "another long password")).status).toBe(200);
  });

  it("keep only a hash of a reset link, and the link still works once", async () => {
    let link = "";
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      link = /#(\S+)/.exec(JSON.parse(String(init.body)).text)?.[1] ?? "";
      return new Response("{}");
    });
    const mailing = { ...config, resendApiKey: "k" };
    const server = createServer({
      db,
      auth: createAuth(db, mailing),
      config: mailing,
      github: createGitHub(),
      entra: createEntra(),
    });
    const post = (path: string, body: object) =>
      server.request(`/api/auth/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: config.baseUrl },
        body: JSON.stringify(body),
      });
    const { email, call } = await join(org.id, "member");
    await post("request-password-reset", { email });
    await vi.waitFor(() => expect(link).not.toBe(""));
    const stored = await ownerDb.select().from(schema.verification);
    expect(JSON.stringify(stored)).not.toContain(link);
    const reset = { token: link, newPassword: "a brand new password" };
    expect((await post("reset-password", reset)).status).toBe(200);
    // Whoever was signed in with the old one isn't anymore.
    expect((await call("GET", "/me")).status).toBe(401);
    expect((await post("reset-password", reset)).status).toBe(400);
    expect((await signIn(email, "a brand new password")).status).toBe(200);
    // Reading someone's email isn't enough to get past the second step.
    await ownerDb.update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.email, email));
    const next = await anyone("POST", "/api/auth/sign-in/email", { email, password: "a brand new password" });
    expect(next.body).toEqual({ ok: true, twoStep: true });
  });
});

describe("losing a role", () => {
  it("cancels the invitations a removed or demoted admin sent", async () => {
    const own = await newOrganization("Leaving");
    const [boss, leaver] = [await join(own.id, "admin"), await join(own.id, "admin")];
    const sent = await leaver.call("POST", "/invitations", { email: uniqueEmail(), role: "admin" });
    const token = new URL(sent.body.link).hash.slice(1);
    const members = (await boss.call("GET", "/members")).body;
    const { id } = members.find((m: { email: string }) => m.email === leaver.email);
    await boss.call("DELETE", `/members/${id}`);
    expect((await anyone("POST", "/invitations/preview", { token })).status).toBe(404);
  });

  it("stops someone adding a private repo they read before", async () => {
    const own = await newOrganization("Demoted");
    const [boss, reviewer] = [await join(own.id, "admin"), await join(own.id, "reviewer")];
    await ownerDb.insert(schema.sourceConnection).values({
      organizationId: own.id,
      provider: "github",
      installationId: "7001",
      accountLogin: "ridgeline",
      accountType: "Organization",
    });
    const read = await reviewer.call("POST", "/repo-inspections", { repo: "ridgeline/invoice-matcher" });
    expect(read.status).toBe(201);
    const members = (await boss.call("GET", "/members")).body;
    const { id } = members.find((m: { email: string }) => m.email === reviewer.email);
    await boss.call("PATCH", `/members/${id}`, { role: "member" });
    const add = await reviewer.call("POST", "/apps", { name: "X", riskTier: "team", inspectionId: read.body.id });
    expect(add.status).toBe(403);
  });
});

describe("invitations", () => {
  it("don't hand the link to the admin when a mail service is set up but fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const own = await newOrganization("Mail");
    const admin = await join(own.id, "admin");
    const { cookie } = admin;
    const failing = { ...config, resendApiKey: "k" };
    const server = createServer({
      db,
      auth,
      config: failing,
      github: createGitHub(github.config),
      entra: createEntra(),
    });
    vi.stubGlobal("fetch", async () => new Response("no", { status: 429 }));
    const res = await server.request("/api/v1/invitations", {
      method: "POST",
      headers: { cookie, origin: config.baseUrl, "content-type": "application/json" },
      body: JSON.stringify({ email: uniqueEmail(), role: "admin" }),
    });
    expect(res.status).toBe(503);
    expect(await res.text()).not.toMatch(/invite#/);
    expect((await admin.call("GET", "/invitations")).body).toEqual([]);
  });
});

describe("a busy server", () => {
  it("reads one repo at a time, and turns people away when too many wait", async () => {
    const queue = oneAtATime(2);
    let running = 0;
    let most = 0;
    const job = async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return "done";
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => queue(job)));
    expect(most).toBe(1);
    expect(results).toEqual(["done", "done", "done", null, null]);
    await expect(queue(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await queue(job)).toBe("done");
  });
});

describe("the log", () => {
  it("never holds the values of a failed query", async () => {
    const error = await db
      .insert(schema.user)
      .values({ id: "x\u0000", name: "n", email: "private@example.com" })
      .catch((e: unknown) => e);
    expect(String(error)).toContain("private@example.com");
    expect(describeError(error)).toMatch(/^Database error/);
    expect(describeError(error)).not.toContain("private@example.com");
  });
});
