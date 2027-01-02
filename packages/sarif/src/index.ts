import { createHash } from "node:crypto";
import {
  type AskedCheck,
  compareVersions,
  type FindingReview,
  isRequired,
  type ListedPackage,
  PACKAGE_GAPS,
  type Package,
  type PackageGap,
  packageAdvice,
  type Reach,
  type ScanReview,
  type SeenAgentFile,
  type StandardRef,
  type WhyUnchecked,
} from "@palouse/schemas";
import { z } from "zod";

export * from "./outside.ts";

/**
 * Turns what the scanner sends back into findings. The scanner reads hostile code, so its output is
 * treated as hostile too: checked, cut to size and cleaned of hidden characters.
 */
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export type Category = "secrets" | "dependencies" | "code" | "config" | "standards";
export type Confidence = "high" | "medium" | "low";
export type { Package };
export type ScanFinding = {
  /** Stays the same when code above it moves, so a finding can be followed from scan to scan. */
  fingerprint: string;
  category: Category;
  severity: Severity;
  confidence: Confidence;
  reach: Reach;
  ruleId: string;
  title: string;
  message: string;
  path: string;
  line: number | null;
  /** The lines around it, with secrets already taken out. */
  snippet: { startLine: number; text: string } | null;
  package: Package | null;
  link: string | null;
  tools: string[];
  review: FindingReview | null;
  /** The policy that it breaks. Only our own checks of the organization's policies have one. */
  standard?: StandardRef;
};
export type ToolRun = {
  tool: string;
  version: string;
  ok: boolean;
  ms: number;
  error: string | null;
  /** False when it reported more than we keep, so something missing doesn't mean it's fixed. */
  complete: boolean;
};
export type ScanReport = {
  /** Set when nothing could be scanned. */
  error: string | null;
  runs: ToolRun[];
  findings: ScanFinding[];
  notes: string[];
  files: number;
  /** Ordinary files the scanner was given, whether or not it could read them. */
  seen: number;
  /** Files that weren't read, or not completely. Something missing there doesn't mean it's fixed. */
  skipped: string[];
  vulnerabilityDataAt: Date | null;
  /** What the code says about the systems it uses. Null when that wasn't read. */
  signs: Signs | null;
  /** Every package in its lockfiles, and which files are missing. Null when they weren't listed. */
  packages: Packages | null;
  /** The code, for the AI review. */
  source: Source | null;
  /** What the AI review said, once it has run. */
  review: ScanReview | null;
  /** Which policies it was asked to check, and why some of them weren't. Null when it couldn't be asked. */
  standards: CheckedStandards | null;
  /** Files for coding agents that hold a part Palouse made. Null when nobody looked. */
  agentFiles: SeenAgentFile[] | null;
};
export type CheckedStandards = { asked: AskedCheck[]; unchecked: { check: AskedCheck; why: WhyUnchecked }[] };

export const TOOLS = ["gitleaks", "opengrep", "trivy", "osv-scanner", "palouse"] as const;
/** Good advice about keeping an app running. Nobody can attack an app because it's missing. */
const NOT_SECURITY: Record<string, string> = { "DS-0026": "add a health check" };
const MAX_FINDINGS = 3_000;
const MAX_SKIPPED = 5_000;

// Control characters, except tab and new line, and marks that hide or reorder text.
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufffe\uffff]/gu;
export const cleanLines = (s: string, max: number) =>
  s
    .slice(0, max * 2)
    .replace(HIDDEN, (c) => (c === "\n" || c === "\t" ? c : ""))
    .toWellFormed()
    .slice(0, max);
export const clean = (s: string, max: number) => cleanLines(s, max).replace(/\s+/g, " ").trim();

