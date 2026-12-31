import { schema, type Tx } from "@palouse/db";
import type { OutsideReport } from "@palouse/sarif";
import {
  type ClearResultsInput,
  outsideTool,
  type ScanSummary,
  SEVERITIES,
  type SendResultsQuery,
  type SeverityCounts,
} from "@palouse/schemas";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { lockSource } from "./auto-scans.ts";
import { chunks } from "./chunks.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { recordRelease } from "./release.ts";
import { openCounts, scannable, storeFindings, summaryOf } from "./scans.ts";
import { ownerJoin } from "./visible.ts";

const { app, finding, findingEvent, person, scan, scanFinding, scanRun } = schema;

/** Which code an app is, when this token may send results for it. Asked before the file is read. */
export function mayReport(ctx: Context, appId: string): Promise<{ folder: string }> {
  return inTenant(ctx, async (tx) => ({ folder: (await reportable(tx, ctx, appId)).source.folder }));
}
async function reportable(tx: Tx, ctx: Context, appId: string) {
  // Only a token that can do nothing else. A coding agent's token could otherwise say that its own code is fine.
  if (ctx.token?.scope !== "results:write") {
    throw new AppError(403, "Use an API token that sends scan results. Make one on your account page.");
  }
  if (ctx.token.appId !== appId) throw notFound("App");
  const { app: row, source } = await scannable(tx, ctx, appId);
  if (!source) throw new AppError(409, "Link the app's repo first, so Palouse knows which code the results are about");
  return { app: row, source };
}

/** Takes in what a scanner that the customer runs has found. The same file a second time changes nothing. */
export function receiveResults(
  ctx: Context,
  appId: string,
  about: SendResultsQuery,
  /** `folder` is where the app was in its repo when the file was read. */
  file: { hash: string; folder: string; report: OutsideReport },
): Promise<{ scan: ScanSummary; isNew: boolean }> {
  const { tool, commit, pull } = about;
  const { report } = file;
  return inTenant(ctx, async (tx) => {
    const found = await reportable(tx, ctx, appId);
    // Held, so two files at once can't both be the last one.
    const source = await lockSource(tx, ctx.organizationId, appId);
    if (!source || source.folder !== file.folder) {
      throw new AppError(409, "The app was linked to other code just now. Send the results again.");
    }
    if (pull === null && about.branch !== source.branch) {
      throw new AppError(
        409,
        `This app follows the branch ${source.branch}. Send results for that branch or for a pull request.`,
      );
    }
    const { repoId, fullName, branch, folder } = source;
    const { organizationId } = ctx;
    const sameTool = and(
      eq(scan.organizationId, organizationId),
      eq(scan.appId, appId),
      eq(scan.kind, "outside"),
      eq(scan.outsideTool, tool),
      pull === null ? isNull(scan.pull) : eq(scan.pull, pull),
      eq(scan.repoId, repoId),
      eq(scan.branch, branch),
      eq(scan.folder, folder),
      isNull(scan.droppedAt),
    );
    const [same] = await tx
      .select()
      .from(scan)
      .where(and(sameTool, eq(scan.commit, commit), eq(scan.resultsHash, file.hash)));
    if (same) return { scan: summaryOf(same, null), isNew: false };
    const [before] = await tx
      .select({ status: scan.status })
      .from(scan)
      .where(sameTool)
      .orderBy(desc(scan.createdAt))
      .limit(1);

    const now = new Date();
    const status = report.problem ? "failed" : "done";
    const error = report.problem && `${report.problem} So this doesn't count as a pass.`;
    const [row] = await tx
      .insert(scan)
      .values({
        organizationId,
        appId,
        kind: "outside",
        trigger: "outside",
        requestedBy: ctx.user.id,
        ...{ status, error, commit, pull, repoId, fullName, branch, folder },
        outsideTool: tool,
        resultsHash: file.hash,
        notes: report.notes,

        createdAt: now,
        startedAt: now,
        finishedAt: now,
      })
      .returning();
    if (!row) throw new Error("The results weren't stored");
    const name = outsideTool(tool);
    await tx.insert(scanRun).values({
      organizationId,
      scanId: row.id,
      tool: name,
      version: report.version,
      ok: !report.problem,
      ms: 0,
      error: null,
    });
    const counts =
      pull === null ? await storeForApp(tx, row, report, now) : await storeForPull(tx, row, report.findings);
    const [saved] = await tx
      .update(scan)
      .set({ counts })
      .where(and(eq(scan.organizationId, organizationId), eq(scan.id, row.id)))
      .returning();
    if (pull === null) {
      if (counts.opened || (report.problem && before?.status !== "failed")) {
        const [owner] = await tx
          .select({ userId: person.userId })
          .from(app)
          .innerJoin(person, ownerJoin)
          .where(and(eq(app.organizationId, organizationId), eq(app.id, appId)));
        await notify(tx, organizationId, [owner?.userId], {
          type: report.problem ? "scan_failed" : "scan_done",
          appId,
          scanId: row.id,
        });
      }
      await recordRelease(tx, organizationId, appId, "scan");
    }
    await audit(tx, ctx, {
      action: "results.received",
      entity: { type: "app", id: appId, name: found.app.name },
      after: {
        tool,
        commit,
        ...(pull === null ? {} : { pull }),
        result: status,
        opened: counts.opened,
        resolved: counts.resolved,
      },
    });
    return { scan: summaryOf(saved ?? row, null), isNew: true };
  });
}

