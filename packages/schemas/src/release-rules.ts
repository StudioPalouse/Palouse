import { z } from "zod";

/** Every check that release rules can name. Others arrive with the data they need. An unknown one is an error. */
export const POLICY_CHECKS = [
  "secrets",
  "severity>=critical",
  "severity>=high",
  "severity>=medium",
  "severity>=low",
  "stale-scan",
] as const;
export type PolicyCheck = (typeof POLICY_CHECKS)[number];
/** What each check looks for, to follow "Blocked by" or "Warning". */
export const POLICY_CHECK_LABEL: Record<PolicyCheck, string> = {
  secrets: "Leaked secrets",
  "severity>=critical": "Critical findings",
  "severity>=high": "Findings that are high or critical",
  "severity>=medium": "Findings that are medium or higher",
  "severity>=low": "Findings of any severity",
  "stale-scan": "A scan that's too old",
};

/** Unknown is for a scan that failed, was partial or never ran. It never counts as a pass. */
export const RELEASE_OUTCOMES = ["blocked", "needs_approval", "passed", "unknown"] as const;
export type ReleaseOutcome = (typeof RELEASE_OUTCOMES)[number];

export type CheckResult = {
  check: PolicyCheck;
  /** What the rules ask for when it fails. */
  level: "block" | "warn";
  /** A check that would block only warns when Palouse isn't sure about any of what it found. */
  result: "pass" | "warn" | "block";
  /** Findings behind the result. Zero for a check that isn't about findings. */
  findings: number;
  /** How many of those the AI review ruled out, and wait for a reviewer to agree. */
  waiting: number;
};
export type Release = {
  outcome: ReleaseOutcome;
  checks: CheckResult[];
  /** How many people have to approve. Zero when nobody has to. */
  approvals: number;
  /** Null for the rules that Palouse comes with, which count until an admin publishes others. */
  rulesVersion: number | null;
};
/** The rules an organization has now. */
export type PolicyView = {
  version: number | null;
  name: string;
  yaml: string;
  publishedAt: string | null;
};

/** A reviewer's answer to a finding that the AI review ruled out. */
export const ruledOutDecisionInput = z.strictObject({ decision: z.enum(["agreed", "rejected"]) });
export type RuledOutDecisionInput = z.infer<typeof ruledOutDecisionInput>;
export type RuledOutDecision = RuledOutDecisionInput["decision"];