const text = z.object({ text: z.string().default("") }).default({ text: "" });
const region = z.object({ startLine: z.number().int().positive().optional(), snippet: text.optional() });
const rule = z.object({
  id: z.string(),
  shortDescription: text,
  helpUri: z.string().optional(),
  defaultConfiguration: z.object({ level: z.string().optional() }).optional(),
  deprecatedIds: z.array(z.string()).max(50).default([]),
  properties: z
    .object({
      "security-severity": z.coerce.number().optional().catch(undefined),
      tags: z.array(z.string()).default([]).catch([]),
      title: z.string().optional(),
      category: z.string().optional(),
    })
    .default({ tags: [] }),
});
const result = z.object({
  ruleId: z.string(),
  level: z.string().optional(),
  message: text,
  properties: z
    .object({
      confidence: z.enum(["high", "medium", "low"]).optional().catch(undefined),
      severity: z.enum(SEVERITIES).optional().catch(undefined),
      check: z.number().int().nonnegative().optional().catch(undefined),
      name: z.string().nullish().catch(undefined),
    })
    .optional()
    .catch(undefined),
  locations: z
    .array(
      z.object({
        physicalLocation: z
          .object({
            artifactLocation: z.object({ uri: z.string().optional() }).default({}),
            region: region.optional(),
            contextRegion: region.optional(),
          })
          .optional(),
      }),
    )
    .default([]),
});
const sarif = z.object({
  runs: z
    .array(
      z.object({
        tool: z.object({ driver: z.object({ rules: z.array(rule).default([]) }) }).optional(),
        results: z
          .array(result)
          .nullish()
          .transform((r) => r ?? []),
      }),
    )
    .max(20),
});
const source = z.object({
  files: z.array(z.object({ path: z.string().max(1_000), text: z.string(), cut: z.boolean() })).max(20_000),
  left: z.array(z.string()).max(1_000),
  leftCount: z.number().int().nonnegative(),
  imports: z.array(z.object({ name: z.string(), files: z.array(z.string()).max(20).nullable() })).max(5_000),
});
const signs = z.object({
  list: z
    .array(
      z.object({
        kind: z.enum(["package", "setting", "host", "file"]),
        // Names only. Anything that looks like more than a name isn't one.
        name: z.string().regex(/^[@*\w][\w@*./:-]{0,199}$/),
        path: z.string().max(1_000),
        line: z.number().int().positive().nullable(),
        called: z.boolean(),
      }),
    )
    .max(2_000),
  complete: z.boolean(),
});
export type Signs = z.output<typeof signs>;
const packages = z.object({
  list: z
    .array(
      z.object({
        ecosystem: z.string().regex(/^[a-z][a-z0-9.+-]{0,30}$/),
        name: z.string(),
        version: z.string(),
        path: z.string(),
        direct: z.boolean().nullable(),
        dev: z.boolean(),
      }),
    )
    .max(20_000),
  missing: z.array(z.object({ path: z.string(), why: z.enum(PACKAGE_GAPS) })).max(200),
  cut: z.boolean(),
});
export type Packages = { list: ListedPackage[]; missing: { path: string; why: PackageGap }[]; cut: boolean };
function readPackages({ list, missing, cut }: z.output<typeof packages>): Packages {
  const cleaned = list.map((p) => ({
    ...p,
    name: clean(p.name, 300),
    version: clean(p.version, 200),
    path: clean(p.path, 1_000),
  }));
  const named = cleaned.filter((p) => p.name && p.version && p.path);
  return {
    list: named,
    missing: missing.map((m) => ({ ...m, path: clean(m.path, 1_000) })),
    cut: cut || named.length < list.length,
  };
}
/** The code for the AI review, with its secrets taken out in the scanner. It's never stored. */
export type Source = z.output<typeof source>;
const output = z.object({
  version: z.literal(1),
  error: z.string().nullable(),
  files: z
    .object({
      files: z.number().int().nonnegative(),
      seen: z.number().int().nonnegative().default(0),
      skipped: z.array(z.string()).default([]),
    })
    .default({ files: 0, seen: 0, skipped: [] }),
  notes: z.array(z.string()).max(50).default([]),
  vulnerabilityDataAt: z.iso.datetime().nullable().optional(),
  origins: z
    .array(
      z.object({
        path: z.string(),
        name: z.string(),
        version: z.string(),
        via: z.array(z.string()).max(100),
        live: z.boolean().nullable().default(null),
      }),
    )
    .max(5_000)
    .default([]),
  /** Missing from scanners that don't look for it. A bad one never costs a scan its findings. */
  signs: signs.nullish().catch(null),
  packages: packages.nullish().catch(null),
  /** One for each policy check that it was asked to do, in the same order. */
  standards: z
    .array(z.object({ ok: z.boolean(), why: z.enum(["packages", "code", "many"]).nullable() }))
    .max(1_000)
    .nullish()
    .catch(null),
  agentFiles: z
    .array(
      z.object({
        path: z.string().max(1_000),
        from: z
          .string()
          .regex(/^[0-9a-f]{16}$/)
          .nullable(),
        edited: z.boolean(),
      }),
    )
    .max(50)
    .nullish()
    .catch(null),
  /** Only when it was asked for. */
  source: source.optional(),
  /** Reported files that aren't part of the running app. Missing from scanners that don't check. */
  notLive: z.array(z.string()).max(10_000).optional(),
  tools: z
    .array(
      z.object({
        name: z.string(),
        version: z.string(),
        ok: z.boolean(),
        ms: z.number().nonnegative(),
        error: z.string().nullable(),
        truncated: z.boolean().default(false),
        sarif: z.unknown(),
      }),
    )
    .max(10),
});
type Rule = z.output<typeof rule>;
type Result = z.output<typeof result>;

