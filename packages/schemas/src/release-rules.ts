import { z } from "zod";
import type { PersonRef, RiskTier } from "./index.ts";
import { OUTSIDE_NAME, outsideLabel } from "./outside.ts";

/** Every check that release rules can name. Others arrive with the data they need. An unknown one is an error. */
export const POLICY_CHECKS = [
  "secrets",
  "severity>=critical",
  "severity>=high",
  "severity>=medium",
  "severity>=low",
  "stale-scan",
  "sensitive-systems",
  "standards",
  "missing-owner",
  "late-review",
] as const;
export type KnownCheck = (typeof POLICY_CHECKS)[number];
/** `scanner:codeql` asks for a complete and recent result from a scanner that the customer runs. */
export type PolicyCheck = KnownCheck | `scanner:${string}`;
export const isScannerCheck = (check: string): check is `scanner:${string}` =>
  check.startsWith("scanner:") && OUTSIDE_NAME.test(check.slice("scanner:".length));
/** What each check looks for, to follow "Blocked by" or "Warning". */
const LABEL: Record<KnownCheck, string> = {
  secrets: "Leaked secrets",
  "severity>=critical": "Critical findings",
  "severity>=high": "Findings that are high or critical",
  "severity>=medium": "Findings that are medium or higher",
  "severity>=low": "Findings of any severity",
  "stale-scan": "A scan that's too old",
  "sensitive-systems": "Systems that still need approval",
  standards: "Policies that the app doesn't follow",
  "missing-owner": "Missing owner",
  "late-review": "Late answer on whether it's still needed",
};
export const checkLabel = (check: PolicyCheck) =>
  isScannerCheck(check)
    ? `No complete, recent result from ${outsideLabel(check.slice("scanner:".length))}`
    : LABEL[check as KnownCheck];
/** What a check that didn't pass found. Not knowing whether a policy is followed isn't the same as breaking it. */
export const failText = ({ check, findings, unchecked = 0 }: CheckResult) => {
  const left = `${unchecked === 1 ? "1 policy check" : `${unchecked} policy checks`} couldn't be done, and that doesn't count as a pass`;
  if (unchecked && !findings) return left;
  return `${checkLabel(check)}${findings ? ` (${findings})` : ""}${unchecked ? `. ${left}` : ""}`;
};
/** For a check that passed. The labels say what they look for, so a pass is that there was none. */
export const passLabel = (check: PolicyCheck) =>
  isScannerCheck(check)
    ? `Recent result from ${outsideLabel(check.slice("scanner:".length))}`
    : `No ${LABEL[check as KnownCheck].replace(/^A /, "").replace(/^./, (c) => c.toLowerCase())}`;

/** Unknown is for a scan that failed, was partial or never ran. It never counts as a pass. */
export const RELEASE_OUTCOMES = ["blocked", "needs_approval", "approved", "passed", "unknown"] as const;
export type ReleaseOutcome = (typeof RELEASE_OUTCOMES)[number];

export type CheckResult = {
  check: PolicyCheck;
  /** What the rules ask for when it fails. */
  level: "block" | "warn";
  /** A check that would block only warns when Palouse isn't sure about any of what it found. */
  result: "pass" | "warn" | "block";
  /** Findings behind the result, or systems for `sensitive-systems`. Zero for a check that doesn't count anything. */
  findings: number;
  /** How many of those the AI review ruled out, and wait for a reviewer to agree. */
  waiting: number;
  /** For `standards`: how many checks nobody could answer. They fail it, because not knowing is never a pass. */
  unchecked?: number;
};
export type Release = {
  outcome: ReleaseOutcome;
  checks: CheckResult[];
  /** How many people have to approve. Zero when nobody has to. */
  approvals: number;
  /** Null for the rules that Palouse comes with, which count until an admin publishes others. */
  rulesVersion: number | null;
};
/** The rules as sentences, the strictest tier first. */
export type RulesInWords = {
  tiers: { tier: RiskTier; blocks: string[]; warns: string[]; approval: string }[];
  /** What holds for every app. */
  always: string[];
};
/** The rules an organization has now, or had in some version. */
export type PolicyView = {
  /** Null for the rules that Palouse comes with. */
  version: number | null;
  name: string;
  yaml: string;
  /** Why it was changed. */
  note: string;
  publishedBy: string | null;
  publishedAt: string | null;
  words: RulesInWords;
};
export type PolicyVersionRef = { version: number; note: string; publishedBy: string | null; publishedAt: string };

