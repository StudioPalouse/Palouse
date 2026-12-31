import { type Db, schema, type Tx, withScope } from "@palouse/db";
import { type GitHub, GitHubError } from "@palouse/ingest";
import { and, count, desc, eq, gte } from "drizzle-orm";
import { addJob } from "./jobs.ts";
import { sameCode } from "./release.ts";

const { app, appSource, pullRequest, scan, sourceConnection } = schema;
type Source = typeof appSource.$inferSelect;
type Job = { organizationId: string | null; payload: Record<string, string> };

/** New code on a branch that an app is linked to. */
export const SCAN_PUSH = "scan_push";
/** New code in a pull request into a branch that an app is linked to. */
export const SCAN_PULL = "scan_pull";
/** Someone pressed Re-run on GitHub. */
export const SCAN_AGAIN = "scan_again";
/** Looks again each night, because a flaw can become known without anyone changing the app. */
export const SCAN_NIGHTLY = "scan_nightly";

const DAY = 86_400_000;
/** Night in the US, in hours after midnight UTC. */
const NIGHT = 9;
/** Apart from the limits on people, so that automatic scans can't use those up. Nightly ones are one per app anyway. */
const LIMITS = { push: { app: 10, organization: 200 }, pull_request: { app: 20, organization: 200 } };

export const nextNight = (now: Date): Date => {
  const night = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), NIGHT);
  return new Date(night > now.getTime() ? night : night + DAY);
};

/** Each scan plans the next look at its app. Only the plan of the newest scan does anything, so that's once a night. */
export function planNightly(tx: Tx, at: { organizationId: string; appId: string; scanId: string }) {
  const runAt = nextNight(new Date());
  return addJob(tx, {
    organizationId: at.organizationId,
    type: SCAN_NIGHTLY,
    payload: { appId: at.appId, scanId: at.scanId },
    runAt,
    key: `${SCAN_NIGHTLY}:${at.scanId}:${runAt.toISOString()}`,
  });
}

async function tooMany(tx: Tx, organizationId: string, appId: string, trigger: keyof typeof LIMITS) {
  const since = async (ms: number, id?: string) => {
    const [row] = await tx
      .select({ n: count() })
      .from(scan)
      .where(
        and(
          eq(scan.organizationId, organizationId),
          eq(scan.trigger, trigger),
          gte(scan.createdAt, new Date(Date.now() - ms)),
          id ? eq(scan.appId, id) : undefined,
        ),
      );
    return row?.n ?? 0;
  };
  const most = LIMITS[trigger];
  return (await since(3_600_000, appId)) >= most.app || (await since(DAY)) >= most.organization;
}

/**
 * Puts a scan in the queue that nobody asked for. One that's already waiting will read the newest code, so it does.
 * Says no when there were too many. The nightly scan catches up on what that leaves out.
 */
export async function queueScan(tx: Tx, source: Source, trigger: "push" | "schedule"): Promise<boolean> {
  const { organizationId, appId, repoId, fullName, branch, folder } = source;
  if (trigger === "push") {
    // Someone may be waiting for this one, so it goes ahead of the nightly ones.
    const sooner = await tx
      .update(scan)
      .set({ trigger })
      .where(
        and(
          eq(scan.organizationId, organizationId),
          eq(scan.appId, appId),
          eq(scan.kind, "code"),
          eq(scan.status, "queued"),
          eq(scan.trigger, "schedule"),
        ),
      )
      .returning({ id: scan.id });
    if (sooner.length) return true;
    if (await tooMany(tx, organizationId, appId, "push")) return false;
  }
  const added = await tx
    .insert(scan)
    .values({ organizationId, appId, trigger, repoId, fullName, branch, folder })
    .onConflictDoNothing()
    .returning({ id: scan.id });
  return added.length > 0;
}

/**
 * After GitHub said that a linked branch has new code. A scan that's running may have read the code from before, so
 * the time is kept, and that scan asks for another when it ends. Several quick pushes become one scan of the newest.
 */
export function scanPushed(db: Db, { organizationId, payload }: Job): Promise<boolean> {
  if (!organizationId) return Promise.resolve(false);
  const appId = payload.appId ?? "";
  return withScope(db, { organizationId }, async (tx) => {
    const [source] = await tx
      .update(appSource)
      .set({ pushedAt: new Date() })
      .where(and(eq(appSource.organizationId, organizationId), eq(appSource.appId, appId)))
      .returning();
    return !!source && !(await retired(tx, organizationId, appId)) && queueScan(tx, source, "push");
  });
}

async function queuePull(tx: Tx, source: Source, pull: number): Promise<boolean> {
  const { organizationId, appId, repoId, fullName, branch, folder } = source;
  if (await tooMany(tx, organizationId, appId, "pull_request")) return false;
  const added = await tx
    .insert(scan)
    .values({ organizationId, appId, kind: "pull", trigger: "pull_request", pull, repoId, fullName, branch, folder })
    .onConflictDoNothing()
    .returning({ id: scan.id });
  return added.length > 0;
}

