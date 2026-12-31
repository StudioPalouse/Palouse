import { SEVERITIES } from "@palouse/schemas";
import { z } from "zod";
import { byLevel, byScore, type Confidence, clean, hash, link, type ScanFinding, type Severity } from "./index.ts";

/**
 * Reads SARIF from a scanner that the customer runs. Nobody here saw the code it read, so secrets can't be taken out by
 * looking for them there. Code is never kept, and all text goes through the patterns that recognize keys.
 */
export const RESULTS_KEPT = 5_000;
export const RESULTS_READ = 25_000;
const RUNS = 20;
const PARTS = 100;

/** The file can't be used at all. The message says why. */
export class ResultsError extends Error {}
export type OutsideReport = {
  version: string;
  /** Why it doesn't count as a complete look at the code. What it found is still true. */
  problem: string | null;
  notes: string[];
  findings: ScanFinding[];
};

const optional = <T extends z.ZodType>(type: T) => type.optional().catch(undefined);
const message = z
  .object({
    text: optional(z.string()),
    id: optional(z.string()),
    arguments: z.array(z.string()).max(PARTS).default([]).catch([]),
  })
  .default({ arguments: [] });
const reference = z.object({
  id: optional(z.string()),
  index: optional(z.number().int()),
  toolComponent: optional(z.object({ index: optional(z.number().int()) })),
});
const rule = z.object({
  id: z.string(),
  shortDescription: optional(message),
  name: optional(z.string()),
  helpUri: optional(z.string()),
  messageStrings: optional(z.record(z.string(), z.object({ text: z.string() }))),
  defaultConfiguration: optional(z.object({ level: optional(z.string()) })),
  properties: z
    .object({
      "security-severity": optional(z.coerce.number().min(0).max(10)),
      tags: z.array(z.string()).default([]).catch([]),
      cwe: z.array(z.string()).default([]).catch([]),
      precision: optional(z.string()),
    })
    .default({ tags: [], cwe: [] })
    .catch({ tags: [], cwe: [] }),
});
const component = z.object({
  name: optional(z.string()),
  version: optional(z.string()),
  semanticVersion: optional(z.string()),
  rules: z.array(rule).max(RESULTS_READ).default([]),
});
const prints = optional(z.record(z.string(), z.string()));
const result = z.object({
  ruleId: optional(z.string()),
  ruleIndex: optional(z.number().int()),
  rule: optional(reference),
  kind: optional(z.string()),
  level: optional(z.string()),
  baselineState: optional(z.string()),
  message,
  partialFingerprints: prints,
  fingerprints: prints,
  locations: z
    .array(
      z.object({
        physicalLocation: optional(
          z.object({
            artifactLocation: optional(z.object({ uri: optional(z.string()) })),
            region: optional(z.object({ startLine: optional(z.number().int().positive().max(2_147_483_647)) })),
          }),
        ),
        logicalLocations: optional(z.array(z.object({ fullyQualifiedName: optional(z.string()) })).max(PARTS)),
      }),
    )
    .default([]),
});
const file = z.object({
  version: z.literal("2.1.0"),
  runs: z
    .array(
      z.object({
        tool: z.object({ driver: component, extensions: z.array(component).max(PARTS).default([]) }),
        // Null means that the tool failed before it looked, and missing that it wasn't meant to look.
        results: z.array(z.unknown()).nullish(),
        invocations: z
          .array(
            z.object({
              executionSuccessful: z.boolean().optional(),
              toolExecutionNotifications: z.array(z.object({ level: optional(z.string()) })).default([]),
              toolConfigurationNotifications: z.array(z.object({ level: optional(z.string()) })).default([]),
            }),
          )
          .default([]),
        versionControlProvenance: z.array(z.object({ revisionId: z.string().optional() })).default([]),
      }),
    )
    .min(1),
});
type Rule = z.output<typeof rule>;
type Result = z.output<typeof result>;

