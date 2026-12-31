import { schema, type Tx } from "@palouse/db";
import {
  DEFAULT_POLICY,
  DEFAULT_POLICY_YAML,
  evaluate,
  type Policy,
  type PolicyFacts,
  type PolicyFinding,
  snapshotOf,
} from "@palouse/policy";
import type { PolicyView, Release, RiskTier } from "@palouse/schemas";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { type Context, inTenant } from "./context.ts";
import { addJob } from "./jobs.ts";

const { app, appSource, finding, policy, policyEvaluation, policyVersion, scan } = schema;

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

/** The rules that count now. Nothing published means the ones that Palouse comes with. */
async function currentRules(tx: Tx, organizationId: string) {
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

export const getPolicy = (ctx: Context): Promise<PolicyView> =>
  inTenant(ctx, async (tx) => {
    const row = await currentRules(tx, ctx.organizationId);
    return {
      version: row?.version ?? null,
      name: (row?.rules ?? DEFAULT_POLICY).name,
      yaml: row?.yaml ?? DEFAULT_POLICY_YAML,
      publishedAt: row?.publishedAt.toISOString() ?? null,
    };
  });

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
          count: count(),
        })
        .from(finding)
        .where(
          and(
            eq(finding.organizationId, organizationId),
            inArray(finding.appId, ids),
            inArray(finding.state, ["open", "ruled_out"]),
          ),
        )
        .groupBy(finding.appId, finding.category, finding.severity, finding.confidence, finding.state, finding.decision)
    : [];
  const all = new Map(
    apps.map(({ id, riskTier, source }) => {
      const last = scans.find((s) => s.appId === id && sameCode(s, source));
      const over = last && (last.status === "done" || last.status === "failed") ? last : null;
      const facts: PolicyFacts = {
        at: now.toISOString(),
        scan: over?.finishedAt
          ? { result: over.status === "done" ? "done" : "failed", finishedAt: over.finishedAt.toISOString() }
          : null,
        findings: found
          .filter((f) => f.appId === id)
          .map(
            ({ category, severity, confidence, state, decision, count }): PolicyFinding => ({
              category,
              severity,
              confidence,
              state: state === "open" ? "open" : decision === "agreed" ? "agreed" : "ruled_out",
              count,
            }),
          ),
      };
      const snapshot = snapshotOf(rules, riskTier);
      const release: Release = { ...evaluate(snapshot, facts), rulesVersion: published?.version ?? null };
      return [id, { release, snapshot, facts, scanId: over?.id ?? null }];
    }),
  );
  return (id: string) => {
    const one = all.get(id);
    if (!one) throw new Error("That app wasn't asked about");
    return one;
  };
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
  const facts: PolicyFacts = {
    at: now.toISOString(),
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

/** Keeps what the rules say about an app right now. Call after the change, in the same transaction. */
export async function recordRelease(
  tx: Tx,
  organizationId: string,
  appId: string,
  reason: (typeof policyEvaluation.$inferInsert)["reason"],
) {
  const [row] = await tx
    .select({ riskTier: app.riskTier, source: appSource })
    .from(app)
    .leftJoin(appSource, and(eq(appSource.organizationId, app.organizationId), eq(appSource.appId, app.id)))
    .where(and(eq(app.organizationId, organizationId), eq(app.id, appId)));
  if (!row) return;
  const { release, snapshot, facts, scanId } = (await releasesByApp(tx, organizationId, [{ id: appId, ...row }]))(
    appId,
  );
  await tx.insert(policyEvaluation).values({
    organizationId,
    appId,
    scanId,
    reason,
    policyVersion: release.rulesVersion,
    rules: snapshot,
    facts,
    outcome: release.outcome,
    checks: release.checks,
    at: new Date(facts.at),
  });
  if (scanId && row.source) await addReport(tx, organizationId, scanId);
}
