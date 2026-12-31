import { type Db, schema, type Tx, withScope } from "@palouse/db";
import { type GitHub, GitHubError } from "@palouse/ingest";
import { type CheckResult, checkLabel, type ReleaseOutcome } from "@palouse/schemas";
import { and, asc, desc, eq, gt, or, sql } from "drizzle-orm";
import type { Job } from "./jobs.ts";
import { addReport, sameCode } from "./release.ts";
import { isOpen } from "./standing.ts";

const { app, appSource, finding, policyEvaluation, scan, scanFinding, sourceConnection } = schema;
type ScanRow = typeof scan.$inferSelect;

/** What Palouse needs besides reading code. An account that connected earlier may not have approved these yet. */
export const EXTRA_PERMISSIONS = { checks: "write", pull_requests: "read" } as const;

/**
 * GitHub only looks at the newest check with a name, so apps that share a repo each need their own. The folder is in
 * the repo anyway, and an app's name could tell the readers of a public repo something new.
 */
export const checkName = (folder: string) => `Palouse release rules${folder ? `: ${folder}` : ""}`.slice(0, 200);

type Listed = { severity: string; title: string; path: string; line: number | null };
export type CheckText = { title: string; summary: string };
export type CheckState =
  { status: "in_progress" } | { status: "completed"; conclusion: "success" | "failure" | "action_required" };

// Titles and paths can come from the repo, so nothing in them may turn into a link, a picture or a table.
const plain = (s: string) => s.replace(/\s+/g, " ").replace(/[\\`*_{}[\]()<>#@!|~&]/g, "\\$&");
const code = (s: string) => `\`${s.replace(/[\s`]+/g, " ").trim()}\``;

/** Never neutral or skipped: GitHub counts both as passing a check that's required. */
export function conclusionOf(status: "done" | "failed", outcome: ReleaseOutcome | null) {
  if (status === "failed" || outcome === null || outcome === "unknown") return "failure";
  return outcome === "passed" || outcome === "approved"
    ? "success"
    : outcome === "needs_approval"
      ? "action_required"
      : "failure";
}

/** Anyone can read the checks of a public repo, so what was found and where is only for private ones. */
export function checkText(about: {
  isPrivate: boolean;
  finished: boolean;
  scanFailed: boolean;
  outcome: ReleaseOutcome | null;
  checks: CheckResult[];
  findings: Listed[];
  error: string | null;
  pull: boolean;
  url: string;
}): CheckText {
  const { isPrivate, outcome, checks, findings } = about;
  const link = `[See it in Palouse](${about.url}). You have to sign in.`;
  if (!about.finished) return { title: "Palouse is scanning this code", summary: link };
  const say = (c: CheckResult) => `${checkLabel(c.check)}${c.findings ? ` (${c.findings})` : ""}`;
  const blocks = checks.filter((c) => c.result === "block");
  const warns = checks.filter((c) => c.result === "warn");
  const unsure = about.scanFailed || outcome === null || outcome === "unknown";
  const title = unsure
    ? "The scan didn't finish, so this doesn't count as a pass"
    : outcome === "blocked"
      ? `Blocked: ${blocks.map(say).join(", ")}`
      : outcome === "needs_approval"
        ? "Nothing blocks this, but a reviewer or an admin has to approve it"
        : `${outcome === "approved" ? "Approved" : "Passed"}${warns.length ? ", with warnings" : ""}`;
  const parts = [
    unsure && isPrivate && about.error ? plain(about.error) : "",
    [...blocks.map((c) => `- **Blocks:** ${say(c)}`), ...warns.map((c) => `- **Warning:** ${say(c)}`)].join("\n"),
    isPrivate && findings.length
      ? [
          about.pull ? "**New in this pull request**" : "**Open in this app**",
          "",
          ...findings.map(
            (f) => `- ${f.severity}: ${plain(f.title)} in ${code(f.line ? `${f.path}:${f.line}` : f.path)}`,
          ),
        ].join("\n")
      : "",
    about.pull ? "Only what this pull request adds counts, not what the app already had." : "",
    link,
  ];
  return { title: title.slice(0, 250), summary: parts.filter(Boolean).join("\n\n").slice(0, 60_000) };
}