const REDACTED = "[secret removed]";
export const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const byScore = (score: number): Severity =>
  score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "medium" : "low";
export const byLevel = (level: string | undefined): Severity =>
  level === "error" ? "high" : level === "note" || level === "none" ? "low" : "medium";
export const link = (value: string | undefined) => {
  const url = URL.parse(value ?? "");
  return url?.protocol === "https:" && !url.username && !url.password ? url.href.slice(0, 500) : null;
};
/** "Jinja2", "jinja2" and "zope.interface" against "zope-interface": tools spell Python names differently. */
const packageKey = (name: string, path: string) =>
  /\.(json|ya?ml|lock)$/.test(path) && !/poetry|uv|pdm|Pipfile/.test(path)
    ? name.toLowerCase()
    : name.toLowerCase().replace(/[-_.]+/g, "-");

const SECRET_NAMES: Record<string, string> = {
  jwt: "Access token (JWT) in the code",
  "generic-api-key": "Key or password in the code",
  "private-key": "Private key in the code",
};
const secretName = (id: string) =>
  SECRET_NAMES[id] ?? `Secret in the code: ${id.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase())}`;
const SECRET_ADVICE =
  "Anyone who can see this code can use it. Make a new one, turn this one off, and keep the new one in a secret store. Deleting the line isn't enough, because old versions of the code still have it.";

type Draft = Omit<ScanFinding, "fingerprint" | "review"> & { tool: string; key: string[] };

const POLICY_RULE = "palouse-standard";
/**
 * What breaks a policy. The scanner only says which check and where. Its title, guidance and severity come from the
 * policy itself, so nothing in a repository can change them. Null when it's about a check that nobody asked for.
 */
function fromStandard(r: Result, asked: AskedCheck[]): Draft | null {
  const check = asked[r.properties?.check ?? -1];
  const name = r.properties?.name;
  if (!check || (isRequired(check.kind) ? name != null : !check.names.includes(name ?? ""))) return null;
  const names = name ? [name] : check.names;
  const { path, line, snippet } = place(r);
  const { standardId, version, kind, title, guidance, severity } = check;
  return {
    tool: "palouse",
    tools: ["palouse"],
    // Without the code or the version, so its history goes on when the policy gets better words.
    key: [POLICY_RULE, standardId, kind, ...names.map((n) => n.toLowerCase()).sort(), "", name ? path : ""],
    category: "standards",
    severity,
    confidence: r.properties?.confidence ?? "high",
    reach: null,
    ruleId: `${POLICY_RULE}:${kind}`,
    title: clean(`${title}: ${name ? "" : "missing "}${names.join(" or ")}`, 200),
    message: cleanLines(`${clean(r.message.text, 500)}\n\nThe policy says: ${guidance}`, 2_000),
    ...{ path, line, snippet },
    package: null,
    link: null,
    standard: { id: standardId, version, kind, names },
  };
}

