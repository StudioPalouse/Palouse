import { type Db, schema, type Tx, withScope } from "@palouse/db";
import type { CheckedStandards, ScanFinding, ScanReport } from "@palouse/sarif";
import {
  type AskedCheck,
  type Finding,
  type FindingDetail,
  type FindingEventType,
  type FindingState,
  isRequired,
  outsideName,
  type ReachCounts,
  type RuledOutDecisionInput,
  type Scan,
  type ScanKind,
  type ScanStandards,
  type ScanStep,
  type ScanSummary,
  SEVERITIES,
  type SeverityCounts,
  toolLabel,
  UNCHECKED_TEXT,
  type WaiverKind,
} from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { afterScan, lockSource } from "./auto-scans.ts";
import { chunks } from "./chunks.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { addJob } from "./jobs.ts";
import { notify } from "./notifications.ts";
import { recordPackages } from "./packages.ts";
import {
  addReport,
  approvalsOf,
  begun,
  lastEvaluation,
  recordPullRelease,
  recordRelease,
  sameCode,
} from "./release.ts";
import { recordSeen } from "./seen-systems.ts";
import { checksFor } from "./standards.ts";
import { isOpen, standing } from "./standing.ts";
import { syncSystemApprovals } from "./system-needs.ts";
import { ownerJoin, visibleTo } from "./visible.ts";
import { longestWaiver, waiversOf } from "./waivers.ts";

const {
  app,
  appSource,
  finding,
  findingEvent,
  organization,
  organizationSettings,
  person,
  scan,
  scanFinding,
  scanRun,
  sourceConnection,
  standard,
  standardVersion,
  user,
  waiver,
} = schema;
type ScanRow = typeof scan.$inferSelect;
type FindingRow = typeof finding.$inferSelect;

/** Longer than any scan can take, so a scan is only run again when the server running it is gone. */
const LEASE_MINUTES = 25;
const MAX_ATTEMPTS = 2;
const LIST = 1_000;
const PALOUSE = { id: null, name: "Palouse" };

export const summaryOf = (row: ScanRow, requestedBy: string | null): ScanSummary => ({
  id: row.id,
  kind: row.kind,
  url: row.url,
  scheduled: row.trigger === "schedule",
  trigger: row.trigger,
  outside: row.outsideTool,
  pull: row.pull,
  status: row.status,
  step: row.status === "running" ? row.step : null,
  requestedBy,
  branch: row.branch,
  commit: row.commit,
  uploadHash: row.uploadHash,
  error: row.error,
  notes: row.notes,
  counts: row.counts,
  createdAt: row.createdAt.toISOString(),
  startedAt: row.startedAt?.toISOString() ?? null,
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

/** Before an upload starts, so nobody sends 200 MB to hear that they can't. */
export function mayUpload(ctx: Context, appId: string): Promise<void> {
  return inTenant(ctx, async (tx) => {
    const { source } = await scannable(tx, ctx, appId);
    if (source) throw LINKED;
    const [active] = await tx
      .select({ id: scan.id })
      .from(scan)
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          eq(scan.appId, appId),
          eq(scan.kind, "code"),
          inArray(scan.status, ["queued", "running"]),
        ),
      );
    if (active) throw BUSY;
  });
}
const LINKED = new AppError(409, "This app's code comes from its repo, so scan it from there");
const BUSY = new AppError(409, "This app is being scanned. Wait until that's done, then upload again.");

/** Puts a scan of an uploaded zip in the queue. */
export function requestUploadScan(
  ctx: Context,
  appId: string,
  /** The id is chosen before, so that the code can be found as soon as anyone can see the scan. */
  { id, uploadHash }: { id: string; uploadHash: string },
): Promise<ScanSummary> {
  return inTenant(ctx, async (tx) => {
    const found = await scannable(tx, ctx, appId);
    if (found.source) throw LINKED;
    const [row] = await tx
      .insert(scan)
      .values({
        id,
        organizationId: ctx.organizationId,
        appId,
        trigger: "manual",
        requestedBy: ctx.user.id,
        folder: "",
        uploadHash,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw BUSY;
    await tx
      .update(app)
      .set({ sourceKind: "upload" })
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId)));
    await audit(tx, ctx, {
      action: "scan.uploaded",
      entity: { type: "app", id: appId, name: found.app.name },
      after: { uploadHash },
    });
    return summaryOf(row, ctx.user.name);
  });
}

/** The app and its repo, if this person may scan it. */
export async function scannable(tx: Tx, ctx: Context, appId: string) {
  const [found] = await tx
    .select({ app, source: appSource })
    .from(app)
    .leftJoin(person, ownerJoin)
    .leftJoin(appSource, and(eq(appSource.organizationId, app.organizationId), eq(appSource.appId, app.id)))
    .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId)));
  if (!found) throw notFound("App");
  const [mine] = await tx
    .select({ id: app.id })
    .from(app)
    .leftJoin(person, ownerJoin)
    .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId), visibleTo(ctx)));
  if (!mine) throw new AppError(403, "Only the app's owner, a reviewer or an admin can scan it");
  if (found.app.retiredAt) throw new AppError(409, "This app is retired. Bring it back to scan it.");
  return found;
}

/** Puts a scan in the queue. Pressing the button twice gives back the one that's already waiting. */
export function requestScan(ctx: Context, appId: string): Promise<ScanSummary> {
  return inTenant(ctx, async (tx) => {
    const found = await scannable(tx, ctx, appId);
    const { source } = found;
    if (!source) throw new AppError(409, "Link the app's repo or upload its code first, so there's something to scan");
    const [row] = await tx
      .insert(scan)
      .values({
        organizationId: ctx.organizationId,
        appId,
        trigger: "manual",
        requestedBy: ctx.user.id,
        repoId: source.repoId,
        fullName: source.fullName,
        branch: source.branch,
        folder: source.folder,
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      await audit(tx, ctx, { action: "scan.requested", entity: { type: "app", id: appId, name: found.app.name } });
      return summaryOf(row, ctx.user.name);
    }
    // One that Palouse started by itself is waiting. Now it's this person's, with their place in the queue.
    const [taken] = await tx
      .update(scan)
      .set({ trigger: "manual", requestedBy: ctx.user.id })
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          eq(scan.appId, appId),
          eq(scan.kind, "code"),
          eq(scan.status, "queued"),
          ne(scan.trigger, "manual"),
        ),
      )
      .returning();
    if (taken) {
      await audit(tx, ctx, { action: "scan.requested", entity: { type: "app", id: appId, name: found.app.name } });
      return summaryOf(taken, ctx.user.name);
    }
    const [active] = await tx
      .select({ scan, name: user.name })
      .from(scan)
      .leftJoin(user, eq(user.id, scan.requestedBy))
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          eq(scan.appId, appId),
          eq(scan.kind, "code"),
          inArray(scan.status, ["queued", "running"]),
        ),
      );
    if (!active) throw new AppError(409, "The last scan just finished. Try again.");
    return summaryOf(active.scan, active.name);
  });
}

/** The host to check, if this person may ask for it. For counting requests before one is added. */
export function checkedHost(ctx: Context, appId: string): Promise<string> {
  return inTenant(ctx, async (tx) => new URL(addressOf((await scannable(tx, ctx, appId)).app)).hostname);
}
function addressOf(row: typeof app.$inferSelect): string {
  if (!row.deployedUrl) throw new AppError(409, "Add the app's web address first, so there's something to check");
  if (!row.urlAuthorizedAt) {
    throw new AppError(409, "Edit the app and confirm that you're allowed to have its address checked");
  }
  return row.deployedUrl;
}

