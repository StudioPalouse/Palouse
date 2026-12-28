import { createHmac, randomUUID } from "node:crypto";
import { schema } from "@palouse/db";
import { and, eq, like } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.ts";
import { createJobs, handlers } from "../src/jobs.ts";
import { repos } from "./fake-github.ts";
import {
  type Client,
  db,
  github,
  githubClient,
  HOOK_SECRET,
  join,
  newOrganization,
  ownerDb,
  server,
} from "./helpers.ts";

const { CHECK_CONNECTION, CHECK_REPO } = await import("@palouse/core");
const { [CHECK_CONNECTION]: account, [CHECK_REPO]: repo } = handlers(db, config, githubClient);
const jobs = createJobs({ db, handlers: { [CHECK_CONNECTION]: account, [CHECK_REPO]: repo } as never });
const work = async () => {
  jobs.wake();
  await jobs.idle();
};

const sign = (body: string, secret = HOOK_SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
async function send(
  event: string,
  message: object,
  { delivery = randomUUID() as string, signature }: { delivery?: string; signature?: string | null } = {},
) {
  const body = JSON.stringify(message);
  const signed = signature === undefined ? sign(body) : signature;
  const res = await server.request("/api/v1/hooks/github", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": delivery,
      ...(signed === null ? {} : { "x-hub-signature-256": signed }),
    },
    body,
  });
  return res.status;
}
const about = (delivery: string) =>
  ownerDb
    .select()
    .from(schema.job)
    .where(like(schema.job.key, `github:${delivery}:%`));

/** An organization that connected this GitHub account and has an app from this repo. */
async function customer(installationId: string, login: string, repoId: string, isPrivate = true) {
  const org = await newOrganization("Hooks");
  const admin = (await join(org.id, "admin")).call;
  const [connection] = await ownerDb
    .insert(schema.sourceConnection)
    .values({
      organizationId: org.id,
      provider: "github",
      installationId,
      accountLogin: login,
      accountType: "Organization",
    })
    .returning();
  const app = (await admin("POST", "/apps", { name: "From GitHub", riskTier: "team" })).body;
  await ownerDb.insert(schema.appSource).values({
    organizationId: org.id,
    appId: app.id,
    provider: "github",
    repoId,
    fullName: `${login}/old-name`,
    private: isPrivate,
    branch: "main",
    folder: "",
    commit: "c0ffee",
    detected: { builder: { value: "unknown", evidence: [] }, systems: [] } as never,
    readAt: new Date(),
  });
  const source = async () => (await admin("GET", `/apps/${app.id}`)).body.source;
  return { id: org.id, admin, connectionId: connection?.id ?? "", appId: app.id as string, source };
}
const connection = async (call: Client) => (await call("GET", "/connections")).body.connections[0];
const actions = async (call: Client, action: string) =>
  (await call("GET", "/audit")).body.filter((e: { action: string }) => e.action === action);
const deleted = (id: number) => ({ action: "deleted", installation: { id } });
const renamed = (repoId: number, installation = 7101) => ({
  action: "renamed",
  installation: { id: installation },
  repository: { id: repoId, full_name: "someone/made-this-up" },
});

let one: Awaited<ReturnType<typeof customer>>;
let two: Awaited<ReturnType<typeof customer>>;
let other: Awaited<ReturnType<typeof customer>>;
beforeAll(async () => {
  // Two customers can connect the same account.
  one = await customer("7101", "ridgeline", "101");
  two = await customer("7101", "ridgeline", "102");
  other = await customer("7102", "acme", "202");
});
beforeEach(() => void github.reinstall("7101"));

describe("a message that isn't from GitHub", () => {
  it("does nothing when it's forged, changed or not signed", async () => {
    const delivery = randomUUID();
    const body = deleted(7101);
    for (const signature of [
      null,
      "",
      "sha256=",
      "sha256=zz",
      sign(JSON.stringify(body), "another secret"),
      sign(JSON.stringify(deleted(7102))),
      sign(JSON.stringify(body)).replace("sha256=", "sha1="),
    ]) {
      expect(await send("installation", body, { delivery, signature })).toBe(401);
    }
    expect(await about(delivery)).toEqual([]);
  });

  it("does nothing when it's signed but makes no sense", async () => {
    const delivery = randomUUID();
    for (const [event, message] of [
      ["installation", {}],
      ["installation", { action: "deleted", installation: { id: "7101' or true" } }],
      ["installation", { action: "created", installation: { id: 7101 } }],
      ["repository", { action: "renamed", installation: { id: 7101 } }],
      ["repository", { ...renamed(101), action: "edited" }],
      ["star", renamed(101)],
    ] as const) {
      expect(await send(event, message, { delivery })).toBe(202);
    }
    expect(await send("installation", deleted(7101), { delivery: "not an id" })).toBe(202);
    expect(await about(delivery)).toEqual([]);
  });
});