function place(r: Result) {
  const at = r.locations[0]?.physicalLocation;
  const around = at?.contextRegion ?? at?.region;
  const body = around?.snippet?.text;
  return {
    path: clean(at?.artifactLocation.uri ?? "", 1_000),
    line: at?.region?.startLine ?? null,
    code: at?.region?.snippet?.text ?? "",
    snippet: body && around?.startLine ? { startLine: around.startLine, text: cleanLines(body, 4_000) } : null,
  };
}

function fromCode(tool: string, r: Result, about: Rule | undefined): Draft {
  const { code, ...at } = place(r);
  const ruleId = clean(r.ruleId.replace(/^(.*\.)?(palouse-)/, "$2"), 200);
  const secret = tool === "gitleaks";
  const confidence = about?.properties.tags.map((t) => /^(high|medium|low) confidence$/i.exec(t)?.[1]).find(Boolean);
  const score = about?.properties["security-severity"];
  const message = clean(r.message.text, 1_000);
  return {
    tool,
    tools: [tool],
    key: [ruleId, at.path, code.replace(/\s+/g, " ").trim()],
    category:
      secret || (tool === "palouse" && about?.properties.category === "secrets")
        ? "secrets"
        : about?.properties.category === "code" || (tool === "opengrep" && about?.properties.category !== "config")
          ? "code"
          : "config",
    severity:
      (tool === "palouse" && r.properties?.severity) ||
      (secret ? "high" : score ? byScore(score) : byLevel(r.level ?? about?.defaultConfiguration?.level)),
    confidence: secret
      ? ruleId.startsWith("generic")
        ? "medium"
        : "high"
      : // Our own checks say it for each place. Nobody else's word is taken for one result.
        ((tool === "palouse" ? r.properties?.confidence : undefined) ??
        (confidence?.toLowerCase() as Confidence | undefined) ??
        "medium"),
    reach: null,
    ruleId,
    title: secret
      ? secretName(ruleId)
      : clean(about?.properties.title ?? about?.shortDescription.text ?? "", 200) || ruleId,
    // Trivy's messages are a list of fields. The last one says what's wrong.
    message: secret ? SECRET_ADVICE : clean(/^Message: (.+)$/m.exec(r.message.text)?.[1] ?? message, 1_000),
    ...at,
    // The scanner takes secrets out. If this one is still there, showing nothing is safer.
    snippet:
      (secret || ruleId.startsWith("palouse-service-key")) && !at.snippet?.text.includes(REDACTED) ? null : at.snippet,
    package: null,
    link: link(about?.helpUri),
  };
}

function fromPackage(tool: string, r: Result, about: Rule | undefined): Draft | null {
  const message = r.message.text;
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(message)?.[1];
  // OSV-Scanner: Package 'marked@0.3.5' is vulnerable to 'CVE-…' (also known as 'GHSA-…').
  const osv = /^Package '(.+)@([^@']+)' is vulnerable to/.exec(message);
  const name = clean(field("Package") ?? osv?.[1] ?? "", 200);
  const version = clean(field("Installed Version") ?? osv?.[2] ?? "", 100);
  if (!name || !version) return null;
  const { path } = place(r);
  const ids = [...new Set([r.ruleId, ...(about?.deprecatedIds ?? [])].map((i) => clean(i, 60)).filter(Boolean))];
  const score = about?.properties["security-severity"];
  const about_ = clean(about?.shortDescription.text ?? "", 200).replace(/^(CVE|GHSA)-[\w-]+: /, "");
  return {
    tool,
    tools: [tool],
    key: [],
    category: "dependencies",
    severity: score ? byScore(score) : byLevel(r.level),
    confidence: "high",
    reach: null,
    ruleId: ids[0] ?? "",
    title: about_ || (ids[0] ?? ""),
    message: "",
    path,
    line: r.locations[0]?.physicalLocation?.region?.startLine ?? null,
    snippet: null,
    package: { name, version, fixedIn: clean(field("Fixed Version") ?? "", 100) || null, ids, via: null },
    link: null,
  };
}