type Row = typeof scan.$inferSelect;
async function storeForApp(tx: Tx, row: Row, report: OutsideReport, now: Date) {
  const { events, gone } = await storeFindings(
    tx,
    row,
    { findings: report.findings, runs: [], skipped: [] },
    // Only a complete result can say that something is gone.
    { finished: new Set(report.problem ? [] : [outsideTool(row.outsideTool ?? "")]), now },
  );
  return {
    ...(await openCounts(tx, row.organizationId, [row.appId])).bySeverity(row.appId),
    opened: events.filter((e) => e.type === "opened" || e.type === "reopened").length,
    resolved: gone.length,
  };
}

/** What a pull request adds to what the same scanner found in the app. None of it touches the app. */
async function storeForPull(tx: Tx, row: Row, findings: OutsideReport["findings"]) {
  const { organizationId, appId } = row;
  const known = await tx
    .select({ fingerprint: finding.fingerprint })
    .from(finding)
    .where(and(eq(finding.organizationId, organizationId), eq(finding.appId, appId), ne(finding.state, "resolved")));
  const before = new Set(known.map((f) => f.fingerprint));
  const adds = findings.filter((f) => !before.has(f.fingerprint));
  for (const some of chunks(adds)) {
    await tx.insert(scanFinding).values(
      some.map(({ fingerprint, category, severity, confidence, reach, title, message, path, line, link }) => ({
        organizationId,
        scanId: row.id,
        ...{ fingerprint, category, severity, confidence, reach, title, message, path, line, link },
      })),
    );
  }
  return {
    ...(Object.fromEntries(SEVERITIES.map((s) => [s, adds.filter((f) => f.severity === s).length])) as SeverityCounts),
    opened: adds.length,
    resolved: 0,
  };
}

/**
 * Puts away what a scanner sent, for one that isn't used anymore. Nothing else could close those findings. They move to
 * Cleared and not to Fixed, and release rules that ask for that scanner count it as missing.
 */
export function clearResults(ctx: Context, appId: string, { tool }: ClearResultsInput): Promise<{ cleared: number }> {
  requireRole(ctx, "admin", "reviewer");
  if (ctx.token) throw new AppError(403, "A person has to decide this in Palouse");
  return inTenant(ctx, async (tx) => {
    const { organizationId } = ctx;
    const [on] = await tx
      .select({ name: app.name })
      .from(app)
      .where(and(eq(app.organizationId, organizationId), eq(app.id, appId)));
    if (!on) throw notFound("App");
    await lockSource(tx, organizationId, appId);
    const now = new Date();
    const dropped = await tx
      .update(scan)
      .set({ droppedAt: now })
      .where(
        and(
          eq(scan.organizationId, organizationId),
          eq(scan.appId, appId),
          eq(scan.kind, "outside"),
          eq(scan.outsideTool, tool),
          isNull(scan.droppedAt),
        ),
      )
      .returning({ id: scan.id });
    if (!dropped.length) throw notFound("Scanner");
    const cleared = await tx
      .update(finding)
      .set({ state: "cleared" })
      .where(
        and(
          eq(finding.organizationId, organizationId),
          eq(finding.appId, appId),
          inArray(finding.state, ["open", "ruled_out"]),
          sql`${finding.tools}->>0 = ${outsideTool(tool)}`,
        ),
      )
      .returning({ id: finding.id, scanId: finding.lastScanId });
    for (const some of chunks(cleared)) {
      await tx
        .insert(findingEvent)
        .values(
          some.map((f) => ({ organizationId, findingId: f.id, scanId: f.scanId, type: "cleared" as const, at: now })),
        );
    }
    await recordRelease(tx, organizationId, appId, "finding");
    await audit(tx, ctx, {
      action: "results.cleared",
      entity: { type: "app", id: appId, name: on.name },
      after: { tool, cleared: cleared.length },
    });
    return { cleared: cleared.length };
  });
}