it("does the work of a message once, however often GitHub sends it", async () => {
  const delivery = randomUUID();
  expect(await send("repository", renamed(101), { delivery })).toBe(202);
  await work();
  const first = await about(delivery);
  expect(first).toMatchObject([{ status: "done", organizationId: one.id }]);
  expect(await send("repository", renamed(101), { delivery })).toBe(202);
  expect(await send("repository", renamed(101), { delivery: delivery.toUpperCase() })).toBe(202);
  await work();
  expect(await about(delivery)).toEqual(first);
});

it("reaches only the customers that connected that account", async () => {
  const delivery = randomUUID();
  // This repo is another customer's, so an installation that isn't theirs can't say anything about it.
  await send("repository", renamed(202, 7101), { delivery });
  await send("installation", deleted(424242), { delivery });
  expect(await about(delivery)).toEqual([]);
  await send("installation", deleted(7101), { delivery });
  expect((await about(delivery)).map((j) => j.organizationId).sort()).toEqual([one.id, two.id].sort());
  // Ids only. Nothing that GitHub wrote is kept.
  for (const job of await about(delivery)) expect(Object.keys(job.payload)).toEqual(["connectionId"]);
  await work();
  expect(await connection(other.admin)).toMatchObject({ removedAt: null });
});

describe("what happens to an account", () => {
  it("shows as removed when it's uninstalled or paused, tells the admins once, and comes back", async () => {
    github.uninstall("7101");
    await send("installation", { action: "suspend", installation: { id: 7101 } });
    await send("installation", deleted(7101));
    await work();
    for (const { admin } of [one, two]) {
      expect(await connection(admin)).toMatchObject({ account: "ridgeline", removedAt: expect.any(String) });
      const news = (await admin("GET", "/notifications")).body.notifications;
      expect(news.filter((n: { type: string }) => n.type === "connection_removed")).toMatchObject([
        { detail: "ridgeline" },
      ]);
      expect(await actions(admin, "connection.lost")).toHaveLength(1);
    }
    github.reinstall("7101");
    await send("installation", { action: "unsuspend", installation: { id: 7101 } });
    await work();
    expect(await connection(one.admin)).toMatchObject({ removedAt: null });
    expect(await actions(one.admin, "connection.restored")).toHaveLength(1);
  });

  it("believes GitHub and not the message", async () => {
    await send("installation", deleted(7101));
    await work();
    expect(await connection(one.admin)).toMatchObject({ removedAt: null });
  });

  it("tries again when GitHub doesn't answer", async () => {
    const delivery = randomUUID();
    github.limit(true);
    await send("installation", deleted(7101), { delivery });
    await work();
    github.limit(false);
    const tried = (await about(delivery)).find((j) => j.organizationId === one.id);
    expect(tried).toMatchObject({ status: "queued", attempts: 1, error: "GitHub didn't answer" });
    expect(await connection(one.admin)).toMatchObject({ removedAt: null });
  });
});

describe("what happens to a repo", () => {
  it("takes its new name from GitHub, and records it", async () => {
    await ownerDb
      .update(schema.appSource)
      .set({ fullName: "ridgeline/old-name" })
      .where(eq(schema.appSource.appId, one.appId));
    const before = (await actions(one.admin, "app.repo_changed")).length;
    await send("repository", renamed(101));
    await work();
    expect(await one.source()).toMatchObject({ fullName: "ridgeline/invoice-matcher", problem: null });
    const events = await actions(one.admin, "app.repo_changed");
    expect(events).toHaveLength(before + 1);
    expect(events[0]).toMatchObject({ after: { repo: "ridgeline/invoice-matcher" } });
  });

  it("says when Palouse can't read it anymore, and when it can again", async () => {
    const kept = repos["ridgeline/tools"];
    delete repos["ridgeline/tools"];
    await send("installation_repositories", {
      action: "removed",
      installation: { id: 7101 },
      repositories_removed: [{ id: 102 }],
    });
    await work();
    expect(await two.source()).toMatchObject({ problem: "gone" });
    expect(await one.source()).toMatchObject({ problem: null });
    if (kept) repos["ridgeline/tools"] = kept;
    await send("installation_repositories", {
      action: "added",
      installation: { id: 7101 },
      repositories_added: [{ id: 102 }],
    });
    await work();
    expect(await two.source()).toMatchObject({ problem: null, fullName: "ridgeline/tools" });
  });

  it("has to be linked again when it was public and is private now, and keeps its new name to itself", async () => {
    await ownerDb
      .update(schema.appSource)
      .set({ private: false, fullName: "ridgeline/was-public" })
      .where(and(eq(schema.appSource.organizationId, one.id), eq(schema.appSource.appId, one.appId)));
    await send("repository", { ...renamed(101), action: "privatized" });
    await work();
    expect(await one.source()).toMatchObject({ problem: "private", fullName: "ridgeline/was-public" });
  });
});
