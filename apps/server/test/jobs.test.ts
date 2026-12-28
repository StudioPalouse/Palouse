import { addJob, addScheduled, claimJob, deleteExpired, failJob, finishJob } from "@palouse/core";
import { schema, withScope } from "@palouse/db";
import { eq, inArray } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.ts";
import { createJobs, type Handler, handlers, JobError, lastDue, SCHEDULES } from "../src/jobs.ts";
import { db, githubClient, newOrganization, ownerDb } from "./helpers.ts";

let org: { id: string };
beforeAll(async () => {
  org = await newOrganization("Jobs");
});
afterEach(() => void vi.restoreAllMocks());

/** Every test has a kind of its own, so they don't pick up each other's work. */
const kind = () => `test_${crypto.randomUUID()}`;
const add = (type: string, more: { runAt?: Date; key?: string; payload?: Record<string, string> } = {}) =>
  withScope(db, { organizationId: org.id }, (tx) => addJob(tx, { organizationId: org.id, type, ...more }));
const rows = (type: string) => ownerDb.select().from(schema.job).where(eq(schema.job.type, type));
const only = async (type: string) => {
  const [row, ...others] = await rows(type);
  if (!row || others.length) throw new Error("Expected one job");
  return row;
};
const set = (type: string, values: Partial<typeof schema.job.$inferInsert>) =>
  ownerDb.update(schema.job).set(values).where(eq(schema.job.type, type));
const teamNamed = (name: string) => ownerDb.select().from(schema.team).where(eq(schema.team.name, name));
/** A job that changes something, so that doing it twice would show. */
const makesTeam =
  (name: string): Handler =>
  async (job) =>
  (tx) =>
    tx.insert(schema.team).values({ organizationId: job.organizationId ?? "", name });
const past = () => new Date(Date.now() - 1000);

describe("a background job", () => {
  it("runs once, and saves its work with it", async () => {
    const type = kind();
    await add(type);
    const jobs = createJobs({ db, handlers: { [type]: makesTeam(type) } });
    jobs.wake();
    expect(jobs.busy()).toBe(true);
    await jobs.idle();
    jobs.wake();
    await jobs.idle();
    expect(await only(type)).toMatchObject({ status: "done", attempts: 1 });
    expect(await teamNamed(type)).toHaveLength(1);
    expect(jobs.busy()).toBe(false);
  });

  it("waits until it's due, and keeps the server up when that's soon", async () => {
    const type = kind();
    await add(type, { runAt: new Date(Date.now() + 60_000) });
    const jobs = createJobs({ db, handlers: { [type]: makesTeam(type) } });
    jobs.wake();
    await jobs.idle();
    expect((await only(type)).status).toBe("queued");
    expect(jobs.busy()).toBe(true);
    await set(type, { runAt: new Date(Date.now() + 3_600_000) });
    jobs.wake();
    await jobs.idle();
    expect(jobs.busy()).toBe(false);
  });

  it("is only added if the change it belongs to is saved, and once for each key", async () => {
    const type = kind();
    await withScope(db, { organizationId: org.id }, async (tx) => {
      await addJob(tx, { organizationId: org.id, type });
      throw new Error("Changed my mind");
    }).catch(() => {});
    expect(await rows(type)).toEqual([]);
    expect(await Promise.all([add(type, { key: "one" }), add(type, { key: "one" })])).toEqual(
      expect.arrayContaining([true, false]),
    );
    expect(await rows(type)).toHaveLength(1);
  });

  it("holds ids and nothing else", async () => {
    await expect(add(kind(), { payload: { app: crypto.randomUUID() } })).resolves.toBe(true);
    await expect(add(kind(), { payload: { token: "ghp_abc" } })).rejects.toThrow("only hold ids");
  });

  it("is tried again, waiting longer each time, then stops", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const type = kind();
    await add(type);
    let tries = 0;
    const jobs = createJobs({
      db,
      handlers: {
        [type]: async () => {
          tries++;
          if (tries === 5) throw new JobError("The other side said no");
          throw new Error("leaked detail");
        },
      },
    });
    for (const minutes of [1, 4, 16, 64]) {
      jobs.wake();
      await jobs.idle();
      const row = await only(type);
      expect(row).toMatchObject({ status: "queued", error: "It stopped with an error" });
      expect(Math.round((row.runAt.getTime() - Date.now()) / 60_000)).toBe(minutes);
      await set(type, { runAt: past() });
    }
    jobs.wake();
    await jobs.idle();
    expect(await only(type)).toMatchObject({ status: "failed", attempts: 5, error: "The other side said no" });
    await set(type, { runAt: past() });
    jobs.wake();
    await jobs.idle();
    expect(tries).toBe(5);
    expect(log).toHaveBeenCalledTimes(4);
  });

  it("goes back when the server stops halfway, and the next server does it once", async () => {
    const type = kind();
    await add(type);
    let begun = () => {};
    const started = new Promise<void>((resolve) => {
      begun = resolve;
    });
    let release = () => {};
    const first = createJobs({
      db,
      handlers: {
        [type]: async (job, signal) => {
          begun();
          // Ignores the signal, like a library that can't be stopped.
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          expect(signal.aborted).toBe(true);
          return makesTeam(type)(job, signal);
        },
      },
    });
    first.wake();
    await started;
    await first.stop();
    expect(await only(type)).toMatchObject({ status: "queued", attempts: 0 });
    const second = createJobs({ db, handlers: { [type]: makesTeam(type) } });
    second.wake();
    await second.idle();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await only(type)).toMatchObject({ status: "done", attempts: 1 });
    expect(await teamNamed(type)).toHaveLength(1);
  });

  it("is taken over when a server disappears, and the first one can't save any more", async () => {
    const type = kind();
    await add(type);
    const lost = await claimJob(db, [type]);
    if (!lost) throw new Error("Nothing to claim");
    expect(await claimJob(db, [type])).toBeNull();
    await set(type, { leaseUntil: past() });
    const again = await claimJob(db, [type]);
    expect(again).toMatchObject({ id: lost.id, attempt: 2 });
    let saved = false;
    expect(await finishJob(db, lost, async () => (saved = true))).toBe(false);
    await failJob(db, lost, "Too late");
    expect(saved).toBe(false);
    expect((await only(type)).status).toBe("running");
  });

  it("stops after five servers disappeared while running it", async () => {
    const type = kind();
    await add(type);
    for (let i = 0; i < 5; i++) {
      expect(await claimJob(db, [type])).not.toBeNull();
      await set(type, { leaseUntil: past() });
    }
    expect(await claimJob(db, [type])).toBeNull();
    expect(await only(type)).toMatchObject({ status: "failed", attempts: 5 });
  });

  it("stays queued if saving fails, with nothing half done", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const type = kind();
    await add(type);
    const jobs = createJobs({
      db,
      handlers: {
        [type]: async (job, signal) => async (tx) => {
          await (await makesTeam(type)(job, signal))?.(tx);
          throw new Error("Lost the connection");
        },
      },
    });
    jobs.wake();
    await jobs.idle();
    expect((await only(type)).status).toBe("queued");
    expect(await teamNamed(type)).toEqual([]);
  });

  it("goes to one server when several ask at once", async () => {
    const type = kind();
    await Promise.all(Array.from({ length: 6 }, () => add(type)));
    const claimed = (await Promise.all(Array.from({ length: 10 }, () => claimJob(db, [type])))).flatMap((j) =>
      j ? [j.id] : [],
    );
    expect(new Set(claimed).size).toBe(claimed.length);
    while (true) {
      const job = await claimJob(db, [type]);
      if (!job) break;
      claimed.push(job.id);
    }
    expect(new Set(claimed).size).toBe(6);
    expect(claimed).toHaveLength(6);
  });

  it("waits while its organization is closed, without using up tries", async () => {
    const closed = await newOrganization("Closed");
    const type = kind();
    await withScope(db, { organizationId: closed.id }, (tx) => addJob(tx, { organizationId: closed.id, type }));
    await ownerDb
      .update(schema.organization)
      .set({ suspendedAt: new Date() })
      .where(eq(schema.organization.id, closed.id));
    expect(await claimJob(db, [type])).toBeNull();
    const row = await only(type);
    expect(row).toMatchObject({ status: "queued", attempts: 0 });
    expect(row.runAt.getTime()).toBeGreaterThan(Date.now() + 3_600_000);
  });

  it("is left alone by a server that doesn't know its kind", async () => {
    const type = kind();
    await add(type);
    const jobs = createJobs({ db, handlers: { [kind()]: makesTeam("x") } });
    jobs.wake();
    await jobs.idle();
    expect((await only(type)).status).toBe("queued");
  });
});

