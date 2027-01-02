import { schema, type Tx } from "@palouse/db";
import {
  DEFAULT_POLICY,
  evaluate,
  type Policy,
  type PolicyFacts,
  type PolicyFinding,
  snapshotOf,
} from "@palouse/policy";
import {
  type ApprovalRef,
  type OutsideScanner,
  outsideTool,
  type Release,
  type RiskTier,
  type ScanStandards,
} from "@palouse/schemas";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { detailsByApp } from "./app-details.ts";
import { addJob } from "./jobs.ts";
import { standing } from "./standing.ts";
import { needsByApp } from "./system-needs.ts";

const {
  app,
  appSource,
  approvalDecision,
  approvalRequest,
  finding,
  policy,
  policyEvaluation,
  person,
  policyVersion,
  scan,
  waiver,
} = schema;

/** Left out when a scan wasn't asked about any policy, so nothing says that the app follows them. */
const uncheckedIn = (standards: ScanStandards | null | undefined): Pick<PolicyFacts, "standards"> =>
  standards?.asked.length ? { standards: { unchecked: standards.unchecked.length } } : {};

type Source = { repoId: string; folder: string; branch: string } | null;
/** Whether a scan was of what the app is linked to now. Without a repo, that's whatever was uploaded last. */
export const sameCode = (
  row: Pick<typeof scan.$inferSelect, "repoId" | "folder" | "branch">,
  source: Source | undefined,
) =>
  row.repoId === (source?.repoId ?? null) &&
  row.folder === (source?.folder ?? "") &&
  row.branch === (source?.branch ?? null);

/** Shows on GitHub what the release rules say about the commit that a scan read. */
export const REPORT_CHECK = "report_github_check";
/** The job looks up what to say when it runs, so adding one too many does no harm. */
export const addReport = (tx: Tx, organizationId: string, scanId: string) =>
  addJob(tx, { organizationId, type: REPORT_CHECK, payload: { scanId } });

/** Leaves out a nightly scan that's still waiting, because until it starts nothing about the app has changed. */
export const begun = sql`not (${scan.kind} = 'code' and ${scan.trigger} = 'schedule' and ${scan.status} = 'queued')`;

/** The rules that count now, without who published them and when. */
export const rulesOf = async (tx: Tx, organizationId: string): Promise<Policy> =>
  (await currentRules(tx, organizationId))?.rules ?? DEFAULT_POLICY;
/** The rules that count now. Nothing published means the ones that Palouse comes with. */
export async function currentRules(tx: Tx, organizationId: string) {
  const [row] = await tx
    .select({ published: policyVersion })
    .from(policy)
    .innerJoin(
      policyVersion,
      and(eq(policyVersion.organizationId, policy.organizationId), eq(policyVersion.version, policy.version)),
    )
    .where(eq(policy.organizationId, organizationId));
  return row?.published ?? null;
}

type Code = Pick<typeof scan.$inferSelect, "appId" | "repoId" | "folder" | "commit" | "uploadHash">;
/**
 * The approval that counts for some code: the newest request about exactly that commit or upload, in the same folder and
 * for the tier that the app has now. A no replaces an earlier yes. One that expired or was withdrawn doesn't count.
 */
