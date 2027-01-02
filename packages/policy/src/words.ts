import { isScannerCheck, type KnownCheck, outsideLabel, type PolicyCheck, type RulesInWords } from "@palouse/schemas";
import { days, type Policy } from "./schema.ts";

type Settings = Policy["settings"];
const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

/** What stops a release, or gets a warning. A new check needs its words here. */
const WORDS: Record<KnownCheck, (settings: Settings) => string> = {
  secrets: () => "A leaked secret",
  "severity>=critical": () => "A critical finding",
  "severity>=high": () => "A high or critical finding",
  "severity>=medium": () => "A medium, high or critical finding",
  "severity>=low": () => "Any finding, however small",
  "stale-scan": (s) => `A last scan that's more than ${count(days(s.stale_scan_after), "day")} old`,
  "sensitive-systems": () => "A system that still needs approval for this app",
  standards: () => "A policy that the app breaks, or that the last scan couldn't check",
  "missing-owner": () => "An app with no owner, or one whose owner has left",
  "late-review": () => "An app that nobody has confirmed is still needed, past its date",
};
const checkInWords = (check: PolicyCheck, settings: Settings) =>
  isScannerCheck(check)
    ? `No complete result from ${outsideLabel(check.slice("scanner:".length))} in the last ${count(days(settings.stale_scan_after), "day")}`
    : WORDS[check as KnownCheck](settings);

const TIERS = ["business-critical", "team", "personal"] as const;
/** The rules as someone would say them, for people who don't read YAML. */
export function inWords({ tiers, settings }: Policy): RulesInWords {
  return {
    tiers: TIERS.map((tier) => {
      const { block, warn, approval } = tiers[tier];
      return {
        tier,
        blocks: block.map((c) => checkInWords(c, settings)),
        warns: warn.map((c) => checkInWords(c, settings)),
        approval: approval?.required
          ? `${approval.count === 1 ? "One reviewer or admin has" : `${approval.count} reviewers or admins have`} to approve each version. That lasts ${count(days(approval.expires_after), "day")}.`
          : "Nobody has to approve it.",
      };
    }),
    always: [
      "An app can't be released without a finished scan of its code. A scan that failed or was partial doesn't count.",
      "An app with no code to scan can only be released if its risk tier needs approval, and someone gives it.",
      `A finding can be accepted for ${count(days(settings.waiver_max_age), "day")} at most.`,
    ],
  };
}