/** After GitHub said that a pull request has new code. Works like a push, for that pull request alone. */
export function scanPull(db: Db, { organizationId, payload }: Job): Promise<boolean> {
  if (!organizationId) return Promise.resolve(false);
  const mine = and(eq(pullRequest.organizationId, organizationId), eq(pullRequest.id, payload.pullId ?? ""));
  return withScope(db, { organizationId }, async (tx) => {
    const [about] = await tx.select().from(pullRequest).where(mine);
    // Held first, as the end of a scan does.
    const source = about && (await lockSource(tx, organizationId, about.appId));
    if (!source) return false;
    await tx.update(pullRequest).set({ pushedAt: new Date() }).where(mine);
    return !(await retired(tx, organizationId, about.appId)) && queuePull(tx, source, about.number);
  });
}

/** Scans the newest code of the same branch or pull request. It works like new code there, with the same limits. */
export function scanAgain(db: Db, { organizationId, payload }: Job): Promise<boolean> {
  if (!organizationId) return Promise.resolve(false);
  return withScope(db, { organizationId }, async (tx) => {
    const [row] = await tx
      .select()
      .from(scan)
      .where(and(eq(scan.organizationId, organizationId), eq(scan.id, payload.scanId ?? "")));
    const source = row && (await lockSource(tx, organizationId, row.appId));
    if (!source || !sameCode(row, source) || (await retired(tx, organizationId, row.appId))) return false;
    return row.pull === null ? queueScan(tx, source, "push") : queuePull(tx, source, row.pull);
  });
}

async function retired(tx: Tx, organizationId: string, appId: string) {
  const [found] = await tx
    .select({ at: app.retiredAt })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), eq(app.id, appId)));
  return !found || found.at !== null;
}

/** Holds the app's repo, so a push can't slip in between the end of a scan and what follows from it. */
export async function lockSource(tx: Tx, organizationId: string, appId: string): Promise<Source | null> {
  const [source] = await tx
    .select()
    .from(appSource)
    .where(and(eq(appSource.organizationId, organizationId), eq(appSource.appId, appId)))
    .for("update");
  return source ?? null;
}

/** What follows from a scan of the code that ended, however it went. */
export async function afterScan(tx: Tx, row: typeof scan.$inferSelect) {
  const { organizationId, appId } = row;
  const source = await lockSource(tx, organizationId, appId);
  // Someone linked something else, and scanning that is up to them.
  if (!source || !sameCode(row, source)) return;
  if (row.pull !== null) {
    const [about] = await tx
      .select({ pushedAt: pullRequest.pushedAt })
      .from(pullRequest)
      .where(
        and(
          eq(pullRequest.organizationId, organizationId),
          eq(pullRequest.appId, appId),
          eq(pullRequest.number, row.pull),
        ),
      );
    const newer = about && row.startedAt && about.pushedAt >= row.startedAt;
    if (newer && !(await retired(tx, organizationId, appId))) await queuePull(tx, source, row.pull);
    return;
  }
  await planNightly(tx, { organizationId, appId, scanId: row.id });
  if (
    source.pushedAt &&
    row.startedAt &&
    source.pushedAt >= row.startedAt &&
    !(await retired(tx, organizationId, appId))
  )
    await queueScan(tx, source, "push");
}

/**
 * The nightly look at one app. It's skipped when a scan would read the same commit and the same list of known flaws,
 * which the scanner renews once it's a day old.
 */
export async function scanNightly(db: Db, github: GitHub, { organizationId, payload }: Job): Promise<boolean> {
  const { appId = "", scanId = "" } = payload;
  if (!organizationId) return false;
  const found = await withScope(db, { organizationId }, async (tx) => {
    const [last] = await tx
      .select()
      .from(scan)
      .where(and(eq(scan.organizationId, organizationId), eq(scan.appId, appId), eq(scan.kind, "code")))
      .orderBy(desc(scan.createdAt))
      .limit(1);
    const [source] = await tx
      .select()
      .from(appSource)
      .where(and(eq(appSource.organizationId, organizationId), eq(appSource.appId, appId)));
    // A newer scan has a plan of its own.
    if (last?.id !== scanId || !source || !sameCode(last, source)) return null;
    const connections = await tx
      .select({ id: sourceConnection.installationId, login: sourceConnection.accountLogin })
      .from(sourceConnection)
      .where(eq(sourceConnection.organizationId, organizationId));
    const owner = source.fullName.split("/")[0]?.toLowerCase();
    return {
      last,
      source,
      retired: await retired(tx, organizationId, appId),
      installationId: connections.find((c) => c.login.toLowerCase() === owner)?.id ?? null,
    };
  });
  if (!found) return false;
  const { last, source, installationId } = found;
  const listAge = last.vulnerabilityDataAt ? Date.now() - last.vulnerabilityDataAt.getTime() : DAY;
  const same =
    found.retired ||
    (last.status === "done" &&
      listAge < DAY &&
      // When GitHub won't show the repo, the scan says so in words that the owner can use.
      (await github.newestCommit(source, installationId).catch((error) => {
        if (error instanceof GitHubError && ["not_found", "removed"].includes(error.reason)) return null;
        throw error;
      })) === last.commit);
  return withScope(db, { organizationId }, async (tx) => {
    // A retired app can come back, so this keeps looking.
    if (!same) return queueScan(tx, source, "schedule");
    await planNightly(tx, { organizationId, appId, scanId });
    return false;
  });
}
