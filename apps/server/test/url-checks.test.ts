import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { CHECK_ADDRESS } from "@palouse/core";
import { schema } from "@palouse/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Checker, checkInProcess } from "../src/check-process.ts";
import { createCheckWorker } from "../src/check-worker.ts";
import { config } from "../src/config.ts";
import { handlers } from "../src/jobs.ts";
import { type Client, checks, db, githubClient, join, newOrganization, ownerDb } from "./helpers.ts";

const part = { ok: true, ms: 5, error: null };
const problem = (rule: string, more = {}) => ({
  rule,
  about: "",
  severity: "medium",
  title: "Something is missing",
  message: "Add it",
  path: "https://app.example/",
  ...more,
});
const answer = (problems: object[] = [], more = {}) => ({
  error: null,
  page: part,
  scripts: part,
  problems,
  notes: ["Nobody looked at the app's source."],
  files: 2,
  ...more,
});
const HEADERS = problem("palouse-security-headers");
const KEY = problem("palouse-service-key-live", { about: "Stripe", severity: "critical" });

let run: Checker;
let asked: string[] = [];
const worker = createCheckWorker({
  db,
  check: (url, signal) => {
    // All test files share one queue.
    if (/^https:\/\/app\d+\.example/.test(url)) asked.push(url);
    return run(url, signal);
  },
});
const gives = (...args: Parameters<typeof answer>) => {
  run = async () => answer(...args);
};
let orgId: string;
let admin: Client;
let member: Client;
beforeAll(async () => {
  orgId = (await newOrganization("Checks")).id;
  admin = (await join(orgId, "admin")).call;
  member = (await join(orgId, "member")).call;
  checks.onCheck = worker.wake;
});
afterAll(() => {
  checks.onCheck = () => {};
});
beforeEach(() => {
  asked = [];
  gives();
});

let made = 0;
const address = () => `https://app${++made}.example/`;
const addApp = async (deployedUrl: string | null = address()) => {
  const input = { name: "Live", riskTier: "team", ...(deployedUrl ? { deployedUrl, urlAuthorized: true } : {}) };
  return (await admin("POST", "/apps", input)).body.id as string;
};
const app = async (id: string) => (await admin("GET", `/apps/${id}`)).body;
const check = async (id: string) => {
  const res = await admin("POST", `/apps/${id}/checks`);
  expect(res.status).toBe(202);
  await worker.idle();
  return (await admin("GET", `/scans/${res.body.id}`)).body;
};
const open = async (id: string) =>
  (await admin("GET", `/findings?state=open&appId=${id}`)).body.findings.map((f: { title: string }) => f.title);