export async function approvalsOf(tx: Tx, organizationId: string, appIds: string[], now = new Date()) {
  const rows = appIds.length
    ? await tx
        .select({
          request: approvalRequest,
          repoId: scan.repoId,
          folder: scan.folder,
          given: sql<number>`(select count(*)::int from ${approvalDecision} d where d.organization_id = ${approvalRequest.organizationId} and d.request_id = ${approvalRequest.id} and d.decision = 'approve')`,
        })
        .from(approvalRequest)
        .leftJoin(
          scan,
          and(eq(scan.organizationId, approvalRequest.organizationId), eq(scan.id, approvalRequest.scanId)),
        )
        .innerJoin(app, and(eq(app.organizationId, approvalRequest.organizationId), eq(app.id, approvalRequest.appId)))
        .where(
          and(
            eq(approvalRequest.organizationId, organizationId),
            inArray(approvalRequest.appId, appIds),
            eq(approvalRequest.riskTier, app.riskTier),
            inArray(approvalRequest.state, ["waiting", "approved", "declined"]),
          ),
        )
        .orderBy(desc(approvalRequest.createdAt))
    : [];
  return (code: Code | { appId: string; details: string }): { ref: ApprovalRef; given: number } | null => {
    const found = rows.find(
      ({ request: r, ...from }) =>
        r.appId === code.appId &&
        ("details" in code
          ? r.scanId === null && r.code === code.details
          : r.scanId !== null &&
            r.code === (code.commit ?? code.uploadHash) &&
            from.repoId === code.repoId &&
            from.folder === code.folder) &&
        !(r.expiresAt && r.expiresAt <= now),
    );
    if (!found || found.request.state === "declined") return null;
    const { id, state, expiresAt } = found.request;
    return {
      ref: {
        id,
        state: state === "approved" ? "approved" : "waiting",
        expiresAt: expiresAt?.toISOString() ?? null,
      },
      given: found.given,
    };
  };
}

/** What a person said about a finding comes before what a scan or the AI review did. */
const policyState = (f: {
  state: (typeof finding.$inferSelect)["state"];
  decision: (typeof finding.$inferSelect)["decision"];
  waived: (typeof waiver.$inferSelect)["kind"] | null;
}): PolicyFinding["state"] => {
  if (f.waived) return f.waived === "accepted" ? "waived" : "agreed";
  return f.state === "open" ? "open" : f.decision === "agreed" ? "agreed" : "ruled_out";
};

/** What the release rules say about each app now. Worked out every time, so a scan that got too old shows by itself. */
export async function releasesByApp(
  tx: Tx,
  organizationId: string,
  apps: { id: string; riskTier: RiskTier; source: Source }[],
  now = new Date(),
) {
  const ids = apps.map((a) => a.id);
  const published = await currentRules(tx, organizationId);
  const rules: Policy = published?.rules ?? DEFAULT_POLICY;
  const scans = ids.length
    ? await tx
        .selectDistinctOn([scan.appId], {
          id: scan.id,
          appId: scan.appId,
          status: scan.status,
          finishedAt: scan.finishedAt,
          repoId: scan.repoId,
          folder: scan.folder,
          branch: scan.branch,
          commit: scan.commit,
          uploadHash: scan.uploadHash,
          standards: scan.standards,
        })
        .from(scan)
        .where(and(eq(scan.organizationId, organizationId), inArray(scan.appId, ids), eq(scan.kind, "code"), begun))
        .orderBy(scan.appId, desc(scan.createdAt))
    : [];
  const found = ids.length
    ? await tx
        .select({
          appId: finding.appId,
          category: finding.category,
          severity: finding.severity,
          confidence: finding.confidence,
          state: finding.state,
          decision: finding.decision,
          waived: waiver.kind,
          count: count(),
        })
        .from(finding)
        .leftJoin(waiver, standing)
        .where(
          and(
            eq(finding.organizationId, organizationId),
            inArray(finding.appId, ids),
            inArray(finding.state, ["open", "ruled_out"]),
          ),
        )
        .groupBy(
          finding.appId,
          finding.category,
          finding.severity,
          finding.confidence,
          finding.state,
          finding.decision,
          waiver.kind,
        )
    : [];
  const approvalFor = await approvalsOf(tx, organizationId, ids, now);
  const needs = await needsByApp(tx, organizationId, ids);
  const about = ids.length
    ? await tx
        .select({ id: app.id, due: app.reviewDueAt, owner: person.id, leftAt: person.leftAt })
        .from(app)
        .leftJoin(person, and(eq(person.organizationId, app.organizationId), eq(person.id, app.ownerId)))
        .where(and(eq(app.organizationId, organizationId), inArray(app.id, ids)))
    : [];
  const outside = await outsideByApp(tx, organizationId, ids);
  const lastOf = ({ id, source }: { id: string; source: Source }) =>
    scans.find((s) => s.appId === id && sameCode(s, source));
  // No repo, and nobody uploaded code. A scan that failed or still runs is a scan, so it can't be passed by this way.
  const without = apps.filter((a) => !a.source && !lastOf(a)).map((a) => a.id);
  const detailsFor = await detailsByApp(tx, organizationId, without);
  const all = new Map(
    apps.map(({ id, riskTier, source }) => {
      const last = lastOf({ id, source });
      const over = last && (last.status === "done" || last.status === "failed") ? last : null;
      const details = detailsFor(id);
      const kept = about.find((a) => a.id === id);
      const approval = details ? approvalFor({ appId: id, details: details.code }) : over && approvalFor(over);
      const facts: PolicyFacts = {
        at: now.toISOString(),
        approvals: approval?.given ?? 0,
        sensitiveSystems: [...needs(id).values()].filter((n) => n.state !== "approved").length,
        missingOwner: !kept?.owner || !!kept.leftAt,
        lateReview: !!kept && kept.due <= now,
        scanners: Object.fromEntries(
          outside(id, source)
            .filter((o) => o.current)
            .map((o) => [o.tool, { result: o.status, finishedAt: o.finishedAt }]),
        ),
        ...uncheckedIn(over?.standards),
        ...(details ? { noSource: true as const } : {}),
        scan: over?.finishedAt
          ? { result: over.status === "done" ? "done" : "failed", finishedAt: over.finishedAt.toISOString() }
          : null,
        findings: found
          .filter((f) => f.appId === id)
          .map(
            ({ category, severity, confidence, state, decision, waived, count }): PolicyFinding => ({
              category,
              severity,
              confidence,
              state: policyState({ state, decision, waived }),
              count,
            }),
          ),
      };
      const snapshot = snapshotOf(rules, riskTier);
      const release: Release = { ...evaluate(snapshot, facts), rulesVersion: published?.version ?? null };
      return [
        id,
        { release, snapshot, facts, scanId: over?.id ?? null, about: details, approval: approval?.ref ?? null },
      ];
    }),
  );
  return (id: string) => {
    const one = all.get(id);
    if (!one) throw new Error("That app wasn't asked about");
    return one;
  };
}