const yaml = z
  .string("Send the rules as text")
  .min(1, "Write the rules first")
  .max(20_000, "Use 20,000 characters or fewer");
export const previewRulesInput = z.strictObject({ yaml });
export const publishRulesInput = z.strictObject({
  yaml,
  note: z.string().trim().min(1, "Say why you're changing the rules").max(500, "Use 500 characters or fewer"),
  /** The version that was live when the edit began, so nobody overwrites what they haven't seen. */
  basedOn: z.int().positive().nullable(),
});
export type PublishRulesInput = z.output<typeof publishRulesInput>;

export type RulesPreview =
  | { valid: false; problems: { line: number | null; message: string }[] }
  | {
      valid: true;
      words: RulesInWords;
      /** Only the apps whose result would be another one. */
      changes: {
        app: PersonRef;
        riskTier: RiskTier;
        from: ReleaseOutcome;
        to: ReleaseOutcome;
        /** What would block it. */
        because: string[];
      }[];
      /** Apps without a good scan, before and after. */
      unjudged: PersonRef[];
      same: number;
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

/** Marks a system so that each app needs a yes from a reviewer to use it. */
export const systemNeedsApprovalInput = z.strictObject({
  needed: z.boolean(),
  /** What to say when asking. */
  note: z.string().trim().max(500, "Use 500 characters or fewer").default(""),
});
export type SystemNeedsApprovalInput = z.input<typeof systemNeedsApprovalInput>;

export const WAIVER_DAYS = [7, 30, 60, 90] as const;
const reason = z.string().trim().min(1, "Say why").max(1_000, "Use 1,000 characters or fewer");
/** Accepting a problem always ends. Saying that it isn't one lasts as long as the finding stays the same. */
export const askWaiverInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accepted"), reason, days: z.int().min(1).max(3_650) }),
  z.strictObject({ kind: z.literal("not_a_problem"), reason, days: z.undefined().optional() }),
]);
export type AskWaiverInput = z.output<typeof askWaiverInput>;
export const askSystemApprovalInput = z.strictObject({ reason });
export type AskSystemApprovalInput = z.input<typeof askSystemApprovalInput>;
/** Whoever asked can take it back without a reason. Ending an approval needs one. */
export const withdrawSystemApprovalInput = z.strictObject({
  note: z.string().trim().max(1_000, "Use 1,000 characters or fewer").default(""),
});
export type WithdrawSystemApprovalInput = z.input<typeof withdrawSystemApprovalInput>;
/** `reason` waits for someone to say why the app needs it. `ended` is for one that doesn't count anymore. */
export type SystemApprovalState = "reason" | "waiting" | "approved" | "declined" | "withdrawn" | "ended";
/** Where an app stands with a system that needs approval. The id is null until a request has started. */
export type SystemNeed = { id: string | null; state: Exclude<SystemApprovalState, "ended"> };
export type WaiverKind = AskWaiverInput["kind"];
/** `outdated` is when the finding is more serious than what was asked about, or was fixed before anyone answered. */
export type WaiverState = "waiting" | "approved" | "declined" | "withdrawn" | "ended" | "expired" | "outdated";

/** `outdated` is for code that isn't the newest anymore, and `expired` for an approval that lasted long enough. */
export type ApprovalState = "waiting" | "approved" | "declined" | "withdrawn" | "outdated" | "expired";
/** What an app or a pull request shows about the approval of its newest code. */
export type ApprovalRef = { id: string; state: "waiting" | "approved"; expiresAt: string | null };