const worst = (a: Severity, b: Severity) => (SEVERITIES.indexOf(a) <= SEVERITIES.indexOf(b) ? a : b);
const rank = (id: string) => (id.startsWith("CVE-") ? 0 : id.startsWith("GHSA-") ? 1 : 2);

const originKey = (...parts: [path: string, name: string, version: string]) => JSON.stringify(parts);
const plainVersion = (version: string) => version.replace(/^v(?=\d)/, "");
/** Small updates that don't fix a flaw keep its finding, so its history carries on. */
const major = (version: string) => /^v?(\d+)/.exec(version)?.[1] ?? version;

/**
 * Two tools check packages and name the same flaw differently, so match them by any id they share.
 * An app can have several versions of one package. Each needs its own fix, so each is its own finding.
 */
function mergePackages(drafts: Draft[], origins: Map<string, { via: string[]; live: boolean | null }>): Draft[] {
  const merged: Draft[] = [];
  const known = new Map<string, Draft>();
  for (const d of drafts) {
    if (!d.package) continue;
    const pack = d.package;
    const base = JSON.stringify([d.path, packageKey(pack.name, d.path), plainVersion(pack.version)]);
    const match = pack.ids.map((id) => known.get(base + id)).find(Boolean);
    if (match?.package) {
      match.severity = worst(match.severity, d.severity);
      match.tools = [...new Set([...match.tools, d.tool])];
      match.line ??= d.line;
      match.package.fixedIn ??= pack.fixedIn;
      match.package.ids = [...new Set([...match.package.ids, ...pack.ids])];
      // The longer description, because one tool cuts them short.
      if (d.title.length > match.title.length || match.title.endsWith("...")) match.title = d.title;
    } else merged.push(d);
    for (const id of pack.ids) known.set(base + id, match ?? d);
  }
  // Old Node Security ids repeat flaws that also have a CVE, without saying which.
  const copy = (d: Draft) => `${d.path}\n${d.package?.name}\n${d.package?.version}`;
  const named = new Set(merged.filter((d) => !d.ruleId.startsWith("NSWG-")).map(copy));
  return merged
    .filter((d) => !d.ruleId.startsWith("NSWG-") || !named.has(copy(d)))
    .map((d) => {
      const pack = d.package as Package;
      pack.ids.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
      const origin = origins.get(originKey(d.path, pack.name, pack.version));
      pack.via = origin?.via ?? null;
      const id = pack.ids[0] ?? "";
      return {
        ...d,
        reach: origin?.live == null ? null : origin.live ? "live" : "dev",
        ruleId: id,
        key: [id, d.path, packageKey(pack.name, d.path), major(pack.version)],
        message: packageAdvice(pack, [pack.fixedIn]),
        link: /^(CVE|GHSA|PYSEC)-[\w-]+$/.test(id) ? `https://osv.dev/vulnerability/${id}` : null,
      };
    });
}