/** The last thing that each of the customer's own scanners sent about an app, leaving out pull requests. */
export async function outsideByApp(tx: Tx, organizationId: string, appIds: string[]) {
  const rows = appIds.length
    ? await tx
        .selectDistinctOn([scan.appId, scan.outsideTool])
        .from(scan)
        .where(
          and(
            eq(scan.organizationId, organizationId),
            inArray(scan.appId, appIds),
            eq(scan.kind, "outside"),
            isNull(scan.pull),
            isNull(scan.droppedAt),
          ),
        )
        .orderBy(scan.appId, scan.outsideTool, desc(scan.createdAt))
    : [];
  const open = rows.length
    ? await tx
        .select({ appId: finding.appId, tool: sql<string>`${finding.tools}->>0`, n: count() })
        .from(finding)
        .where(
          and(
            eq(finding.organizationId, organizationId),
            inArray(finding.appId, appIds),
            inArray(finding.state, ["open", "ruled_out"]),
            sql`${finding.tools}->>0 like 'outside:%'`,
          ),
        )
        .groupBy(finding.appId, sql`${finding.tools}->>0`)
    : [];
  return (appId: string, source: Source): OutsideScanner[] =>
    rows.flatMap((r) =>
      r.appId === appId && r.outsideTool && r.finishedAt
        ? {
            tool: r.outsideTool,
            scanId: r.id,
            status: r.status === "done" ? ("done" as const) : ("failed" as const),
            commit: r.commit,
            finishedAt: r.finishedAt.toISOString(),
            current: sameCode(r, source),
            findings: open.find((o) => o.appId === appId && o.tool === outsideTool(r.outsideTool ?? ""))?.n ?? 0,
          }
        : [],
    );
}

/**
 * What the rules say about a pull request, judged by the problems it adds. The ones that the app already had don't
 * count, or a pull request that fixes one of ten could never pass.
 */