describe("a check of a live address", () => {
  it("runs only when someone asks, and never looks like a scan of the code", async () => {
    const id = await addApp();
    await worker.wake();
    await worker.idle();
    expect(asked).toEqual([]);
    const done = await check(id);
    expect(done).toMatchObject({ kind: "url", status: "done", repo: null, scheduled: false, files: 2 });
    expect(asked).toEqual([done.url]);
    expect(await app(id)).toMatchObject({
      status: "not_scanned",
      sourceKind: "url",
      lastScan: null,
      lastCheck: { id: done.id, status: "done" },
    });
  });

  it("opens findings, and closes them when they're gone", async () => {
    const id = await addApp();
    gives([HEADERS, KEY]);
    expect(await check(id)).toMatchObject({ counts: { critical: 1, medium: 1, opened: 2 } });
    const [first] = (await admin("GET", `/findings?state=open&appId=${id}`)).body.findings;
    expect((await admin("GET", `/findings/${first.id}`)).body).toMatchObject({
      category: "secrets",
      reach: "live",
      sourceUrl: "https://app.example/",
      snippet: null,
    });
    // The build gave the script another name. It's still the same key.
    gives([{ ...KEY, path: "https://app.example/new.js" }]);
    expect(await check(id)).toMatchObject({ counts: { critical: 1, medium: 0, opened: 0, resolved: 1 } });
    expect((await admin("GET", `/findings/${first.id}`)).body.path).toBe("https://app.example/new.js");
  });

  it("doesn't count as a pass when the app is down or part of it couldn't be read", async () => {
    const id = await addApp();
    gives([HEADERS, KEY]);
    await check(id);
    gives([], { error: "The address didn't answer." });
    expect(await check(id)).toMatchObject({ status: "failed", error: "The address didn't answer.", counts: null });
    expect(await open(id)).toHaveLength(2);
    // The headers were read, so that one is fixed. The scripts weren't, so nobody knows about the key.
    gives([], { scripts: { ok: false, ms: 1, error: "1 script couldn't be read" } });
    expect(await check(id)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^1 script couldn't be read, so this check isn't complete/),
      counts: { critical: 1, medium: 0 },
    });
    expect((await app(id)).status).toBe("not_scanned");
  });

  it("doesn't trust what comes back", async () => {
    const id = await addApp();
    for (const bad of [null, "nope", answer([problem("something-else")]), answer([{ ...KEY, path: "javascript:1" }])]) {
      run = async () => bad;
      expect(await check(id)).toMatchObject({ status: "failed", error: "The check's results couldn't be read" });
    }
    run = async () => {
      throw new Error("with a private detail");
    };
    const failed = await check(id);
    expect(failed).toMatchObject({ status: "failed" });
    expect(failed.error).not.toMatch(/private/);
  });

  it("needs an address, and someone who may change the app", async () => {
    expect((await admin("POST", `/apps/${await addApp(null)}/checks`)).status).toBe(409);
    const id = await addApp();
    expect((await member("POST", `/apps/${id}/checks`)).status).toBe(403);
    await admin("PATCH", `/apps/${id}`, { retired: true });
    expect((await admin("POST", `/apps/${id}/checks`)).status).toBe(409);
    expect(asked).toEqual([]);
  });

  it("isn't done when the confirmation is missing or the address changed while it waited", async () => {
    const id = await addApp();
    await ownerDb.update(schema.app).set({ urlAuthorizedAt: null }).where(eq(schema.app.id, id));
    expect((await admin("POST", `/apps/${id}/checks`)).status).toBe(409);
    await ownerDb.update(schema.app).set({ urlAuthorizedAt: new Date() }).where(eq(schema.app.id, id));

    checks.onCheck = () => {};
    const waiting = (await admin("POST", `/apps/${id}/checks`)).body;
    expect((await admin("POST", `/apps/${id}/checks`)).body.id).toBe(waiting.id);
    // Without the confirmation, the address can't be changed at all.
    expect((await admin("PATCH", `/apps/${id}`, { deployedUrl: address() })).status).toBe(400);
    await admin("PATCH", `/apps/${id}`, { deployedUrl: address(), urlAuthorized: true });
    checks.onCheck = worker.wake;
    worker.wake();
    await worker.idle();
    expect(asked).toEqual([]);
    expect((await admin("GET", `/scans/${waiting.id}`)).body).toMatchObject({ status: "failed" });
    // It was about the old address.
    expect((await app(id)).lastCheck).toBeNull();
  });

  it("says nothing about the new address when it changes during the check", async () => {
    const id = await addApp();
    run = async () => {
      await admin("PATCH", `/apps/${id}`, { deployedUrl: address(), urlAuthorized: true });
      return answer([KEY]);
    };
    expect(await check(id)).toMatchObject({ status: "failed", error: expect.stringMatching(/address was changed/) });
    expect(await open(id)).toEqual([]);
  });

  it("can wait beside a scan of the code, and is limited", async () => {
    const id = await addApp();
    for (let i = 0; i < 10; i++) await check(id);
    expect((await admin("POST", `/apps/${id}/checks`)).status).toBe(429);
  });
});

describe("when the address is removed", () => {
  const remove = (id: string) => admin("PATCH", `/apps/${id}`, { deployedUrl: null });
  const clear = (id: string, call = admin) => call("POST", `/apps/${id}/findings/clear`);

  it("says what can't be checked again, and lets someone who may edit the app clear it", async () => {
    const id = await addApp();
    gives([HEADERS, KEY]);
    await check(id);
    expect((await app(id)).leftFindings).toBeNull();
    expect((await clear(id)).status).toBe(409);
    expect(await open(id)).toHaveLength(2);

    await remove(id);
    // Nothing is cleared until someone decides.
    expect(await app(id)).toMatchObject({ leftFindings: { count: 2, keys: 1 }, openFindings: { critical: 1 } });
    expect((await member("GET", `/apps/${id}`)).body.leftFindings).toBeNull();
    expect((await clear(id, member)).status).toBe(403);
    expect(await open(id)).toHaveLength(2);

    expect((await clear(id)).body).toEqual({ cleared: 2 });
    expect(await open(id)).toEqual([]);
    expect(await app(id)).toMatchObject({ leftFindings: null });
    const { findings } = (await admin("GET", `/findings?state=cleared&appId=${id}`)).body;
    expect(findings).toHaveLength(2);
    expect((await admin("GET", `/findings?state=resolved&appId=${id}`)).body.findings).toEqual([]);
    const { events } = (await admin("GET", `/findings/${findings[0].id}`)).body;
    expect(events.map((e: { type: string }) => e.type)).toEqual(["cleared", "opened"]);
    const log = await ownerDb
      .select()
      .from(schema.auditEvent)
      .where(and(eq(schema.auditEvent.organizationId, orgId), eq(schema.auditEvent.action, "app.findings_cleared")));
    expect(log).toMatchObject([{ after: { cleared: 2 } }]);
    expect((await clear(id)).body).toEqual({ cleared: 0 });

    // The same problem at the next address opens it again.
    await admin("PATCH", `/apps/${id}`, { deployedUrl: address(), urlAuthorized: true });
    gives([KEY]);
    expect(await check(id)).toMatchObject({ counts: { critical: 1, opened: 1 } });
    expect(await open(id)).toHaveLength(1);
  });

  it("leaves findings in the code alone", async () => {
    const id = await addApp();
    gives([HEADERS]);
    await check(id);
    const [live] = await ownerDb.select().from(schema.finding).where(eq(schema.finding.appId, id));
    if (!live) throw new Error("No finding");
    const { id: _, ...rest } = live;
    await ownerDb
      .insert(schema.finding)
      .values({ ...rest, fingerprint: "code", title: "In the code", tools: ["palouse"] });
    await remove(id);
    expect((await clear(id)).body).toEqual({ cleared: 1 });
    expect(await open(id)).toEqual(["In the code"]);
  });
});