/** `asked` are the policy checks that went along with the scan. */
export function readScan(raw: unknown, asked: AskedCheck[] = []): ScanReport {
  const failed = (error: string): ScanReport => ({
    error,
    runs: [],
    findings: [],
    notes: [],
    files: 0,
    seen: 0,
    skipped: [],
    vulnerabilityDataAt: null,
    signs: null,
    packages: null,
    source: null,
    review: null,
    standards: null,
    agentFiles: null,
  });
  const parsed = output.safeParse(raw);
  if (!parsed.success) return failed("The scanner's results couldn't be read");
  const { data } = parsed;
  if (data.error) return failed(clean(data.error, 300));

  const drafts: Draft[] = [];
  const advice = new Map<string, Set<string>>();
  /** Checks with a result that makes no sense, so their answer can't be trusted either. */
  let odd = false;
  const runs = TOOLS.map((tool): ToolRun => {
    const sent = data.tools.find((t) => t.name === tool);
    if (!sent) return { tool, version: "unknown", ok: false, ms: 0, error: "It didn't run", complete: false };
    const run = { tool, version: clean(sent.version, 40), ms: Math.round(sent.ms), complete: !sent.truncated };
    if (!sent.ok) return { ...run, ok: false, error: clean(sent.error ?? "It stopped with an error", 200) };
    const read = sarif.safeParse(sent.sarif);
    if (!read.success) return { ...run, ok: false, error: "Its results couldn't be read" };
    for (const { tool: about, results } of read.data.runs) {
      const rules = new Map(about?.driver.rules.map((r) => [r.id, r]));
      for (const r of results) {
        const rule = rules.get(r.ruleId);
        if (tool === "palouse" && r.ruleId === POLICY_RULE) {
          const broken = fromStandard(r, asked);
          if (broken) drafts.push(broken);
          else odd = true;
          continue;
        }
        const isPackage = tool === "osv-scanner" || (tool === "trivy" && /^Installed Version: /m.test(r.message.text));
        const draft = isPackage ? fromPackage(tool, r, rule) : fromCode(tool, r, rule);
        if (!draft) return { ...run, ok: false, error: "Its results couldn't be read" };
        const tip = Object.hasOwn(NOT_SECURITY, draft.ruleId) && NOT_SECURITY[draft.ruleId];
        if (tip) advice.set(tip, (advice.get(tip) ?? new Set()).add(draft.path));
        else drafts.push(draft);
      }
    }
    return { ...run, ok: true, error: null };
  });

  const origins = new Map(
    data.origins.map((o) => [
      originKey(clean(o.path, 1_000), clean(o.name, 200), clean(o.version, 100)),
      { via: o.via.map((name) => clean(name, 200)).filter(Boolean), live: o.live },
    ]),
  );
  const notLive = data.notLive && new Set(data.notLive.map((p) => clean(p, 1_000)));
  const reachOf = (d: Draft): Reach => {
    // Whoever can see the code can use a secret in it, wherever it is.
    if (d.category === "secrets") return "live";
    if (notLive?.has(d.path)) return "dev";
    if (!d.package) return notLive ? "live" : null;
    // A Python list of what to install, other than the ones for development.
    return d.reach ?? (notLive && /(^|\/)requirements\.txt$/.test(d.path) ? "live" : null);
  };
  const notes = data.notes.map((n) => clean(n, 1_000));
  for (const [tip, paths] of advice) {
    const [first, ...more] = paths;
    const where = more.length ? `${first} and ${more.length} more` : first;
    notes.push(`To keep the app running, ${tip} (${where}). This isn't a security problem, so it's not in the list.`);
  }
  // Gitleaks finds the secrets that are taken out of everyone's results. Without it, what the others say about
  // the code could hold one, and wouldn't match what's stored from other scans. So only packages are kept.
  const safe = runs.find((r) => r.tool === "gitleaks")?.ok;
  const seen = new Map<string, number>();
  if (!safe && drafts.some((d) => !d.package)) {
    notes.push("Gitleaks didn't finish, so new problems in the code aren't shown. They could contain secrets.");
  }
  const all = [...(safe ? drafts.filter((d) => !d.package) : []), ...mergePackages(drafts, origins)]
    .sort(
      (a, b) =>
        SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
        a.path.localeCompare(b.path) ||
        compareVersions(a.package?.version ?? "", b.package?.version ?? "") ||
        (a.line ?? 0) - (b.line ?? 0),
    )
    .map(({ tool, key, ...d }): ScanFinding => {
      const base = hash(...key);
      const nth = seen.get(base) ?? 0;
      seen.set(base, nth + 1);
      // The same line can appear twice in a file. Each copy is its own finding.
      return {
        ...d,
        review: null,
        reach: reachOf({ ...d, tool, key }),
        fingerprint: nth ? hash(base, String(nth)) : base,
      };
    });
  const findings = all.slice(0, MAX_FINDINGS);
  if (all.length > findings.length || runs.some((r) => r.ok && !r.complete)) {
    notes.push(`There were too many findings to keep them all, so this shows ${findings.length} of them.`);
  }
  const own = runs.find((r) => r.tool === "palouse");
  const answers = data.standards;
  // Not from a scanner that's too old to know about them, and not from one that left something out.
  const answered = own?.ok && own.complete && safe && !odd && all.length === findings.length;
  const unchecked = asked.flatMap((check, i): CheckedStandards["unchecked"] => {
    const answer = answered && answers?.length === asked.length ? answers[i] : undefined;
    return answer?.ok ? [] : [{ check, why: answer?.why ?? "failed" }];
  });
  const cut = all.length > findings.length || !safe || data.files.skipped.length > MAX_SKIPPED;
  return {
    error: null,
    runs: cut ? runs.map((r) => ({ ...r, complete: false })) : runs,
    findings,
    notes,
    files: data.files.files,
    seen: data.files.seen,
    skipped: data.files.skipped.slice(0, MAX_SKIPPED).map((p) => clean(p, 1_000)),
    vulnerabilityDataAt: data.vulnerabilityDataAt ? new Date(data.vulnerabilityDataAt) : null,
    // Without Gitleaks, a secret could be in a name.
    signs:
      safe && data.signs && runs.some((r) => r.tool === "palouse" && r.ok)
        ? { ...data.signs, list: data.signs.list.map((s) => ({ ...s, path: clean(s.path, 1_000) })) }
        : null,
    packages: safe && data.packages ? readPackages(data.packages) : null,
    source: (safe && data.source) || null,
    review: null,
    standards: { asked, unchecked },
    agentFiles: (safe && data.agentFiles?.map((f) => ({ ...f, path: clean(f.path, 1_000) }))) || null,
  };
}