describe("scheduled work", () => {
  it("is due at the same moment for every server", () => {
    const daily = { type: "x", everyMinutes: 1440, from: 540 };
    expect(lastDue(daily, new Date("2026-12-26T09:00:00Z")).toISOString()).toBe("2026-12-26T09:00:00.000Z");
    expect(lastDue(daily, new Date("2026-12-26T08:59:59Z")).toISOString()).toBe("2026-12-25T09:00:00.000Z");
    const hourly = { type: "x", everyMinutes: 60, from: 0 };
    expect(lastDue(hourly, new Date("2026-12-26T08:59:59Z")).toISOString()).toBe("2026-12-26T08:00:00.000Z");
  });

  it("runs once for each due time with several servers, and again for the next", async () => {
    const type = kind();
    let runs = 0;
    const make = () =>
      createJobs({
        db,
        handlers: {
          [type]: async () => {
            runs++;
            return undefined;
          },
        },
        schedules: [{ type, everyMinutes: 1440, from: 540 }],
      });
    const servers = [make(), make(), make()];
    for (let i = 0; i < 2; i++) {
      for (const s of servers) s.wake();
      await Promise.all(servers.map((s) => s.idle()));
    }
    expect(runs).toBe(1);
    // The next day, on a server that was off when it was due.
    await addScheduled(db, type, lastDue({ type, everyMinutes: 1440, from: 540 }, new Date(Date.now() - 86_400_000)));
    const later = make();
    later.wake();
    await later.idle();
    expect(runs).toBe(2);
  });

  it("has something to run for every schedule", () => {
    for (const { type } of SCHEDULES) expect(Object.keys(handlers(db, config, githubClient))).toContain(type);
  });

  it("cleans up, including old jobs", async () => {
    const [old, recent, failed] = [kind(), kind(), kind()];
    const days = (n: number) => new Date(Date.now() - n * 86_400_000);
    await ownerDb.insert(schema.job).values([
      { type: old, status: "done", runAt: days(8), finishedAt: days(8) },
      { type: recent, status: "done", runAt: days(6), finishedAt: days(6) },
      { type: failed, status: "failed", runAt: days(60), finishedAt: days(60) },
    ]);
    await deleteExpired(db);
    const left = await ownerDb
      .select()
      .from(schema.job)
      .where(inArray(schema.job.type, [old, recent, failed]));
    expect(left.map((j) => j.type).sort()).toEqual([recent, failed].sort());
  });
});