/** Puts a check of the live address in the queue. Pressing the button twice gives back the one that's waiting. */
export function requestCheck(ctx: Context, appId: string): Promise<ScanSummary> {
  return inTenant(ctx, async (tx) => {
    const found = await scannable(tx, ctx, appId);
    const url = addressOf(found.app);
    const [row] = await tx
      .insert(scan)
      .values({
        organizationId: ctx.organizationId,
        appId,
        kind: "url",
        trigger: "manual",
        requestedBy: ctx.user.id,
        folder: "",
        url,
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      await audit(tx, ctx, { action: "url_check.requested", entity: { type: "app", id: appId, name: found.app.name } });
      return summaryOf(row, ctx.user.name);
    }
    const [active] = await tx
      .select({ scan, name: user.name })
      .from(scan)
      .leftJoin(user, eq(user.id, scan.requestedBy))
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          eq(scan.appId, appId),
          eq(scan.kind, "url"),
          inArray(scan.status, ["queued", "running"]),
        ),
      );
    if (!active) throw new AppError(409, "The last check just finished. Try again.");
    return summaryOf(active.scan, active.name);
  });
}

/** Only a check of the live address reported it, so no scan of the code can say whether it's still there. */
const fromAddress = sql`${finding.tools} <@ '["live-page", "live-scripts"]'::jsonb`;

/**
 * Puts away what was found at an address that the app no longer has. A person decides that, because it doesn't mean
 * anything was fixed. If a later check finds the same problem, it opens again.
 */
export function clearLeftFindings(ctx: Context, appId: string): Promise<{ cleared: number }> {
  return inTenant(ctx, async (tx) => {
    // Locked, so nobody gives it a new address in the meantime.
    await tx
      .select({ id: app.id })
      .from(app)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId)))
      .for("update");
    const found = await scannable(tx, ctx, appId);
    if (found.app.deployedUrl) throw new AppError(409, "This app has a web address, so check that again instead");
    const cleared = await tx
      .update(finding)
      .set({ state: "cleared" })
      .where(
        and(
          eq(finding.organizationId, ctx.organizationId),
          eq(finding.appId, appId),
          eq(finding.state, "open"),
          fromAddress,
        ),
      )
      .returning({ id: finding.id, scanId: finding.lastScanId });
    if (!cleared.length) return { cleared: 0 };
    const at = new Date();
    for (const some of chunks(cleared)) {
      await tx.insert(findingEvent).values(
        some.map((f) => ({
          organizationId: ctx.organizationId,
          findingId: f.id,
          scanId: f.scanId,
          type: "cleared" as const,
          at,
        })),
      );
    }
    await recordRelease(tx, ctx.organizationId, appId, "finding");
    await audit(tx, ctx, {
      action: "app.findings_cleared",
      entity: { type: "app", id: appId, name: found.app.name },
      after: { cleared: cleared.length },
    });
    return { cleared: cleared.length };
  });
}

/** What a worker needs to run one scan. `attempt` tells it apart from an earlier try that was given up on. */
export type ScanJob = {
  id: string;
  organizationId: string;
  appId: string;
  attempt: number;
  /** The address to check. Null for a scan of the code. */
  url: string | null;
  folder: string;
  /** Null when the code was uploaded. */
  repo: {
    repoId: string;
    branch: string;
    folder: string;
    /** The pull request to read, instead of the branch. */
    pull: number | null;
    /** Whether the repo was private when someone allowed to do that linked it. */
    private: boolean;
    /** The customer's connection to the account that owns the repo, if they have one. */
    installationId: string | null;
  } | null;
  /** Whether an admin turned the AI review on for a scan like this. Read again for every scan, so turning it off works right away. */
  aiReview: boolean;
  /** Base images an admin approved. Read again for every scan too. */
  baseImages: string[];
  /** What the policies for this app look for, and the titles of those that might be for it. Also read every time. */
  checks: AskedCheck[];
  unsure: string[];
};

/** What someone asked for goes first, then new code, which someone may be waiting for, then the nightly scans. */
const turn = sql`array_position(array['manual', 'pull_request', 'push', 'schedule'], ${scan.trigger})`;
/** Takes the scan of this kind whose turn it is, or one whose worker disappeared. */
export async function claimScan(db: Db, kind: "code" | "url" = "code"): Promise<ScanJob | null> {
  const free = and(
    kind === "url" ? eq(scan.kind, "url") : ne(scan.kind, "url"),
    or(eq(scan.status, "queued"), and(eq(scan.status, "running"), lt(scan.leaseUntil, new Date()))),
  );
  const waiting = await withScope(db, { worker: true }, (tx) =>
    tx
      .select({ id: scan.id, organizationId: scan.organizationId })
      .from(scan)
      .where(free)
      .orderBy(turn, asc(scan.createdAt))
      .limit(10),
  );
  for (const { id, organizationId } of waiting) {
    const job = await withScope(db, { organizationId }, async (tx): Promise<ScanJob | null> => {
      const [row] = await tx
        .update(scan)
        .set({
          status: "running",
          step: "preparing",
          attempts: sql`${scan.attempts} + 1`,
          startedAt: new Date(),
          leaseUntil: new Date(Date.now() + LEASE_MINUTES * 60_000),
        })
        .where(and(eq(scan.organizationId, organizationId), eq(scan.id, id), free))
        .returning();
      if (!row) return null;
      if (row.attempts > MAX_ATTEMPTS) {
        await fail(
          tx,
          row,
          "Palouse stopped twice during this scan. Try again, and tell your admin if it keeps happening.",
        );
        return null;
      }
      // Asked again just before the request, because a lot can change while it waits.
      if (row.kind === "url" && !(await mayCheck(tx, row))) {
        await fail(tx, row, MOVED);
        return null;
      }
      const [source] = await tx
        .select()
        .from(appSource)
        .where(and(eq(appSource.organizationId, organizationId), eq(appSource.appId, row.appId)));
      const [org] = await tx
        .select({
          aiReview: organization.aiReview,
          aiReviewPushes: organizationSettings.aiReviewPushes,
          baseImages: organizationSettings.baseImages,
        })
        .from(organization)
        .leftJoin(organizationSettings, eq(organizationSettings.organizationId, organization.id))
        .where(eq(organization.id, organizationId));
      const owner = row.fullName?.split("/")[0] ?? "";
      const [connection] = await tx
        .select({ id: sourceConnection.installationId })
        .from(sourceConnection)
        .where(
          and(
            eq(sourceConnection.organizationId, organizationId),
            eq(sql`lower(${sourceConnection.accountLogin})`, owner.toLowerCase()),
          ),
        );
      return {
        id,
        organizationId,
        appId: row.appId,
        attempt: row.attempts,
        url: row.url,
        folder: row.folder,
        repo:
          row.repoId === null || row.branch === null
            ? null
            : {
                repoId: row.repoId,
                branch: row.branch,
                pull: row.pull,
                folder: row.folder,
                private: source?.private ?? false,
                installationId: connection?.id ?? null,
              },
        aiReview: !!org?.aiReview && (row.trigger === "manual" || (row.trigger === "push" && !!org.aiReviewPushes)),
        baseImages: org?.baseImages ?? [],
        ...(row.kind === "url" ? { checks: [], unsure: [] } : await checksFor(tx, { organizationId }, row.appId)),
      };
    });
    if (job) return job;
  }
  return null;
}