export async function recordPullRelease(
  tx: Tx,
  row: typeof scan.$inferSelect,
  result: "done" | "failed",
  adds: Omit<PolicyFinding, "state" | "count">[],
  standards: ScanStandards | null = null,
) {
  const { organizationId, appId } = row;
  const [found] = await tx
    .select({ riskTier: app.riskTier })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), eq(app.id, appId)));
  if (!found) return;
  const published = await currentRules(tx, organizationId);
  const now = new Date();
  const groups = Map.groupBy(adds, (f) => `${f.category} ${f.severity} ${f.confidence}`);
  const approval = (await approvalsOf(tx, organizationId, [appId], now))(row);
  const facts: PolicyFacts = {
    at: now.toISOString(),
    approvals: approval?.given ?? 0,
    ...uncheckedIn(standards),
    scan: { result, finishedAt: now.toISOString() },
    findings: [...groups.values()].flatMap(([one, ...more]): PolicyFinding[] =>
      one
        ? [
            {
              category: one.category,
              severity: one.severity,
              confidence: one.confidence,
              state: "open",
              count: 1 + more.length,
            },
          ]
        : [],
    ),
  };
  const rules = snapshotOf(published?.rules ?? DEFAULT_POLICY, found.riskTier);
  const { outcome, checks } = evaluate(rules, facts);
  await tx.insert(policyEvaluation).values({
    organizationId,
    appId,
    scanId: row.id,
    reason: "pull_request",
    policyVersion: published?.version ?? null,
    rules,
    facts,
    outcome,
    checks,
    at: now,
  });
  await addReport(tx, organizationId, row.id);
}

/** Judges a pull request again after someone decided about its code. The rules and what it adds are as they were. */
export async function recordPullApproval(tx: Tx, row: typeof scan.$inferSelect) {
  const { organizationId, appId } = row;
  const last = await lastEvaluation(tx, organizationId, row.id);
  if (!last) return;
  const now = new Date();
  const given = (await approvalsOf(tx, organizationId, [appId], now))(row)?.given ?? 0;
  const facts = { ...last.facts, at: now.toISOString(), approvals: given };
  const { outcome, checks } = evaluate(last.rules, facts);
  const { id: _, ...same } = last;
  await tx.insert(policyEvaluation).values({ ...same, reason: "approval", facts, outcome, checks, at: now });
  await addReport(tx, organizationId, row.id);
}
export async function lastEvaluation(tx: Tx, organizationId: string, scanId: string) {
  const [last] = await tx
    .select()
    .from(policyEvaluation)
    .where(and(eq(policyEvaluation.organizationId, organizationId), eq(policyEvaluation.scanId, scanId)))
    .orderBy(desc(policyEvaluation.at))
    .limit(1);
  return last;
}

type Reason = (typeof policyEvaluation.$inferInsert)["reason"];
/** Keeps what the rules say about an app right now. Call after the change, in the same transaction. */
export const recordRelease = (tx: Tx, organizationId: string, appId: string, reason: Reason) =>
  recordReleases(tx, organizationId, [appId], reason);

export async function recordReleases(tx: Tx, organizationId: string, appIds: string[], reason: Reason) {
  if (!appIds.length) return;
  const rows = await tx
    .select({ id: app.id, riskTier: app.riskTier, source: appSource })
    .from(app)
    .leftJoin(appSource, and(eq(appSource.organizationId, app.organizationId), eq(appSource.appId, app.id)))
    .where(and(eq(app.organizationId, organizationId), inArray(app.id, appIds)));
  const found = await releasesByApp(tx, organizationId, rows);
  for (const { id, source } of rows) {
    const { release, snapshot, facts, scanId } = found(id);
    await tx.insert(policyEvaluation).values({
      organizationId,
      appId: id,
      scanId,
      reason,
      policyVersion: release.rulesVersion,
      rules: snapshot,
      facts,
      outcome: release.outcome,
      checks: release.checks,
      at: new Date(facts.at),
    });
    if (scanId && source) await addReport(tx, organizationId, scanId);
  }
}