describe("the weekly check", () => {
  const planned = (appId: string) =>
    ownerDb
      .select()
      .from(schema.job)
      .where(and(eq(schema.job.type, CHECK_ADDRESS), sql`${schema.job.payload}->>'appId' = ${appId}`));
  /** Runs it as if the week were over. */
  const later = async (appId: string, scanId: string) => {
    const [job] = (await planned(appId)).filter((j) => j.payload.scanId === scanId);
    if (!job) throw new Error("Nothing was planned");
    const handler = handlers(db, config, githubClient, worker.wake)[CHECK_ADDRESS];
    await handler?.({ ...job, attempt: 1 }, new AbortController().signal);
    await worker.idle();
  };
  const news = async () => (await admin("GET", "/notifications")).body.notifications.length as number;

  it("follows each check, a week later, and is only news when something changed", async () => {
    const id = await addApp();
    const first = await check(id);
    const [job] = await planned(id);
    const days = ((job?.runAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    const before = await news();
    await later(id, first.id);
    const second = (await app(id)).lastCheck;
    expect(second).toMatchObject({ scheduled: true, requestedBy: null, status: "done" });
    expect(asked).toHaveLength(2);
    expect(await planned(id)).toHaveLength(2);
    // The older plan does nothing now, so there's never more than one chain.
    await later(id, first.id);
    expect(asked).toHaveLength(2);
    expect(await news()).toBe(before);
  });

  it("stops when the address changes, until someone asks again", async () => {
    const id = await addApp();
    const first = await check(id);
    await admin("PATCH", `/apps/${id}`, { deployedUrl: address(), urlAuthorized: true });
    await later(id, first.id);
    expect(asked).toHaveLength(1);
    const again = await check(id);
    await admin("PATCH", `/apps/${id}`, { retired: true });
    await later(id, again.id);
    expect(asked).toHaveLength(2);
  });
});

describe("the process that does the check", () => {
  it("has no settings, and can't read files, write or start programs", async () => {
    process.env.ONLY_FOR_THE_SERVER = "secret";
    const dir = await realpath(await mkdtemp(path(tmpdir(), "palouse-probe-")));
    const probe = path(dir, "probe.mjs");
    await writeFile(
      probe,
      `import fs from "node:fs"; import cp from "node:child_process"; import wt from "node:worker_threads";
       const blocked = (f) => { try { f(); return "allowed"; } catch (e) { return e.code; } };
       process.stdout.write(JSON.stringify({
         env: Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING"),
         read: blocked(() => fs.readFileSync("/etc/hosts")),
         write: blocked(() => fs.writeFileSync(${JSON.stringify(path(dir, "x"))}, "x")),
         start: blocked(() => cp.execFileSync("true")),
         worker: blocked(() => new wt.Worker("1", { eval: true })),
       }));`,
    );
    const denied = "ERR_ACCESS_DENIED";
    expect(await checkInProcess(probe, probe)("https://app.example/", AbortSignal.timeout(10_000))).toEqual({
      env: [],
      read: denied,
      write: denied,
      start: denied,
      worker: denied,
    });
  });

  it("runs the real check, which stays away from the server's own network", async () => {
    for (const url of ["https://127.0.0.1/", "http://169.254.169.254/latest/meta-data", "https://localhost/"]) {
      expect(await checkInProcess()(url, AbortSignal.timeout(15_000)), url).toMatchObject({
        error: expect.stringMatching(/public internet/),
        problems: [],
      });
    }
  });

  it("is stopped when time is up", async () => {
    const dir = await realpath(await mkdtemp(path(tmpdir(), "palouse-probe-")));
    await writeFile(path(dir, "slow.mjs"), "setInterval(() => {}, 1000)");
    const slow = checkInProcess(path(dir, "slow.mjs"), path(dir, "slow.mjs"));
    await expect(slow("https://app.example/", AbortSignal.timeout(300))).rejects.toThrow();
  });
});