/** Only the worker that holds the scan may finish it. */
const held = (job: ScanJob) =>
  and(
    eq(scan.organizationId, job.organizationId),
    eq(scan.id, job.id),
    eq(scan.status, "running"),
    eq(scan.attempts, job.attempt),
  );

/** Says what a running scan is doing. Only for the person waiting, so it isn't part of the activity log. */
export function setScanStep(db: Db, job: ScanJob, step: ScanStep): Promise<void> {
  return withScope(db, { organizationId: job.organizationId }, async (tx) => {
    await tx.update(scan).set({ step }).where(held(job));
  });
}

/** Problems that only earlier AI reviews found, so the next one can say whether they're still there. */
export function reviewedBefore(db: Db, job: ScanJob): Promise<ScanFinding[]> {
  return withScope(db, { organizationId: job.organizationId }, async (tx) => {
    const rows = await tx
      .select()
      .from(finding)
      .where(
        and(
          eq(finding.organizationId, job.organizationId),
          eq(finding.appId, job.appId),
          ne(finding.state, "resolved"),
          sql`${finding.tools} = '["review"]'::jsonb`,
        ),
      )
      .orderBy(asc(finding.firstSeenAt), asc(finding.id));
    return rows.map((r) => ({
      fingerprint: r.fingerprint,
      category: r.category,
      severity: r.severity,
      confidence: r.confidence,
      reach: r.reach,
      ruleId: r.ruleId,
      title: r.title,
      message: r.message,
      path: r.path,
      line: r.line,
      snippet: r.snippet,
      package: null,
      link: r.link,
      tools: r.tools,
      review: r.review,
    }));
  });
}

const MOVED = "The app's address was changed or taken away before the check was done. Check the new one.";
/** Whether this is still the app's address, and someone confirmed that it may be checked. */
async function mayCheck(tx: Tx, row: Pick<ScanRow, "organizationId" | "appId" | "url">): Promise<boolean> {
  const [found] = await tx
    .select({ id: app.id })
    .from(app)
    .where(
      and(
        eq(app.organizationId, row.organizationId),
        eq(app.id, row.appId),
        eq(app.deployedUrl, row.url ?? ""),
        isNotNull(app.urlAuthorizedAt),
        isNull(app.retiredAt),
      ),
    );
  return !!found;
}

/** Looks at an address again each week, once someone has asked for the first check. */
export const CHECK_ADDRESS = "check_address";
const WEEK = 7 * 86_400_000;

/**
 * Puts the weekly check in the queue. Each check plans the next one, so this does nothing when there has been
 * another since, or when the app has moved, was retired or has no address anymore. Then someone has to ask again.
 */
export function repeatCheck(
  db: Db,
  job: { organizationId: string | null; payload: Record<string, string> },
): Promise<boolean> {
  const { organizationId } = job;
  const { appId = "", scanId = "" } = job.payload;
  if (!organizationId) return Promise.resolve(false);
  return withScope(db, { organizationId }, async (tx) => {
    const [last] = await tx
      .select()
      .from(scan)
      .where(and(eq(scan.organizationId, organizationId), eq(scan.appId, appId), eq(scan.kind, "url")))
      .orderBy(desc(scan.createdAt))
      .limit(1);
    if (last?.id !== scanId || !(await mayCheck(tx, last))) return false;
    const added = await tx
      .insert(scan)
      .values({ organizationId, appId, kind: "url", trigger: "schedule", folder: "", url: last.url })
      .onConflictDoNothing()
      .returning({ id: scan.id });
    return added.length > 0;
  });
}

/** Nobody asked for an automatic scan or a weekly check, so it's only news when something changed. */
async function isNews(tx: Tx, row: ScanRow, after: Record<string, unknown>) {
  if (row.trigger === "manual") return true;
  if (after.result === "done") return Number(after.opened) > 0;
  const [before] = await tx
    .select({ status: scan.status })
    .from(scan)
    .where(
      and(
        eq(scan.organizationId, row.organizationId),
        eq(scan.appId, row.appId),
        eq(scan.kind, row.kind),
        ne(scan.id, row.id),
      ),
    )
    .orderBy(desc(scan.createdAt))
    .limit(1);
  return before?.status !== "failed" || Number(after.opened ?? 0) > 0;
}

/** A pull request isn't the app, so nothing here touches the app's findings, status or notifications. */
async function recordPull(
  tx: Tx,
  row: ScanRow,
  after: Record<string, unknown>,
  adds: ScanFinding[],
  standards: CheckedStandards | null = null,
) {
  const [found] = await tx
    .select({ name: app.name })
    .from(app)
    .where(and(eq(app.organizationId, row.organizationId), eq(app.id, row.appId)));
  await recordPullRelease(tx, row, after.result === "done" ? "done" : "failed", adds, keptOf(standards));
  await audit(
    tx,
    { organizationId: row.organizationId, user: PALOUSE },
    {
      action: "pull_scan.finished",
      entity: { type: "app", id: row.appId, name: found?.name ?? "" },
      after: { pull: row.pull, ...after },
    },
  );
  await afterScan(tx, row);
}

async function record(tx: Tx, row: ScanRow, after: Record<string, unknown>) {
  const [found] = await tx
    .select({ name: app.name, owner: person.userId })
    .from(app)
    .leftJoin(person, ownerJoin)
    .where(and(eq(app.organizationId, row.organizationId), eq(app.id, row.appId)));
  if (await isNews(tx, row, after)) {
    await notify(tx, row.organizationId, [row.requestedBy, found?.owner], {
      type: after.result === "done" ? "scan_done" : "scan_failed",
      appId: row.appId,
      scanId: row.id,
    });
  }
  if (row.kind === "url" && (await mayCheck(tx, row))) {
    await addJob(tx, {
      organizationId: row.organizationId,
      type: CHECK_ADDRESS,
      payload: { appId: row.appId, scanId: row.id },
      runAt: new Date(Date.now() + WEEK),
      key: `${CHECK_ADDRESS}:${row.id}`,
    });
  }
  await recordRelease(tx, row.organizationId, row.appId, "scan");
  await audit(
    tx,
    { organizationId: row.organizationId, user: PALOUSE },
    {
      action: row.kind === "url" ? "url_check.finished" : "scan.finished",
      entity: { type: "app", id: row.appId, name: found?.name ?? "" },
      after,
    },
  );
  // Last, because it can add another scan, and what's recorded above is about this one.
  if (row.kind === "code") await afterScan(tx, row);
}
async function fail(tx: Tx, row: ScanRow, error: string) {
  // Before the scan ends, or a push at this moment would see it as still running.
  await lockSource(tx, row.organizationId, row.appId);
  await tx
    .update(scan)
    .set({ status: "failed", error, finishedAt: new Date(), leaseUntil: null })
    .where(and(eq(scan.organizationId, row.organizationId), eq(scan.id, row.id)));
  const after = { result: "failed", error };
  await (row.kind === "pull" ? recordPull(tx, row, after, []) : record(tx, row, after));
}