const LISTED = 20;
const bySeverity = (column: typeof finding.severity | typeof scanFinding.severity) =>
  sql`array_position(array['critical', 'high', 'medium', 'low'], ${column})`;

async function worst(tx: Tx, row: ScanRow): Promise<Listed[]> {
  if (row.kind === "pull") {
    return tx
      .select({
        severity: scanFinding.severity,
        title: scanFinding.title,
        path: scanFinding.path,
        line: scanFinding.line,
      })
      .from(scanFinding)
      .where(and(eq(scanFinding.organizationId, row.organizationId), eq(scanFinding.scanId, row.id)))
      .orderBy(bySeverity(scanFinding.severity), asc(scanFinding.path), asc(scanFinding.line))
      .limit(LISTED);
  }
  return tx
    .select({ severity: finding.severity, title: finding.title, path: finding.path, line: finding.line })
    .from(finding)
    .where(
      and(
        eq(finding.organizationId, row.organizationId),
        eq(finding.appId, row.appId),
        // What the customer's own scanners found counts in the rules too.
        or(eq(finding.lastScanId, row.id), sql`${finding.tools}->>0 like 'outside:%'`),
        isOpen,
      ),
    )
    .orderBy(bySeverity(finding.severity), asc(finding.path), asc(finding.line))
    .limit(LISTED);
}

/** What GitHub should show for a scan right now. Null when there's nothing to show it on, or a newer scan has it. */
async function wanted(tx: Tx, organizationId: string, scanId: string) {
  const [found] = await tx
    .select({ row: scan, source: appSource })
    .from(scan)
    .innerJoin(appSource, and(eq(appSource.organizationId, scan.organizationId), eq(appSource.appId, scan.appId)))
    .where(and(eq(scan.organizationId, organizationId), eq(scan.id, scanId)));
  if (!found) return null;
  const { row, source } = found;
  if (!row.commit || !row.repoId || !sameCode(row, source)) return null;
  const [newer] = await tx
    .select({ id: scan.id })
    .from(scan)
    .where(
      and(
        eq(scan.organizationId, organizationId),
        eq(scan.appId, row.appId),
        eq(scan.kind, row.kind),
        eq(scan.commit, row.commit),
        gt(scan.createdAt, row.createdAt),
      ),
    )
    .limit(1);
  if (newer) return null;
  const connections = await tx
    .select()
    .from(sourceConnection)
    .where(eq(sourceConnection.organizationId, organizationId));
  const owner = source.fullName.split("/")[0]?.toLowerCase();
  const connection = connections.find((c) => c.accountLogin.toLowerCase() === owner && !c.removedAt);
  if (!connection) return null;
  // The newest one, because a reviewer's answer or another tier can change it after the scan.
  const [said] = await tx
    .select({ outcome: policyEvaluation.outcome, checks: policyEvaluation.checks })
    .from(policyEvaluation)
    .where(and(eq(policyEvaluation.organizationId, organizationId), eq(policyEvaluation.scanId, row.id)))
    .orderBy(desc(policyEvaluation.at))
    .limit(1);
  const over = row.status === "done" || row.status === "failed" ? row.status : null;
  const state: CheckState = over
    ? { status: "completed", conclusion: conclusionOf(over, said?.outcome ?? null) }
    : { status: "in_progress" };
  const about = {
    finished: over !== null,
    scanFailed: over === "failed",
    outcome: said?.outcome ?? null,
    checks: said?.checks ?? [],
    findings: over ? await worst(tx, row) : [],
    error: row.error,
    pull: row.kind === "pull",
  };
  return { row, commit: row.commit, repoId: row.repoId, source, connection, state, about };
}

/**
 * Makes GitHub show what Palouse says now. It looks again after telling GitHub, because the answer can change in
 * between, and then does it once more.
 */