const part = z.object({ ok: z.boolean(), ms: z.number().nonnegative(), error: z.string().nullable() });
const urlCheck = z.object({
  error: z.string().nullable(),
  page: part,
  scripts: part,
  problems: z
    .array(
      z.object({
        rule: z.enum([
          "palouse-service-key-live",
          "palouse-wildcard-cors",
          "palouse-security-headers",
          "palouse-cookie-settings",
          "palouse-no-https",
        ]),
        about: z.string().max(100),
        severity: z.enum(SEVERITIES),
        title: z.string(),
        message: z.string(),
        // It's shown as a link.
        path: z
          .string()
          .max(3_000)
          .regex(/^https?:\/\//),
      }),
    )
    .max(50),
  notes: z.array(z.string()).max(10),
  files: z.number().int().nonnegative(),
});
/**
 * What the check of a live address sends back. It read an outside website, so it's checked like the scanner's answer.
 * Its own tool names keep its findings apart: a scan of the code never closes one, and it never closes one of theirs.
 * The one exception is what the code says about security headers. finishScan has that.
 */
export function readUrlCheck(raw: unknown): ScanReport {
  const read = urlCheck.safeParse(raw);
  const data = read.data;
  const report = {
    runs: [],
    findings: [],
    notes: [],
    files: 0,
    seen: 0,
    skipped: [],
    vulnerabilityDataAt: null,
    signs: null,
    packages: null,
    source: null,
    review: null,
    standards: null,
    agentFiles: null,
  };
  if (!data) return { ...report, error: "The check's results couldn't be read" };
  if (data.error) return { ...report, error: clean(data.error, 500) };
  const run = (tool: string, p: z.output<typeof part>): ToolRun => ({
    tool,
    version: "1",
    ok: p.ok,
    ms: Math.round(p.ms),
    error: p.ok ? null : clean(p.error ?? "It stopped with an error", 200),
    complete: true,
  });
  return {
    ...report,
    error: null,
    runs: [run("live-page", data.page), run("live-scripts", data.scripts)],
    findings: data.problems.map((p) => {
      const key = p.rule === "palouse-service-key-live";
      return {
        // Not the path: a script gets a new name every time the app is built.
        fingerprint: hash("live", p.rule, p.about),
        category: key ? "secrets" : "config",
        severity: p.severity,
        confidence: "high",
        reach: "live",
        ruleId: p.rule,
        title: clean(p.title, 200),
        message: clean(p.message, 1_500),
        path: clean(p.path, 1_000),
        line: null,
        snippet: null,
        package: null,
        link: null,
        tools: [key ? "live-scripts" : "live-page"],
        review: null,
      };
    }),
    notes: data.notes.map((n) => clean(n, 1_000)),
    files: data.files,
  };
}