/** Keeps which commit a scan is reading, so that GitHub can show there that it's running. */
export function saveCommit(db: Db, job: ScanJob, commit: string): Promise<void> {
  return withScope(db, { organizationId: job.organizationId }, async (tx) => {
    // After a restart the newest commit can be another one, and the check on the old one isn't about this.
    const [row] = await tx
      .update(scan)
      .set({ commit, checkRunId: sql`case when ${scan.commit} = ${commit} then ${scan.checkRunId} end` })
      .where(held(job))
      .returning({ id: scan.id });
    if (row) await addReport(tx, job.organizationId, row.id);
  });
}

/** Puts a scan back in the queue, for a server that has to stop before it's done. It doesn't count as a try. */
export function releaseScan(db: Db, job: ScanJob): Promise<void> {
  return withScope(db, { organizationId: job.organizationId }, async (tx) => {
    await tx
      .update(scan)
      .set({ status: "queued", attempts: job.attempt - 1, startedAt: null, leaseUntil: null })
      .where(held(job));
  });
}

/** For a scan that gave no results. Findings stay as they were. */
export function failScan(db: Db, job: ScanJob, error: string): Promise<void> {
  return withScope(db, { organizationId: job.organizationId }, async (tx) => {
    const [row] = await tx.select().from(scan).where(held(job)).for("update");
    if (row) await fail(tx, row, error);
  });
}

export async function openCounts(tx: Tx, organizationId: string, appIds: string[]) {
  const rows = appIds.length
    ? await tx
        .select({ appId: finding.appId, severity: finding.severity, reach: finding.reach, n: count() })
        .from(finding)
        .where(and(eq(finding.organizationId, organizationId), inArray(finding.appId, appIds), isOpen))
        .groupBy(finding.appId, finding.severity, finding.reach)
    : [];
  const sum = (appId: string, matches: (r: (typeof rows)[number]) => boolean) =>
    rows.reduce((n, r) => (r.appId === appId && matches(r) ? n + r.n : n), 0);
  return {
    bySeverity: (appId: string) =>
      Object.fromEntries(SEVERITIES.map((s) => [s, sum(appId, (r) => r.severity === s)])) as SeverityCounts,
    byReach: (appId: string): ReachCounts => ({
      live: sum(appId, (r) => r.reach === "live"),
      dev: sum(appId, (r) => r.reach === "dev"),
      unknown: sum(appId, (r) => r.reach === null),
    }),
  };
}

/** What the code says about security headers. Only a guess, because a host can add them. */
const isHeaderGuess = (f: { ruleId: string; tools: string[] }) =>
  f.ruleId === "palouse-security-headers" && f.tools.every((t) => t === "palouse");
/** Whether a check read the page at the address the app has now, so its headers are known. */
async function headersKnown(tx: Tx, organizationId: string, appId: string): Promise<boolean> {
  const [found] = await tx
    .select({ id: scan.id })
    .from(scan)
    .innerJoin(app, and(eq(app.organizationId, scan.organizationId), eq(app.id, scan.appId)))
    .innerJoin(scanRun, and(eq(scanRun.organizationId, scan.organizationId), eq(scanRun.scanId, scan.id)))
    .where(
      and(
        eq(scan.organizationId, organizationId),
        eq(scan.appId, appId),
        eq(scan.kind, "url"),
        eq(scan.url, app.deployedUrl),
        eq(scanRun.tool, "live-page"),
        eq(scanRun.ok, true),
      ),
    )
    .limit(1);
  return !!found;
}

type Judged = Pick<FindingRow, "review" | "decision" | "decidedBy" | "decidedAt">;
/**
 * Where a finding stands after a scan, given what a reviewer said about it before. A reviewer who agreed that it's not
 * a problem is only overruled by a later AI review that looked at it and no longer says so. Once a reviewer rejected
 * that, the AI review can't rule it out again. A scan that wasn't meant to have an AI review changes neither answer,
 * or every nightly scan would open again what the last review ruled out.
 */
function judged(
  f: ScanFinding,
  before: (Judged & { state: FindingRow["state"] }) | undefined,
  asked: boolean,
): Judged & { state: "open" | "ruled_out" } {
  const { decision = null, decidedBy = null, decidedAt = null } = before ?? {};
  const answer = { decision, decidedBy, decidedAt };
  const current = before?.state === "open" || before?.state === "ruled_out";
  const review = f.review ?? (!asked && current ? before.review : null);
  if (decision === "rejected") return { state: "open", review, ...answer };
  if (review?.ruledOut) return { state: "ruled_out", review, ...answer };
  if (decision === "agreed" && !f.review) return { state: "ruled_out", review: before?.review ?? null, ...answer };
  return { state: "open", review, decision: null, decidedBy: null, decidedAt: null };
}

const refOf = ({ standardId: id, version, kind }: AskedCheck) => ({ id, version, kind });
/** What a scan keeps of it. What the policies said is in their versions. */
const keptOf = (standards: CheckedStandards | null): ScanStandards | null =>
  standards && {
    asked: standards.asked.map(refOf),
    unchecked: standards.unchecked.map(({ check, why }) => ({ ...refOf(check), why })),
  };
const uncheckedNotes = (standards: CheckedStandards | null) =>
  [...Map.groupBy(standards?.unchecked ?? [], (u) => u.why)].map(([why, some]) => {
    const titles = [...new Set(some.map((u) => u.check.title))];
    const more = titles.length - 5;
    return `Palouse couldn't check ${titles.length === 1 ? "this policy" : "these policies"}, because ${UNCHECKED_TEXT[why]}: ${titles.slice(0, 5).join(", ")}${more > 0 ? ` and ${more} more` : ""}. That doesn't count as a pass.`;
  });
/**
 * What it means when a scan doesn't report a finding anymore. For one that broke a policy, that's only "resolved" when
 * the scan looked for the same thing. Null keeps it, because nobody knows.
 */
function whyGone(
  { standard: from }: Pick<FindingRow, "standard">,
  standards: CheckedStandards | null | undefined,
): "resolved" | "policy_changed" | null {
  if (!from) return "resolved";
  if (!standards) return null;
  const names = (list: string[]) => list.map((n) => n.toLowerCase()).sort();
  const asked = standards.asked.find(
    (c) =>
      c.standardId === from.id &&
      c.kind === from.kind &&
      (isRequired(c.kind)
        ? names(c.names).join("\n") === names(from.names).join("\n")
        : names(from.names).every((n) => names(c.names).includes(n))),
  );
  if (!asked) return "policy_changed";
  return standards.unchecked.some((u) => u.check === asked) ? null : "resolved";
}

/** Why a scan doesn't count as a pass, and what to know about one that does. */
function coverage(row: ScanRow, report: ScanReport, hidden: number, now: Date) {
  const broken = report.runs.filter((r) => !r.ok).map((r) => toolLabel(r.tool));
  const readsList = (tool: string) => tool === "trivy" || tool === "osv-scanner";
  const noList = !report.vulnerabilityDataAt && report.runs.every((r) => r.ok || readsList(r.tool));
  const error = broken.length
    ? noList
      ? `${broken.join(" and ")} couldn't check for known vulnerabilities, because the list of them isn't downloaded yet. A new Palouse needs a few minutes for that. Wait, then scan again. Until then this doesn't count as a pass.`
      : row.kind === "url"
        ? `${report.runs.find((r) => !r.ok)?.error ?? "Part of the app couldn't be read"}, so this check isn't complete. You can still see what the rest of it found.`
        : `${broken.join(" and ")} didn't finish, so this scan doesn't count as a pass. You can still see what the others found.`
    : hidden
      ? `The repo keeps ${hidden === 1 ? "1 file" : `${hidden} files`} out of downloads, so nobody checked ${hidden === 1 ? "it" : "them"}. Remove "export-ignore" from its .gitattributes files, then scan again.`
      : null;
  const days = report.vulnerabilityDataAt
    ? Math.floor((now.getTime() - report.vulnerabilityDataAt.getTime()) / 86_400_000)
    : 0;
  const old = `The list of known vulnerabilities is ${days} days old, so newer ones may be missing.`;
  return { error, notes: days > 7 ? [...report.notes, old] : report.notes };
}

