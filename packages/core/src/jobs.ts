import { type Db, schema, type Tx, withScope } from "@palouse/db";
import { and, asc, eq, inArray, lt, lte, min, or, type SQL, sql } from "drizzle-orm";

const { job, organization } = schema;

/** Longer than a job may run (see apps/server/src/jobs.ts), so one is never run twice at once. */
const LEASE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const MAX_WAIT = 6 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `attempt` tells this try apart from an earlier one that was given up on. */
export type Job = {
  id: string;
  /** Null for work that belongs to Palouse itself, like the daily clean-up. */
  organizationId: string | null;
  type: string;
  payload: Record<string, string>;
  attempt: number;
};

/**
 * Adds work for later, in the caller's transaction, so it only happens if the change it belongs to is saved.
 * The payload holds ids and nothing else: whoever runs the job reads the rest then, as it is by that time.
 * With a key, the same work is only added once.
 */
export async function addJob(
  tx: Tx,
  input: {
    organizationId: string | null;
    type: string;
    payload?: Record<string, string>;
    runAt?: Date;
    key?: string;
  },
): Promise<boolean> {
  const payload = input.payload ?? {};
  if (!Object.values(payload).every((value) => UUID.test(value))) throw new Error("A job's payload can only hold ids");
  const added = await tx
    .insert(job)
    .values({
      organizationId: input.organizationId,
      type: input.type,
      payload,
      runAt: input.runAt ?? new Date(),
      ...(input.key ? { key: input.key } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: job.id });
  return added.length > 0;
}

/** Adds the job for one due time, however many servers ask and however often. */
export const addScheduled = (db: Db, type: string, due: Date) =>
  withScope(db, { worker: true }, (tx) =>
    addJob(tx, { organizationId: null, type, runAt: due, key: `${type}:${due.toISOString()}` }),
  );

const scopeOf = (organizationId: string | null) => (organizationId ? { organizationId } : ({ worker: true } as const));
const here = (organizationId: string | null) =>
  organizationId ? eq(job.organizationId, organizationId) : sql`${job.organizationId} is null`;

/** Takes the job that has been due longest, or one whose server disappeared. Leaves kinds this server doesn't know. */
export async function claimJob(db: Db, types: string[]): Promise<Job | null> {
  for (;;) {
    const now = new Date();
    const free = and(
      inArray(job.type, types),
      or(and(eq(job.status, "queued"), lte(job.runAt, now)), and(eq(job.status, "running"), lt(job.leaseUntil, now))),
    );
    const waiting = await withScope(db, { worker: true }, (tx) =>
      tx
        .select({ id: job.id, organizationId: job.organizationId })
        .from(job)
        .where(free)
        .orderBy(asc(job.runAt), asc(job.id))
        .limit(10),
    );
    if (!waiting.length) return null;
    // Each one is taken here, put off, stopped, or already taken by another server, so this comes to an end.
    for (const { id, organizationId } of waiting) {
      const taken = await take(db, id, organizationId, free);
      if (taken) return taken;
    }
  }
}

const take = (db: Db, id: string, organizationId: string | null, free: SQL | undefined): Promise<Job | null> =>
  withScope(db, scopeOf(organizationId), async (tx) => {
    const mine = and(here(organizationId), eq(job.id, id));
    const [row] = await tx
      .update(job)
      .set({
        status: "running",
        attempts: sql`${job.attempts} + 1`,
        leaseUntil: new Date(Date.now() + LEASE_MINUTES * 60_000),
      })
      .where(and(mine, free))
      .returning();
    if (!row) return null;
    if (organizationId) {
      const [org] = await tx.select().from(organization).where(eq(organization.id, organizationId));
      if (!org || org.suspendedAt || org.deletedAt) {
        // Nothing happens for a closed organization. If it opens again, its work carries on.
        await tx
          .update(job)
          .set({
            status: "queued",
            attempts: row.attempts - 1,
            leaseUntil: null,
            runAt: new Date(Date.now() + 86_400_000),
          })
          .where(mine);
        return null;
      }
    }
    if (row.attempts > MAX_ATTEMPTS) {
      await tx
        .update(job)
        .set({
          status: "failed",
          attempts: MAX_ATTEMPTS,
          leaseUntil: null,
          finishedAt: new Date(),
          error: "Palouse stopped each time it ran",
        })
        .where(mine);
      return null;
    }
    return { id, organizationId, type: row.type, payload: row.payload, attempt: row.attempts };
  });

/** Only the server that holds the job may say how it went. */
const held = (j: Job) =>
  and(here(j.organizationId), eq(job.id, j.id), eq(job.status, "running"), eq(job.attempts, j.attempt));

/**
 * Marks it done and saves what it did, both or neither. False when another server has taken it since, and then
 * nothing is saved.
 */
export const finishJob = (db: Db, j: Job, save?: (tx: Tx) => Promise<unknown>): Promise<boolean> =>
  withScope(db, scopeOf(j.organizationId), async (tx) => {
    const done = await tx
      .update(job)
      .set({ status: "done", leaseUntil: null, finishedAt: new Date(), error: null })
      .where(held(j))
      .returning({ id: job.id });
    if (!done.length) return false;
    await save?.(tx);
    return true;
  });

/** Tries again after 1, 4, 16 and 64 minutes, then stops. `error` is in our own words, never what an outside service sent. */
export const failJob = (db: Db, j: Job, error: string) =>
  withScope(db, scopeOf(j.organizationId), (tx) => {
    const last = j.attempt >= MAX_ATTEMPTS;
    const wait = Math.min(MAX_WAIT, 60_000 * 4 ** (j.attempt - 1));
    return tx
      .update(job)
      .set({
        status: last ? "failed" : "queued",
        error,
        leaseUntil: null,
        ...(last ? { finishedAt: new Date() } : { runAt: new Date(Date.now() + wait) }),
      })
      .where(held(j));
  });

/** Hands it back when the server stops. That doesn't count as a try. */
export const releaseJob = (db: Db, j: Job) =>
  withScope(db, scopeOf(j.organizationId), (tx) =>
    tx
      .update(job)
      .set({ status: "queued", attempts: j.attempt - 1, leaseUntil: null })
      .where(held(j)),
  );

export async function nextJobAt(db: Db, types: string[]): Promise<Date | null> {
  const [row] = await withScope(db, { worker: true }, (tx) =>
    tx
      .select({ at: min(job.runAt) })
      .from(job)
      .where(and(eq(job.status, "queued"), inArray(job.type, types))),
  );
  return row?.at ?? null;
}
