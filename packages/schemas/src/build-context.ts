import { DESIGN_TEXT_MAX, type DesignSystemInUse, designSystemText } from "./design-system.ts";
import type { PersonRef, RiskTier, Standard, SystemNeed } from "./index.ts";
import type { RulesInWords } from "./release-rules.ts";
import { standardApplies, standardText } from "./standards.ts";

/** In characters, so roughly 6,000 tokens. An agent still has room to work after reading it. */
export const BUILD_CONTEXT_MAX = 24_000;
/** Room for the rest: the release rules, and what surrounds them. */
const RESERVED = 4_000;

export type SystemNote = PersonRef & {
  needsApproval: boolean;
  /** What an admin wants to know from whoever asks. */
  approvalNote: string;
  /** Null when the app isn't in Palouse yet. */
  state: SystemNeed["state"] | null;
};
export type BuildParts = {
  riskTier: RiskTier;
  rules: { version: number | null; words: RulesInWords };
  systems: SystemNote[];
  /** Null when the organization hasn't published one. */
  designSystem: DesignSystemInUse | null;
  standards: { applies: Standard[]; unsure: Standard[] };
};
type Ref = { id: string; title: string; version: number };
export type BuildContext = {
  /** What this was worked out for. */
  about: {
    app: PersonRef | null;
    riskTier: RiskTier;
    systems: string[];
    /** Asked about, and not in Palouse. */
    unknownSystems: string[];
    unknownTeam: string | null;
  };
  text: string;
  versions: {
    /** Null for the rules that Palouse comes with. */
    releaseRules: number | null;
    policies: Ref[];
    designSystem: { id: string; name: string; version: number } | null;
  };
  /** Didn't fit, so nothing in the text says what these are about. */
  leftOut: Ref[];
};

const refOf = ({ id, title, version }: Standard): Ref => ({ id, title, version });
const firstLine = (text: string) => {
  const [line = ""] = text.split("\n", 1);
  return line.length > 160 ? `${line.slice(0, 160)}...` : line;
};
const APPROVAL: Record<SystemNeed["state"], string> = {
  reason: "nobody has asked for approval for this app yet. Ask the person you work for to do that in Palouse",
  waiting: "approval for this app has been asked for, and isn't given yet",
  approved: "approved for this app",
  withdrawn: "approval for this app was taken back. Tell the person you work for",
  declined: "declined for this app. Don't connect to it, and tell the person you work for",
};

/**
 * What to know before building something, as text for a coding agent. Files that Palouse exports and agents that ask
 * both get it from here. Required policies are always whole. If it gets too long, the least important parts go first.
 */
export function writeBuildContext(
  { riskTier, rules, systems, designSystem, standards }: BuildParts,
  /** A file is for an agent that can't ask Palouse for more. */
  { file = false, max = BUILD_CONTEXT_MAX }: { file?: boolean; max?: number } = {},
) {
  const all = [...standards.applies, ...standards.unsure].sort((a, b) => a.title.localeCompare(b.title, "en"));
  const used = new Set(systems.map((s) => s.id));
  const required = all.filter((s) => s.required);
  const forSystem = all.filter((s) => !s.required && s.appliesTo.systemIds.some((id) => used.has(id)));
  const others = all.filter((s) => !required.includes(s) && !forSystem.includes(s));
  const whole = (s: Standard) => `#${standardText(s)}\n\n(Version ${s.version})`;

  const tier = rules.words.tiers.find((t) => t.tier === riskTier);
  const list = (items: string[] | undefined) => (items?.length ? items.map((i) => `- ${i}`) : ["- Nothing"]);
  const approvals = systems.filter((s) => s.needsApproval);
  const parts = [
    ...(all.length ? [] : ["This organization hasn't published any policies for this yet."]),
    ...(required.length ? ["## Required policies", ...required.map(whole)] : []),
    [
      `## Release rules for the ${riskTier} risk tier (${rules.version === null ? "the ones Palouse comes with" : `version ${rules.version}`})`,
      ...["", "These stop a release:", ...list(tier?.blocks)],
      ...["", "These only give a warning:", ...list(tier?.warns)],
      ...["", `Approval: ${tier?.approval ?? "Unknown."}`, "", ...rules.words.always.map((a) => `- ${a}`)],
    ].join("\n"),
    ...(approvals.length
      ? [
          [
            "## Systems that need approval",
            "",
            ...approvals.map(
              (s) =>
                `- ${s.name}: ${s.state ? APPROVAL[s.state] : "needs approval for each app that uses it"}.${s.approvalNote ? ` What to say when asking: ${s.approvalNote}` : ""}`,
            ),
          ].join("\n"),
        ]
      : []),
  ];
  const end =
    "Palouse checks the result itself, and people approve it. Don't tell anyone that the app passed, is approved or can be released.";
  // A file names what was left out, and that takes more room.
  let left = max - parts.join("\n\n").length - end.length - (file ? 600 : 200);
  const leftOut: Ref[] = [];
  /** Keeps what fits, in order, and notes the rest. */
  const fit = (heading: string, items: Standard[], write: (s: Standard) => string, between: string) => {
    left -= heading.length + 2;
    const kept: string[] = [];
    for (const s of items) {
      const text = write(s);
      if (text.length + between.length > left) {
        leftOut.push(refOf(s));
        continue;
      }
      left -= text.length + between.length;
      kept.push(text);
    }
    if (kept.length) parts.push(`${heading}\n\n${kept.join(between)}`);
  };
  fit("## Policies for the systems this app uses", forSystem, whole, "\n\n");
  const design = designSystem && designSystemText(designSystem, Math.min(DESIGN_TEXT_MAX, left));
  if (design) {
    parts.push(design);
    left -= design.length + 2;
  } else if (designSystem) {
    parts.push(`The design system, ${designSystem.name}, didn't fit here. Read it in Palouse.`);
  }
  fit(
    file
      ? "## Other policies. When one is about what you're doing, ask for the whole text from Palouse"
      : "## Other policies. Read one with get_standard when it's about what you're doing",
    others,
    (s) => `- ${s.title} (version ${s.version}): ${firstLine(s.guidance)}`,
    "\n",
  );
  if (leftOut.length) {
    const names = leftOut.slice(0, 5).map((l) => (l.title.length > 80 ? `${l.title.slice(0, 80)}...` : l.title));
    const more = leftOut.length > 5 ? ` and ${leftOut.length - 5} more` : "";
    parts.push(
      `${leftOut.length === 1 ? "1 policy" : `${leftOut.length} policies`} didn't fit here${file ? `: ${names.join(", ")}${more}. Read them on the Policies page in Palouse` : '. See "leftOut"'}.`,
    );
  }
  return { text: [...parts, end].join("\n\n"), policies: all.map(refOf), leftOut };
}

/**
 * Whether the required policies for some risk tier fill the text by themselves. They're still sent whole, so this is
 * for admins to hear about. Null when they fit.
 */
export function requiredTooLong(standards: Standard[]): string | null {
  const required = standards.filter((s) => s.required);
  const longest = (["personal", "team", "business-critical"] as const).map((riskTier) => ({
    riskTier,
    size: required
      .filter((s) => standardApplies(s, { riskTier }) !== "no")
      .reduce((n, s) => n + standardText(s).length, 0),
  }));
  const over = longest.filter((l) => l.size > BUILD_CONTEXT_MAX - RESERVED).map((l) => l.riskTier);
  return over.length
    ? `The required policies for ${over.join(" and ")} apps are too long for coding agents to take in well. Shorten some, or make fewer of them required.`
    : null;
}