/** Stores what a pull request adds, compared with the last scan of the branch it wants to change. */
async function finishPull(
  tx: Tx,
  row: ScanRow,
  { commit, hidden }: { commit: string | null; hidden: number },
  report: ScanReport,
) {
  const { organizationId, appId } = row;
  const now = new Date();
  const mine = and(eq(finding.organizationId, organizationId), eq(finding.appId, appId), ne(finding.state, "resolved"));
  const known = await tx
    .select({
      fingerprint: finding.fingerprint,
      state: finding.state,
      tools: finding.tools,
      path: finding.path,
      standard: finding.standard,
    })
    .from(finding)
    .where(mine);
  const [compared] = await tx
    .select({
      status: scan.status,
      repoId: scan.repoId,
      branch: scan.branch,
      folder: scan.folder,
      standards: scan.standards,
    })
    .from(scan)
    .where(
      and(
        eq(scan.organizationId, organizationId),
        eq(scan.appId, appId),
        eq(scan.kind, "code"),
        inArray(scan.status, ["done", "failed"]),
      ),
    )
    .orderBy(desc(scan.createdAt))
    .limit(1);
  const before = new Set(known.map((f) => f.fingerprint));
  // What the live address really sends counts, as it does for the app.
  const live = report.findings.some(isHeaderGuess) && (await headersKnown(tx, organizationId, appId));
  const isCompared = compared && sameCode(row, compared as { repoId: string; branch: string; folder: string });
  // Nobody looked for these in the branch it wants to change, so nobody can say who broke them.
  const isNewer = (c: { id: string; version: number; kind: string }) =>
    !!isCompared &&
    !compared.standards?.asked.some((a) => a.id === c.id && a.version === c.version && a.kind === c.kind);
  const adds = report.findings.filter(
    (f) => !before.has(f.fingerprint) && !(live && isHeaderGuess(f)) && !(f.standard && isNewer(f.standard)),
  );
  const standards = report.standards && {
    ...report.standards,
    unchecked: [
      ...report.standards.unchecked,
      ...report.standards.asked
        .filter((c) => isNewer(refOf(c)) && !report.standards?.unchecked.some((u) => u.check === c))
        .map((check) => ({ check, why: "new" as const })),
    ],
  };
  const finished = new Set(hidden ? [] : report.runs.filter((r) => r.ok && r.complete).map((r) => r.tool));
  const still = new Set(report.findings.map((f) => f.fingerprint));
  const skipped = new Set(report.skipped);
  const fixes = known.filter(
    (f) =>
      f.state === "open" &&
      !still.has(f.fingerprint) &&
      !skipped.has(f.path) &&
      f.tools.every((t) => finished.has(t)) &&
      whyGone(f, report.standards) === "resolved",
  ).length;
  for (const some of chunks(adds)) {
    await tx.insert(scanFinding).values(
      some.map(
        ({
          fingerprint,
          category,
          severity,
          confidence,
          reach,
          title,
          message,
          path,
          line,
          snippet,
          link,
          standard,
        }) => ({
          organizationId,
          scanId: row.id,
          ...{
            fingerprint,
            category,
            severity,
            confidence,
            reach,
            title,
            message,
            path,
            line,
            snippet,
            link,
            standard,
          },
        }),
      ),
    );
  }
  await tx.insert(scanRun).values(report.runs.map(({ complete, ...r }) => ({ ...r, organizationId, scanId: row.id })));
  const { error, notes } = coverage(row, report, hidden, now);
  const nothing = !isCompared
    ? [`Nobody has scanned ${row.branch} yet, so everything here counts as new. Scan the app to compare them.`]
    : [];
  await tx
    .update(scan)
    .set({
      status: error ? "failed" : "done",
      error,
      commit,
      files: report.files,
      notes: [...nothing, ...notes, ...uncheckedNotes(standards)],
      standards: keptOf(standards),
      vulnerabilityDataAt: report.vulnerabilityDataAt,
      counts: {
        ...(Object.fromEntries(
          SEVERITIES.map((s) => [s, adds.filter((f) => f.severity === s).length]),
        ) as SeverityCounts),
        opened: adds.length,
        resolved: fixes,
      },
      finishedAt: now,
      leaseUntil: null,
    })
    .where(and(eq(scan.organizationId, organizationId), eq(scan.id, row.id)));
  await recordPull(
    tx,
    row,
    { result: error ? "failed" : "done", commit, opened: adds.length, resolved: fixes },
    adds,
    standards,
  );
}

/**
 * Opens, follows and resolves an app's findings after a scan. Only a tool in `finished` can say that something is gone,
 * and only for what it reported itself.
 */
