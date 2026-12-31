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
export const RELEASE_OUTCOMES = ["blocked", "needs_approval", "approved", "passed", "unknown"] as const;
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

/** Asks for approval of the code that one scan read. */
export const askApprovalInput = z.strictObject({
  /** Without it, the app has no source and is approved for its address and details. */
  scanId: z.uuid().optional(),
  note: z.string().trim().max(1_000, "Use 1,000 characters or fewer").default(""),
});
export type AskApprovalInput = z.input<typeof askApprovalInput>;
export const decideApprovalInput = z
  .strictObject({
    decision: z.enum(["approve", "decline"]),
    note: z.string().trim().max(1_000, "Use 1,000 characters or fewer").default(""),
  })
  .refine((v) => v.decision === "approve" || v.note, { path: ["note"], error: "Say why, so they know what to change" });
export type DecideApprovalInput = z.input<typeof decideApprovalInput>;

export const WAIVER_DAYS = [7, 30, 60, 90] as const;
const reason = z.string().trim().min(1, "Say why").max(1_000, "Use 1,000 characters or fewer");
/** Accepting a problem always ends. Saying that it isn't one lasts as long as the finding stays the same. */
export const askWaiverInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accepted"), reason, days: z.int().min(1).max(3_650) }),
  z.strictObject({ kind: z.literal("not_a_problem"), reason, days: z.undefined().optional() }),
]);
export type AskWaiverInput = z.output<typeof askWaiverInput>;
export type WaiverKind = AskWaiverInput["kind"];
/** `outdated` is when the finding is more serious than what was asked about, or was fixed before anyone answered. */
export type WaiverState = "waiting" | "approved" | "declined" | "withdrawn" | "ended" | "expired" | "outdated";

/** `outdated` is for code that isn't the newest anymore, and `expired` for an approval that lasted long enough. */
export type ApprovalState = "waiting" | "approved" | "declined" | "withdrawn" | "outdated" | "expired";
/** What an app or a pull request shows about the approval of its newest code. */
export type ApprovalRef = { id: string; state: "waiting" | "approved"; expiresAt: string | null };
