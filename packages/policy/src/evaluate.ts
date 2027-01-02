import {
  type CheckResult,
  type Confidence,
  type FindingCategory,
  isScannerCheck,
  type PolicyCheck,
  type Release,
  type RiskTier,
  SEVERITIES,
  type Severity,
} from "@palouse/schemas";
import { days, type Policy, type TierRules } from "./schema.ts";

/** How many findings are alike. Never a list of them, so a stored result says nothing about the code. */
export type PolicyFinding = {
  category: FindingCategory;
  severity: Severity;
  confidence: Confidence;
  /**
   * `ruled_out` is on the word of the AI review alone. `agreed` means that a reviewer looked and agreed. `waived` means
   * that someone accepted the problem for now, and that time isn't over.
   */
  state: "open" | "ruled_out" | "agreed" | "waived";
  count: number;
};
export type PolicyFacts = {
  /** When this was asked, because a scan gets old without anything else changing. */
  at: string;
  /** The last scan of the code that the app is linked to now. Partial counts as failed. */
  scan: { result: "done" | "failed"; finishedAt: string } | null;
  findings: PolicyFinding[];
  /** How many people approved exactly this code, and still count. Older facts don't have it. */
  approvals?: number;
  /** There's no code to scan, so a person decides on the address and details. Never set because a scan failed. */
  noSource?: true;
  /**
   * How many systems the app uses that still need approval. Left out where nobody looked, as for a pull request, and
   * then the check isn't in the result either, so it never says that everything is fine.
   */
  sensitiveSystems?: number;
  /** Nobody owns it, or the owner was removed. Left out where nobody looked, as for a pull request. */
  missingOwner?: boolean;
  /** The date to say that it's still needed has passed. Left out the same way. */
  lateReview?: boolean;
  /**
   * How many checks of the organization's policies the last scan couldn't answer. Left out when it was asked nothing, or
   * nobody looked, and then the check is only in the result when something breaks a policy.
   */
  standards?: { unchecked: number };
  /**
   * The last result from each of the customer's own scanners, for the code that the app is linked to now. Left out where
   * nobody looked, as for a pull request, and then checks for a scanner aren't in the result.
   */
  scanners?: Record<string, { result: "done" | "failed"; finishedAt: string }>;
};
/** The rules for one tier, on their own, so that an old result can be worked out again after the rules change. */
export type Snapshot = { tier: TierRules; settings: Policy["settings"] };
export const snapshotOf = (policy: Policy, tier: RiskTier): Snapshot => ({
  tier: policy.tiers[tier],
  settings: policy.settings,
});

const DAY = 86_400_000;
const sum = (list: PolicyFinding[]) => list.reduce((n, f) => n + f.count, 0);

function matches(check: PolicyCheck, f: PolicyFinding): boolean {
  if (check === "secrets" || check === "standards") return f.category === check;
  const least = check.slice("severity>=".length) as Severity;
  // Listed from the most serious down.
  return SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(least);
}

function run(check: PolicyCheck, level: "block" | "warn", facts: PolicyFacts, settings: Policy["settings"]) {
  const result = (failed: boolean, count = 0, waiting = 0): CheckResult => ({
    check,
    level,
    result: failed ? level : "pass",
    findings: count,
    waiting,
  });
  const old = (at: string) => Date.parse(facts.at) - Date.parse(at) > days(settings.stale_scan_after) * DAY;
  if (check === "stale-scan") return result(!!facts.scan && old(facts.scan.finishedAt));
  if (isScannerCheck(check)) {
    const name = check.slice("scanner:".length);
    const last = facts.scanners && Object.hasOwn(facts.scanners, name) ? facts.scanners[name] : undefined;
    // Missing, failed and old are all the same: nobody knows what it would say about the code now.
    return result(last?.result !== "done" || old(last.finishedAt));
  }
  if (check === "sensitive-systems") return result(!!facts.sensitiveSystems, facts.sensitiveSystems);
  if (check === "missing-owner") return result(!!facts.missingOwner);
  if (check === "late-review") return result(!!facts.lateReview);
  const unchecked = check === "standards" ? (facts.standards?.unchecked ?? 0) : 0;
  if (unchecked) return { ...byFindings(), result: level, unchecked };
  return byFindings();

  function byFindings(): CheckResult {
    const found = facts.findings.filter((f) => f.count > 0 && matches(check, f));
    const open = found.filter((f) => f.state === "open");
    if (level === "warn") return result(open.length > 0, sum(open));
    const sure = found.filter((f) => f.confidence !== "low");
    // Would have blocked, so it still does until a person agrees with the AI review.
    const waiting = sure.filter((f) => f.state === "ruled_out");
    const blocking = [...sure.filter((f) => f.state === "open"), ...waiting];
    if (blocking.length) return result(true, sum(blocking), sum(waiting));
    return open.length ? { ...result(true, sum(open)), result: "warn" as const } : result(false);
  }
}

/** What the rules say about an app. Depends only on what it's given, so the same facts always give the same answer. */
export function evaluate({ tier, settings }: Snapshot, facts: PolicyFacts): Omit<Release, "rulesVersion"> {
  const looked = (c: PolicyCheck) =>
    c === "sensitive-systems"
      ? facts.sensitiveSystems !== undefined
      : c === "standards"
        ? facts.standards !== undefined || facts.findings.some((f) => f.category === "standards" && f.count > 0)
        : c === "missing-owner"
          ? facts.missingOwner !== undefined
          : c === "late-review"
            ? facts.lateReview !== undefined
            : !isScannerCheck(c) || facts.scanners !== undefined;
  const checks = [
    ...tier.block.filter(looked).map((c) => run(c, "block", facts, settings)),
    ...tier.warn.filter(looked).map((c) => run(c, "warn", facts, settings)),
  ];
  const approvals = tier.approval?.required ? tier.approval.count : 0;
  const outcome =
    // Without a scan, only a person's approval can say yes. A tier that needs none stays unknown.
    facts.scan?.result !== "done" && !(facts.noSource && !facts.scan && approvals)
      ? "unknown"
      : checks.some((c) => c.result === "block")
        ? "blocked"
        : !approvals
          ? "passed"
          : (facts.approvals ?? 0) >= approvals
            ? "approved"
            : "needs_approval";
  return { outcome, checks, approvals };
}