export async function storeFindings(
  tx: Tx,
  row: ScanRow,
  report: Pick<ScanReport, "findings" | "runs" | "skipped"> & Partial<Pick<ScanReport, "standards">>,
  { finished, fromLive = false, now }: { finished: Set<string>; fromLive?: boolean; now: Date },
) {
  const { organizationId, appId } = row;
  const skipped = new Set(report.skipped);
  const before = new Map(
    (
      await tx
        .select({
          id: finding.id,
          fingerprint: finding.fingerprint,
          state: finding.state,
          tools: finding.tools,
          ruleId: finding.ruleId,
          path: finding.path,
          standard: finding.standard,
          review: finding.review,
          decision: finding.decision,
          decidedBy: finding.decidedBy,
          decidedAt: finding.decidedAt,
        })
        .from(finding)
        .where(and(eq(finding.organizationId, organizationId), eq(finding.appId, appId)))
        // Held, so that a reviewer's answer can't get lost in between.
        .for("update")
    ).map((f) => [f.fingerprint, f]),
  );
  // One that was asked for and failed is there too.
  const asked = report.runs.some((r) => r.tool === "review");
  const values = (f: ScanFinding) => ({
    ...f,
    standard: f.standard ?? null,
    ...judged(f, before.get(f.fingerprint), asked),
    organizationId,
    appId,
    // A tool that failed this time still counts as one that reported it.
    tools: [...new Set([...f.tools, ...(before.get(f.fingerprint)?.tools ?? []).filter((t) => !finished.has(t))])],
    firstSeenAt: now,
    lastSeenAt: now,
    lastScanId: row.id,
  });
  const events: (typeof findingEvent.$inferInsert)[] = [];
  const event = (findingId: string, type: FindingEventType) =>
    events.push({ organizationId, findingId, scanId: row.id, type, at: now });
  const latest = (column: string) => sql.raw(`excluded."${column}"`);
  for (const some of chunks(report.findings)) {
    const saved = await tx
      .insert(finding)
      .values(some.map(values))
      .onConflictDoUpdate({
        target: [finding.organizationId, finding.appId, finding.fingerprint],
        set: {
          severity: latest("severity"),
          confidence: latest("confidence"),
          reach: latest("reach"),
          title: latest("title"),
          message: latest("message"),
          path: latest("path"),
          line: latest("line"),
          snippet: latest("snippet"),
          package: latest("package"),
          link: latest("link"),
          standard: latest("standard"),
          tools: latest("tools"),
          review: latest("review"),
          state: latest("state"),
          decision: latest("decision"),
          decidedBy: latest("decided_by"),
          decidedAt: latest("decided_at"),
          lastSeenAt: latest("last_seen_at"),
          lastScanId: latest("last_scan_id"),
        },
      })
      .returning({ id: finding.id, fingerprint: finding.fingerprint, state: finding.state });
    for (const { id, fingerprint, state } of saved) {
      const old = before.get(fingerprint)?.state;
      if (state === "ruled_out") {
        if (old !== "ruled_out") event(id, "ruled_out");
      } else if (!old) event(id, "opened");
      // Also when a review ruled it out earlier and the one in this scan failed, so it needs a person again.
      else if (old !== "open") event(id, "reopened");
    }
  }
  const still = new Set(report.findings.map((f) => f.fingerprint));
  const gone = [...before.values()].filter(
    (f) =>
      f.state !== "resolved" &&
      !still.has(f.fingerprint) &&
      !skipped.has(f.path) &&
      !(fromLive && isHeaderGuess(f)) &&
      f.tools.every((t) => finished.has(t)) &&
      whyGone(f, report.standards),
  );
  for (const some of chunks(gone)) {
    const ids = some.map((f) => f.id);
    await tx
      .update(finding)
      .set({ state: "resolved" })
      .where(and(eq(finding.organizationId, organizationId), inArray(finding.id, ids)));
    for (const f of some) event(f.id, whyGone(f, report.standards) ?? "resolved");
  }
  // Not fixed: the live address has the answer now. What a person decided about one stays as it is.
  const replaced = fromLive ? [...before.values()].filter((f) => f.state === "open" && isHeaderGuess(f)) : [];
  for (const some of chunks(replaced.map((f) => f.id))) {
    await tx
      .update(finding)
      .set({ state: "cleared" })
      .where(and(eq(finding.organizationId, organizationId), inArray(finding.id, some)));
    for (const id of some) event(id, "cleared");
  }
  for (const some of chunks(events)) await tx.insert(findingEvent).values(some);
  return { events, gone, replaced };
}

/**
 * Stores what a scan found. A finding is resolved only when every tool that reported it ran and no longer
 * does, so a tool that failed can't make a problem disappear. The exception is a guess about security headers: once
 * the live address was read, what it really sends counts, whether that's better or worse.
 */
export function finishScan(
  db: Db,
  job: ScanJob,
  /** The commit that was scanned, and how many files GitHub says it has. An upload has neither. */
  code: { commit: string | null; files: number },
  given: ScanReport,
): Promise<void> {
  const { commit } = code;
  const hidden = Math.max(0, code.files - given.seen);
  if (given.error) return failScan(db, job, given.error);
  return withScope(db, { organizationId: job.organizationId }, async (tx) => {
    const [row] = await tx.select().from(scan).where(held(job)).for("update");
    if (!row) return;
    const { organizationId, appId } = row;
    const source = await lockSource(tx, organizationId, appId);
    if (row.kind === "url") {
      if (!(await mayCheck(tx, row))) return fail(tx, row, MOVED);
    } else if (!sameCode(row, source)) {
      return fail(tx, row, "The app was linked to another repo or branch during the scan. Scan it again.");
    }
    if (row.kind === "pull") return finishPull(tx, row, { commit, hidden }, given);
    // It was read just now, so whatever GitHub said about it before is over.
    if (row.kind === "code" && source?.problem) {
      await tx
        .update(appSource)
        .set({ problem: null })
        .where(and(eq(appSource.organizationId, organizationId), eq(appSource.appId, appId)));
    }
    const fromLive =
      row.kind === "url"
        ? given.runs.some((r) => r.tool === "live-page" && r.ok)
        : given.findings.some(isHeaderGuess) && (await headersKnown(tx, organizationId, appId));
    const report = fromLive ? { ...given, findings: given.findings.filter((f) => !isHeaderGuess(f)) } : given;
    const now = new Date();
    const { events, gone, replaced } = await storeFindings(tx, row, report, {
      finished: new Set(hidden ? [] : report.runs.filter((r) => r.ok && r.complete).map((r) => r.tool)),
      fromLive,
      now,
    });
    await tx
      .insert(scanRun)
      .values(report.runs.map(({ complete, ...r }) => ({ ...r, organizationId, scanId: row.id })));

    if (report.signs) {
      await recordSeen(tx, row, { list: report.signs.list, complete: report.signs.complete && !hidden });
      // Before the release rules look, so a system that needs approval counts as soon as it's found.
      await syncSystemApprovals(tx, { organizationId, user: PALOUSE }, { appIds: [appId] });
    }

    // Files left out of the download could be lockfiles, so the last good list stays.
    if (row.kind === "code" && report.packages && !hidden) await recordPackages(tx, row, report.packages, now);

    const { error, notes } = coverage(row, report, hidden, now);
    const maybe = job.unsure.length
      ? [
          `Something about this app isn't known, such as the data it works with, so Palouse didn't check these policies: ${job.unsure.join(", ")}.`,
        ]
      : [];
    const counts = {
      ...(await openCounts(tx, organizationId, [appId])).bySeverity(appId),
      opened: events.filter((e) => e.type === "opened" || e.type === "reopened").length,
      resolved: gone.length,
    };
    await tx
      .update(scan)
      .set({
        status: error ? "failed" : "done",
        error,
        commit,
        files: report.files,
        notes: [...notes, ...uncheckedNotes(report.standards), ...maybe],
        standards: keptOf(report.standards),
        agentFiles: report.agentFiles,
        vulnerabilityDataAt: report.vulnerabilityDataAt,
        counts,
        review: report.review,
        finishedAt: now,
        leaseUntil: null,
      })
      .where(and(eq(scan.organizationId, organizationId), eq(scan.id, row.id)));
    await record(tx, row, {
      result: error ? "failed" : "done",
      commit,
      opened: counts.opened,
      resolved: counts.resolved,
      ...(replaced.length ? { cleared: replaced.length } : {}),
      // Findings that nobody has to act on, on the word of a model, so the log says how many and which model.
      ...(report.review
        ? { reviewedBy: report.review.model, ruledOut: events.filter((e) => e.type === "ruled_out").length }
        : {}),
    });
  });
}