export async function reportCheck(
  db: Db,
  github: GitHub,
  baseUrl: string,
  { organizationId, payload }: Job,
): Promise<((tx: Tx) => Promise<unknown>) | undefined> {
  const scanId = payload.scanId ?? "";
  if (!organizationId) return undefined;
  const found = await withScope(db, { organizationId }, (tx) => wanted(tx, organizationId, scanId));
  if (!found) return undefined;
  const { row, source, connection, commit, repoId } = found;
  const name = checkName(source.folder);
  const missing = await missingPermissions(github, connection.installationId);
  // The account doesn't let Palouse in at all. Another job says so.
  if (!missing) return undefined;
  const sent = missing.includes("checks")
    ? null
    : await github.saveCheck(
        { repoId, wasPrivate: source.private, installationId: connection.installationId },
        {
          id: row.checkRunId,
          name,
          commit,
          externalId: row.id,
          url: `${baseUrl}/scans/${row.id}`,
          ...found.state,
          text: (isPrivate) => checkText({ ...found.about, isPrivate, url: `${baseUrl}/scans/${row.id}` }),
        },
      );
  const required =
    sent && found.about.finished
      ? await github.requiresCheck({ repoId, branch: source.branch }, connection.installationId, name, sent.appId)
      : undefined;
  return async (tx) => {
    await saveMissing(tx, organizationId, connection.id, missing);
    await tx
      .update(appSource)
      .set({
        checkState: sent ? "shown" : missing.includes("checks") ? "not_allowed" : "no_access",
        ...(required === undefined ? {} : { checkRequired: required }),
      })
      .where(
        and(eq(appSource.organizationId, organizationId), eq(appSource.appId, row.appId), eq(appSource.repoId, repoId)),
      );
    if (!sent) return;
    await tx
      .update(scan)
      .set({ checkRunId: sent.id })
      .where(and(eq(scan.organizationId, organizationId), eq(scan.id, row.id), eq(scan.commit, commit)));
    const now = await wanted(tx, organizationId, scanId);
    if (now && JSON.stringify([now.state, now.about]) !== JSON.stringify([found.state, found.about])) {
      await addReport(tx, organizationId, scanId);
    }
  };
}

/** Which of the extra permissions the account hasn't approved. Null when it doesn't let Palouse in anymore. */
export async function missingPermissions(github: GitHub, installationId: string): Promise<string[] | null> {
  try {
    const has = await github.permissions(installationId);
    return Object.entries(EXTRA_PERMISSIONS)
      .filter(([name, level]) => has[name] !== level && has[name] !== "write")
      .map(([name]) => name);
  } catch (error) {
    if (error instanceof GitHubError && error.reason === "removed") return null;
    throw error;
  }
}

/** Once an account allows checks, the last scan of each of its apps shows up, without waiting for the next one. */
export async function saveMissing(tx: Tx, organizationId: string, connectionId: string, missing: string[]) {
  const mine = and(eq(sourceConnection.organizationId, organizationId), eq(sourceConnection.id, connectionId));
  const [before] = await tx.select().from(sourceConnection).where(mine).for("update");
  if (!before) return;
  await tx.update(sourceConnection).set({ missingPermissions: missing }).where(mine);
  if (!before.missingPermissions?.includes("checks") || missing.includes("checks")) return;
  const last = await tx
    .selectDistinctOn([scan.appId], { id: scan.id })
    .from(scan)
    .innerJoin(app, and(eq(app.organizationId, scan.organizationId), eq(app.id, scan.appId)))
    .innerJoin(appSource, and(eq(appSource.organizationId, scan.organizationId), eq(appSource.appId, scan.appId)))
    .where(
      and(
        eq(scan.organizationId, organizationId),
        eq(scan.kind, "code"),
        sql`${scan.commit} is not null`,
        eq(appSource.checkState, "not_allowed"),
        eq(sql`lower(split_part(${appSource.fullName}, '/', 1))`, before.accountLogin.toLowerCase()),
      ),
    )
    .orderBy(scan.appId, desc(scan.createdAt));
  for (const { id } of last) await addReport(tx, organizationId, id);
}