const CONFIDENCE: Record<string, Confidence> = { "very-high": "high", high: "high", medium: "medium", low: "low" };
const SECRET_CWES = ["798", "321", "259", "540"];
const SECRET_ADVICE =
  "Anyone who can see this code can use it. Make a new one, turn this one off, and keep the new one in a secret store. Deleting the line isn't enough, because old versions of the code still have it.";

function categoryOf(id: string, about: Rule | undefined): ScanFinding["category"] {
  const tags = (about?.properties.tags ?? []).map((t) => t.toLowerCase());
  const cwes = [...tags, ...(about?.properties.cwe ?? [])].map((t) => /cwe-0*(\d+)$/i.exec(t)?.[1]);
  if (tags.some((t) => t === "secret" || t === "secrets") || cwes.some((n) => n && SECRET_CWES.includes(n))) {
    return "secrets";
  }
  if (/^SNYK-/i.test(id) || tags.some((t) => t === "vulnerability" || t === "dependency" || t === "dependencies")) {
    return "dependencies";
  }
  return tags.includes("misconfiguration") || tags.includes("iac") ? "config" : "code";
}

/** Always a place inside the repo, so it can't make a link that goes somewhere else. */
function pathOf(uri: string | undefined) {
  let path = uri ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    // A name with a percent sign in it.
  }
  return path
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split(/[\\/]/)
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