/** The newest scan of each app, the newest check of its address, and its open findings. For the apps list. */
export async function scansByApp(tx: Tx, organizationId: string, appIds: string[]) {
  const rows = appIds.length
    ? await tx
        .selectDistinctOn([scan.appId, scan.kind], { scan, name: user.name })
        .from(scan)
        .leftJoin(user, eq(user.id, scan.requestedBy))
        .where(and(eq(scan.organizationId, organizationId), inArray(scan.appId, appIds), begun))
        .orderBy(scan.appId, scan.kind, desc(scan.createdAt))
    : [];
  const counts = await openCounts(tx, organizationId, appIds);
  const live = appIds.length
    ? await tx
        .select({
          appId: finding.appId,
          count: count(),
          keys: sql<number>`count(*) filter (where ${finding.category} = 'secrets')`.mapWith(Number),
        })
        .from(finding)
        .where(
          and(
            eq(finding.organizationId, organizationId),
            inArray(finding.appId, appIds),
            eq(finding.state, "open"),
            fromAddress,
          ),
        )
        .groupBy(finding.appId)
    : [];
  return (
    appId: string,
    now: { source: { repoId: string; folder: string; branch: string } | null; deployedUrl: string | null },
  ) => {
    const newest = (kind: ScanKind) => rows.find((r) => r.scan.appId === appId && r.scan.kind === kind);
    const [code, url] = [newest("code"), newest("url")];
    // Results from a repo or an address that the app no longer has say nothing about it now.
    const last = code && sameCode(code.scan, now.source) ? summaryOf(code.scan, code.name) : null;
    const check = url && url.scan.url === now.deployedUrl ? summaryOf(url.scan, url.name) : null;
    const found = now.deployedUrl === null ? live.find((l) => l.appId === appId) : undefined;
    const left = found ? { count: found.count, keys: found.keys } : null;
    if (!last && !check && !left) return null;
    return { last, check, left, open: counts.bySeverity(appId), reach: counts.byReach(appId) };
  };
}

export function listScans(ctx: Context, appId: string): Promise<ScanSummary[]> {
  return inTenant(ctx, async (tx) => {
    const [found] = await tx
      .select({ id: app.id })
      .from(app)
      .leftJoin(person, ownerJoin)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId), visibleTo(ctx)));
    if (!found) throw notFound("App");
    const rows = await tx
      .select({ scan, name: user.name })
      .from(scan)
      .leftJoin(user, eq(user.id, scan.requestedBy))
      .where(and(eq(scan.organizationId, ctx.organizationId), eq(scan.appId, appId), isNull(scan.pull)))
      .orderBy(desc(scan.createdAt))
      .limit(50);
    return rows.map((r) => summaryOf(r.scan, r.name));
  });
}

/** The last scan of each pull request, newest first. */
export function listPullScans(ctx: Context, appId: string): Promise<ScanSummary[]> {
  return inTenant(ctx, async (tx) => {
    const [found] = await tx
      .select({ id: app.id })
      .from(app)
      .leftJoin(person, ownerJoin)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId), visibleTo(ctx)));
    if (!found) throw notFound("App");
    const rows = await tx
      .selectDistinctOn([scan.pull], { scan })
      .from(scan)
      // Numbers belong to a repo, so the ones of a repo that was linked before don't count.
      .innerJoin(
        appSource,
        and(
          eq(appSource.organizationId, scan.organizationId),
          eq(appSource.appId, scan.appId),
          eq(appSource.repoId, scan.repoId),
        ),
      )
      .where(and(eq(scan.organizationId, ctx.organizationId), eq(scan.appId, appId), eq(scan.kind, "pull")))
      .orderBy(desc(scan.pull), desc(scan.createdAt))
      .limit(20);
    return rows.map((r) => summaryOf(r.scan, null));
  });
}

/** What a pull request adds, and what the release rules said about it then. */
async function addedBy(tx: Tx, row: ScanRow): Promise<Scan["adds"]> {
  if (row.pull === null) return null;
  const rows = await tx
    .select()
    .from(scanFinding)
    .where(and(eq(scanFinding.organizationId, row.organizationId), eq(scanFinding.scanId, row.id)))
    .orderBy(
      sql`array_position(array['critical', 'high', 'medium', 'low'], ${scanFinding.severity})`,
      asc(scanFinding.path),
      asc(scanFinding.line),
      asc(scanFinding.fingerprint),
    )
    .limit(LIST + 1);
  const said = await lastEvaluation(tx, row.organizationId, row.id);
  const approval = row.kind === "pull" ? (await approvalsOf(tx, row.organizationId, [row.appId]))(row) : null;
  return {
    findings: rows.slice(0, LIST).map(({ organizationId, scanId, fingerprint, ...f }) => f),
    more: rows.length > LIST,
    release: said
      ? {
          outcome: said.outcome,
          checks: said.checks,
          approvals: said.rules.tier.approval?.required ? said.rules.tier.approval.count : 0,
          rulesVersion: said.policyVersion,
        }
      : null,
    approval: approval?.ref ?? null,
  };
}

/** What the customer's own scanners last sent about the same pull request. */
async function outsideOf(tx: Tx, row: ScanRow): Promise<ScanSummary[]> {
  const rows = await tx
    .selectDistinctOn([scan.outsideTool])
    .from(scan)
    .where(
      and(
        eq(scan.organizationId, row.organizationId),
        eq(scan.appId, row.appId),
        eq(scan.kind, "outside"),
        eq(scan.pull, row.pull ?? 0),
        eq(scan.repoId, row.repoId ?? ""),
        isNull(scan.droppedAt),
      ),
    )
    .orderBy(scan.outsideTool, desc(scan.createdAt));
  return rows.map((r) => summaryOf(r, null));
}

export function getScan(ctx: Context, id: string): Promise<Scan> {
  return inTenant(ctx, async (tx) => {
    const [found] = await tx
      .select({ scan, app, name: user.name })
      .from(scan)
      .innerJoin(app, and(eq(app.organizationId, scan.organizationId), eq(app.id, scan.appId)))
      .leftJoin(person, ownerJoin)
      .leftJoin(user, eq(user.id, scan.requestedBy))
      .where(and(eq(scan.organizationId, ctx.organizationId), eq(scan.id, id), visibleTo(ctx)));
    if (!found) throw notFound("Scan");
    const runs = await tx
      .select()
      .from(scanRun)
      .where(and(eq(scanRun.organizationId, ctx.organizationId), eq(scanRun.scanId, id)))
      .orderBy(asc(scanRun.tool));
    const { fullName, folder, files, vulnerabilityDataAt } = found.scan;
    return {
      ...summaryOf(found.scan, found.name),
      app: { id: found.app.id, name: found.app.name },
      repo: fullName === null ? null : { fullName, url: `https://github.com/${fullName}`, folder },
      adds: await addedBy(tx, found.scan),
      outsideResults: found.scan.kind === "pull" ? await outsideOf(tx, found.scan) : [],
      files,
      review: found.scan.review,
      vulnerabilityDataAt: vulnerabilityDataAt?.toISOString() ?? null,
      runs: runs.map(({ tool, version, ok, ms, error }) => ({ tool, version, ok, ms, error })),
    };
  });
}

/** What to fix first. A finding that no review covered goes with the ones to fix soon, so it isn't lost at the end. */
export const mostUrgent = [
  sql`coalesce(array_position(array['now', 'soon', 'routine'], ${finding.review}->>'priority'), 2)`,
  sql`array_position(array['critical', 'high', 'medium', 'low'], ${finding.severity})`,
];

/** `waived` is what a reviewer said about it, when that still stands. */
const findingOf = (row: FindingRow, name: string, waived: WaiverKind | null): Finding => ({
  id: row.id,
  app: { id: row.appId, name },
  outside: row.tools.map(outsideName).find((name) => name !== null) ?? null,
  category: row.category,
  severity: row.severity,
  confidence: row.confidence,
  reach: row.reach,
  title: row.title,
  path: row.path,
  line: row.line,
  // Scans before this was recorded don't have it.
  package: row.package && { ...row.package, via: row.package.via ?? null },
  priority: row.review?.priority ?? null,
  state: waived === "accepted" ? "waived" : waived === "not_a_problem" ? "false_positive" : row.state,
  undecided: row.state === "ruled_out" && !row.decision && !waived,
  firstSeenAt: row.firstSeenAt.toISOString(),
  lastSeenAt: row.lastSeenAt.toISOString(),
});

