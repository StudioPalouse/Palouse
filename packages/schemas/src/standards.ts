import { checkText } from "./checks.ts";
import type { BuilderTool, Classification, RiskTier, Standard, StandardContent } from "./index.ts";

export const STANDARD_FIELDS = [
  ...["title", "topic", "guidance", "use", "avoid", "required", "owner", "appliesTo", "checks"],
] as (keyof StandardContent)[];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Which parts differ. Both have to come out of `standardContent`, which puts their fields in the same order. */
export const standardChanges = (before: StandardContent, after: StandardContent) =>
  STANDARD_FIELDS.filter((f) => !same(before[f], after[f]));

/**
 * A suggestion only knows the version it was written from. This puts what it changes on top of the live one, so
 * publishing it can't undo what others did in between. Both changed a part of `conflicts`, so someone has to look.
 */
export function mergeStandard(base: StandardContent, live: StandardContent, suggested: StandardContent) {
  const theirs = standardChanges(base, suggested);
  const since = standardChanges(base, live);
  return {
    merged: { ...live, ...Object.fromEntries(theirs.map((f) => [f, suggested[f]])) } as StandardContent,
    since,
    conflicts: theirs.filter((f) => since.includes(f) && !same(live[f], suggested[f])),
  };
}

/** What someone is building. A part that's left out isn't known. */
export type BuildTarget = {
  riskTier?: RiskTier | undefined;
  /** Null when no team has it. */
  teamId?: string | null | undefined;
  builderTool?: BuilderTool | undefined;
  systems?: { id: string; classification?: Classification | undefined }[] | undefined;
};
export type Applies = "yes" | "no" | "unsure";

/**
 * Whether a standard counts for something. Each part that names anything has to fit, and one of the things it names is
 * enough. "unsure" means that a part can't be judged and none says no. It's never quietly left out.
 */
export function standardApplies({ appliesTo: to }: Pick<StandardContent, "appliesTo">, target: BuildTarget): Applies {
  const { riskTier, teamId, builderTool, systems } = target;
  const known = systems?.flatMap((s) => s.classification ?? []) ?? [];
  const oneOf = (wanted: readonly string[], has: readonly string[] | undefined): Applies =>
    !wanted.length ? "yes" : has === undefined ? "unsure" : has.some((h) => wanted.includes(h)) ? "yes" : "no";
  const parts = [
    oneOf(to.riskTiers, riskTier && [riskTier]),
    oneOf(to.teamIds, teamId === undefined ? undefined : teamId === null ? [] : [teamId]),
    oneOf(to.builderTools, builderTool === undefined || builderTool === "unknown" ? undefined : [builderTool]),
    // An app without systems says nothing about its data, and one unknown kind of data could be the one that counts.
    oneOf(
      to.data,
      known.some((k) => to.data.includes(k)) || (known.length > 0 && known.length === systems?.length)
        ? known
        : undefined,
    ),
    oneOf(
      to.systemIds,
      systems?.map((s) => s.id),
    ),
  ];
  return parts.includes("no") ? "no" : parts.includes("unsure") ? "unsure" : "yes";
}

const listed = (items: string[]) => items.join(" or ");
/** Who it's for, in words. Null when it's for everything. */
export function standardScope({ appliesTo: to, names }: Pick<Standard, "appliesTo" | "names">): string | null {
  const parts = [
    to.riskTiers.length && `risk tier ${listed(to.riskTiers)}`,
    to.teamIds.length && `team ${listed(to.teamIds.map((id) => names[id] ?? "that was deleted"))}`,
    to.builderTools.length && `built with ${listed(to.builderTools)}`,
    to.data.length && `${listed(to.data)} data`,
    to.systemIds.length && `connects to ${listed(to.systemIds.map((id) => names[id] ?? "a system that was deleted"))}`,
  ].filter((p) => typeof p === "string");
  return parts.length ? parts.join(", ") : null;
}

/** A standard as text for a coding agent. The one place that writes it, so files and tools say the same. */
export function standardText(s: Standard): string {
  const line = (x: StandardContent["use"][number]) =>
    `- ${x.name}${x.package ? ` (\`${x.package}\`)` : ""}${x.note ? `: ${x.note}` : ""}`;
  const scope = standardScope(s);
  return [
    `## ${s.title}`,
    ...(s.required || scope
      ? ["", `${s.required ? "Required. " : ""}${scope ? `Only for: ${scope}.` : ""}`.trim()]
      : []),
    ...["", s.guidance],
    ...(s.use.length ? ["", "Use:", ...s.use.map(line)] : []),
    ...(s.avoid.length ? ["", "Avoid:", ...s.avoid.map(line)] : []),
    ...(s.checks.length ? ["", "Checked on every scan:", ...s.checks.map((c) => `- ${checkText(c)}`)] : []),
  ].join("\n");
}