export function readResults(
  raw: unknown,
  {
    tool,
    commit,
    folder,
    redact,
  }: {
    /** How it's named with what it finds, so that it never mixes with our own tools. */
    tool: string;
    commit: string;
    /** Where the app is in its repo. Empty for the whole repo. */
    folder: string;
    redact: (text: string) => string;
  },
): OutsideReport {
  const read = file.safeParse(raw);
  if (!read.success) {
    const where = read.error.issues[0]?.path.map(String).join(".");
    throw new ResultsError(`This isn't a SARIF 2.1.0 file that Palouse can read${where ? `. Look at ${where}` : ""}.`);
  }
  const { runs } = read.data;
  if (runs.length > RUNS) throw new ResultsError(`The file has ${runs.length} runs, and Palouse reads ${RUNS} at most`);
  const total = runs.reduce((n, r) => n + (r.results?.length ?? 0), 0);
  if (total > RESULTS_READ) {
    throw new ResultsError(`The file has ${total} results, and Palouse reads ${RESULTS_READ} at most. Send fewer.`);
  }
  for (const { revisionId } of runs.flatMap((r) => r.versionControlProvenance)) {
    if (revisionId && revisionId.toLowerCase() !== commit) {
      throw new ResultsError("The file says that it's about another commit than the one in the request");
    }
  }
  // Hidden characters go first, or they could split a key so that nothing recognizes it. It's cut last, for the same reason.
  const say = (text: string | undefined, max: number) => clean(redact(clean(text ?? "", 20_000)), max);

  const problems = new Set<string>();
  const drafts: (Omit<ScanFinding, "fingerprint"> & { key: string[] })[] = [];
  let unread = 0;
  let elsewhere = 0;
  for (const run of runs) {
    if (!run.results) problems.add("The file doesn't say what the tool found, so it may not have looked.");
    const said = run.invocations.flatMap((i) => [...i.toolExecutionNotifications, ...i.toolConfigurationNotifications]);
    if (run.invocations.some((i) => i.executionSuccessful === false) || said.some((n) => n.level === "error")) {
      problems.add("The tool reported an error, so it may not have looked at everything.");
    }
    const { driver, extensions } = run.tool;
    const parts = [driver, ...extensions];
    const byId = new Map(parts.flatMap((p) => p.rules.map((r) => [r.id, r] as const)));
    const ruleOf = (r: Result): Rule | undefined => {
      const from = r.rule?.toolComponent?.index;
      const list = (from === undefined ? driver : extensions[from])?.rules;
      const index = r.rule?.index ?? r.ruleIndex ?? -1;
      const id = r.ruleId ?? r.rule?.id;
      // Ids can go deeper than the rule: "CA1000/1".
      return (id && (byId.get(id) ?? byId.get(id.replace(/\/[^/]*$/, "")))) || (index >= 0 ? list?.[index] : undefined);
    };
    for (const sent of run.results ?? []) {
      const one = result.safeParse(sent);
      if (!one.success) {
        unread++;
        continue;
      }
      const r = one.data;
      // Results can also say that something is fine, or that an earlier problem is gone.
      if (["pass", "notApplicable", "informational"].includes(r.kind ?? "fail") || r.baselineState === "absent")
        continue;
      const about = ruleOf(r);
      const id = say(r.ruleId ?? r.rule?.id ?? about?.id, 200);
      const stored = r.message.id;
      const template =
        r.message.text ??
        (stored && about?.messageStrings && Object.hasOwn(about.messageStrings, stored)
          ? about.messageStrings[stored]?.text
          : undefined);
      const text = (template ?? "")
        .slice(0, 20_000)
        .replace(/\{(\d{1,2})\}/g, (whole, n) => r.message.arguments[Number(n)]?.slice(0, 1_000) ?? whole)
        // Links to other places in the file: "depends on a [user-provided value](1)".
        .replace(/\[([^[\]]{1,500})\]\(\d+\)/g, "$1");
      const at = r.locations[0];
      const path = say(pathOf(at?.physicalLocation?.artifactLocation?.uri), 1_000);
      if (path && folder && !path.startsWith(`${folder}/`)) {
        elsewhere++;
        continue;
      }
      if (!id && !text) {
        unread++;
        continue;
      }
      const category = categoryOf(id, about);
      const score = about?.properties["security-severity"];
      const severity: Severity = score ? byScore(score) : byLevel(r.level ?? about?.defaultConfiguration?.level);
      const { primaryLocationLineHash: line, ...partial } = r.partialFingerprints ?? {};
      const marks = line
        ? [line]
        : [partial, r.fingerprints ?? {}]
            .map((p) =>
              Object.entries(p)
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .flat(),
            )
            .find((p) => p.length);
      drafts.push({
        key: [
          tool,
          id,
          path,
          ...(marks ?? ["", clean(text, 20_000), at?.logicalLocations?.[0]?.fullyQualifiedName ?? ""]),
        ],
        category,
        severity,
        confidence: CONFIDENCE[about?.properties.precision ?? ""] ?? "medium",
        // Whoever can see the code can use a secret in it, wherever it is.
        reach: category === "secrets" ? "live" : null,
        ruleId: id || "unknown",
        // Some tools put the secret itself in the message, and no pattern recognizes every password.
        title:
          say(about?.shortDescription?.text ?? about?.name, 200) || (category !== "secrets" && say(text, 200)) || id,
        message: category === "secrets" ? SECRET_ADVICE : say(text, 1_000),
        path,
        line: at?.physicalLocation?.region?.startLine ?? null,
        snippet: null,
        package: null,
        link: link(about?.helpUri),
        tools: [tool],
        review: null,
      });
    }
  }
  if (unread) problems.add(`${unread} of its results couldn't be read.`);
  if (drafts.length > RESULTS_KEPT) {
    problems.add(`It found ${drafts.length} problems, and Palouse keeps the ${RESULTS_KEPT} most serious.`);
  }
  const seen = new Map<string, number>();
  const findings = drafts
    .map(({ key, ...f }): ScanFinding => {
      const base = hash("outside", ...key);
      const nth = seen.get(base) ?? 0;
      seen.set(base, nth + 1);
      // The same line can appear twice in a file. Each copy is its own finding.
      return { ...f, fingerprint: nth ? hash(base, String(nth)) : base };
    })
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
    .slice(0, RESULTS_KEPT);
  const { semanticVersion, version } = runs[0]?.tool.driver ?? {};
  return {
    version: say(semanticVersion ?? version, 40) || "unknown",
    problem: [...problems].join(" ") || null,
    notes: elsewhere
      ? [
          `${elsewhere === 1 ? "1 result was" : `${elsewhere} results were`} about files outside ${folder}, so ${elsewhere === 1 ? "it isn't" : "they aren't"} listed here. Paths have to start at the top of the repo.`,
        ]
      : [],
    findings,
  };
}