/** Needs the join with `standing`. */
function inState(state: FindingState) {
  if (state === "waived" || state === "false_positive") {
    // Once it's fixed, it's listed there and nowhere else.
    const kind = state === "waived" ? "accepted" : "not_a_problem";
    return and(inArray(finding.state, ["open", "ruled_out"]), eq(waiver.kind, kind));
  }
  if (state === "open" || state === "ruled_out") return and(eq(finding.state, state), isNull(waiver.id));
  return eq(finding.state, state);
}

export function listFindings(
  ctx: Context,
  by: { appId?: string | undefined; state: FindingState },
): Promise<{ findings: Finding[]; more: boolean }> {
  return inTenant(ctx, async (tx) => {
    const rows = await tx
      .select({ finding, name: app.name, waived: waiver.kind })
      .from(finding)
      .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
      .leftJoin(person, ownerJoin)
      .leftJoin(waiver, standing)
      .where(
        and(
          eq(finding.organizationId, ctx.organizationId),
          inState(by.state),
          // Across all apps, leave out the ones nobody uses anymore.
          by.appId ? eq(finding.appId, by.appId) : isNull(app.retiredAt),
          visibleTo(ctx),
        ),
      )
      .orderBy(...mostUrgent, asc(app.name), asc(finding.path), asc(finding.line), asc(finding.id))
      .limit(LIST + 1);
    return {
      findings: rows.slice(0, LIST).map((r) => findingOf(r.finding, r.name, r.waived)),
      more: rows.length > LIST,
    };
  });
}

const mayDecide = (ctx: Context) => ctx.role !== "member" && !ctx.token;
/** The AI review ruled it out, and it's still in the code. Someone can change an answer they gave before. */
const answerable = (row: Pick<FindingRow, "state" | "review">) =>
  !!row.review?.ruledOut && (row.state === "ruled_out" || row.state === "open");

/** A reviewer says whether the AI review was right to rule a finding out. Until then it counts in the release rules. */
export function decideRuledOut(ctx: Context, id: string, { decision }: RuledOutDecisionInput): Promise<FindingDetail> {
  requireRole(ctx, "admin", "reviewer");
  // Tokens have no route here either. An agent could otherwise clear the way for its own code.
  if (ctx.token) throw new AppError(403, "A person has to decide this in Palouse");
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .select()
      .from(finding)
      .where(and(eq(finding.organizationId, ctx.organizationId), eq(finding.id, id)))
      .for("update");
    if (!row) throw notFound("Finding");
    if (!answerable(row)) throw new AppError(409, "The AI review doesn't rule this out anymore. Reload the page.");
    if (row.decision !== decision) {
      const at = new Date();
      await tx
        .update(finding)
        .set({
          state: decision === "agreed" ? "ruled_out" : "open",
          decision,
          decidedBy: ctx.user.id,
          decidedAt: at,
        })
        .where(and(eq(finding.organizationId, ctx.organizationId), eq(finding.id, id)));
      await tx
        .insert(findingEvent)
        .values({ organizationId: ctx.organizationId, findingId: id, scanId: row.lastScanId, type: decision, at });
      const [on] = await tx
        .select({ name: app.name })
        .from(app)
        .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, row.appId)));
      await recordRelease(tx, ctx.organizationId, row.appId, "finding");
      await audit(tx, ctx, {
        action: decision === "agreed" ? "finding.ruling_agreed" : "finding.ruling_rejected",
        entity: { type: "app", id: row.appId, name: on?.name ?? "" },
        before: { decision: row.decision },
        after: { decision, findingId: id, rule: row.ruleId, severity: row.severity },
      });
    }
    return detailOf(tx, ctx, id);
  });
}

/** The version that the finding came from, and which one counts now. */
async function policyOf(
  tx: Tx,
  { organizationId }: Context,
  from: NonNullable<FindingRow["standard"]>,
): Promise<FindingDetail["standard"]> {
  const [found] = await tx
    .select({
      title: sql<string>`${standardVersion.content}->>'title'`,
      live: standard.version,
      gone: standard.deletedAt,
    })
    .from(standardVersion)
    .innerJoin(
      standard,
      and(eq(standard.organizationId, standardVersion.organizationId), eq(standard.id, standardVersion.standardId)),
    )
    .where(
      and(
        eq(standardVersion.organizationId, organizationId),
        eq(standardVersion.standardId, from.id),
        eq(standardVersion.version, from.version),
      ),
    );
  return found ? { ...from, title: found.title, live: found.gone ? null : found.live } : null;
}

export const getFinding = (ctx: Context, id: string): Promise<FindingDetail> =>
  inTenant(ctx, (tx) => detailOf(tx, ctx, id));
async function detailOf(tx: Tx, ctx: Context, id: string): Promise<FindingDetail> {
  const [found] = await tx
    .select({ finding, name: app.name, retired: app.retiredAt, scan, decidedBy: user.name })
    .from(finding)
    .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
    .innerJoin(scan, and(eq(scan.organizationId, finding.organizationId), eq(scan.id, finding.lastScanId)))
    .leftJoin(user, eq(user.id, finding.decidedBy))
    .leftJoin(person, ownerJoin)
    .where(and(eq(finding.organizationId, ctx.organizationId), eq(finding.id, id), visibleTo(ctx)));
  if (!found) throw notFound("Finding");
  const { finding: row, scan: last } = found;
  const events = await tx
    .select({ type: findingEvent.type, at: findingEvent.at, scanId: scan.id, commit: scan.commit })
    .from(findingEvent)
    .innerJoin(scan, and(eq(scan.organizationId, findingEvent.organizationId), eq(scan.id, findingEvent.scanId)))
    .where(and(eq(findingEvent.organizationId, ctx.organizationId), eq(findingEvent.findingId, id)))
    .orderBy(desc(findingEvent.at))
    .limit(100);
  const waivers = await waiversOf(tx, ctx, { findingId: id });
  const inCode = row.state === "open" || row.state === "ruled_out";
  const stands = inCode ? waivers.find((w) => w.state === "approved")?.kind : undefined;
  const path = row.path.split("/").map(encodeURIComponent).join("/");
  return {
    ...findingOf(row, found.name, stands ?? null),
    waivers,
    canAsk:
      !ctx.token && !found.retired && inCode && !waivers.some((w) => w.state === "waiting" || w.state === "approved"),
    longestWaiver: await longestWaiver(tx, ctx.organizationId),
    ruleId: row.ruleId,
    message: row.message,
    snippet: row.snippet,
    link: row.link,
    standard: row.standard && (await policyOf(tx, ctx, row.standard)),
    tools: row.tools,
    review: row.review,
    decision:
      row.decision && row.decidedAt
        ? { answer: row.decision, by: found.decidedBy ?? "Someone who left", at: row.decidedAt.toISOString() }
        : null,
    canDecide: mayDecide(ctx) && answerable(row) && !stands,
    sourceUrl:
      last.kind === "url"
        ? row.path
        : last.commit && row.path
          ? `https://github.com/${last.fullName}/blob/${encodeURIComponent(last.commit)}/${path}${row.line ? `#L${row.line}` : ""}`
          : null,
    events: events.map((e) => ({ ...e, at: e.at.toISOString() })),
  };
}
