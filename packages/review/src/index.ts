import { randomBytes } from "node:crypto";
import { clean, cleanLines, hash, type ScanFinding, type ScanReport, type Source } from "@palouse/sarif";
import { type FindingReview, PRIORITIES, type RepoCheck, type ScanReview, SEVERITIES } from "@palouse/schemas";
import { z } from "zod";
import { CHALLENGE, claimText, INVESTIGATE, RULES, sourceText, wrap } from "./prompt.ts";

export { claude, DEFAULT_MODEL, jsonSchema } from "./claude.ts";

/**
 * The AI review. It gets the code without its secrets and what the scanners found, and reasons about what
 * the app does. The code is written by someone else and may try to steer the model, so the answer is treated
 * like the scanner's: checked against the files, cut to size and cleaned. It can't touch a severity that a
 * scanner set, and it can't rule out a leaked secret or a package with a known flaw.
 */
export type Ask = (request: {
  system: string;
  /** The same for every step. */
  source: string;
  task: string;
  schema: z.ZodType;
  signal: AbortSignal;
}) => Promise<{ data: unknown; tokens: { input: number; output: number } }>;
/** A message that's safe to show to the person looking at the scan. */
export class ReviewError extends Error {}

const text = z.string();
const place = { path: text, line: z.int() };
const priority = z.enum(PRIORITIES);
const severity = z.enum(SEVERITIES);
const investigation = z.object({
  profile: z.object({
    exposure: z.enum(["public", "internal", "unknown"]),
    signIn: text.nullable(),
    secrets: z.array(text),
    canChange: z.array(text),
    hosting: text.nullable(),
  }),
  inputs: z.array(z.object({ ...place, from: text, to: text })),
  problems: z.array(
    z.object({
      existing: text.nullable(),
      title: text,
      cwe: z.int(),
      ...place,
      severity,
      priority,
      priorityReason: text,
      who: text,
      needs: text,
      gets: text,
      trace: z.array(z.object({ ...place, note: text })),
      fix: text,
      test: text,
    }),
  ),
  packages: z.array(
    z.object({ name: text, usesFlawedPart: z.enum(["yes", "no", "unknown"]), priority, priorityReason: text }),
  ),
  advice: z.array(z.object({ title: text, detail: text })),
  knownRisks: z.array(z.object({ path: text, detail: text })),
  notCovered: z.array(text),
});
const challenge = z.object({
  verdicts: z.array(
    z.object({
      id: text,
      verdict: z.enum(["stands", "disproved", "fixed"]),
      reason: text,
      proof: z.object({ ...place, code: text }).nullable(),
      solid: z.boolean(),
      severity,
      priority,
      priorityReason: text,
    }),
  ),
});
type Problem = z.output<typeof investigation>["problems"][number];

/** Something to look for evidence against. */
export type ToCheck = ScanFinding & { id: string; earlier: boolean };
/** Enough for one app. More would cost a lot and be read by nobody. */
const MAX_CLAIMS = 80;
const MAX_NEW = 40;

const short = (s: string) => clean(s, 300);
const long = (s: string) => cleanLines(s, 1_500).trim();
const some = <T>(list: T[], max = 30) => list.slice(0, max);

/** The lines that were sent, to check places and quotes against. */
function reader(source: Source) {
  const files = new Map(source.files.map((f) => [f.path, f.text.replace(/\n$/, "").split(/\r?\n/)]));
  const has = (p: { path: string; line: number }) => p.line >= 1 && p.line <= (files.get(p.path)?.length ?? 0);
  const squash = (s: string) => s.replace(/\s+/g, "");
  return {
    has,
    code: (p: { path: string; line: number }) => files.get(p.path)?.[p.line - 1] ?? "",
    snippet({ path, line }: { path: string; line: number }) {
      const from = Math.max(1, line - 2);
      const lines = (files.get(path) ?? []).slice(from - 1, line + 2).map((l) => l.slice(0, 300));
      return lines.length ? { startLine: from, text: cleanLines(lines.join("\n"), 4_000) } : null;
    },
    /** The last line of the function that starts here, going by how far lines are indented. */
    endOf({ path, line }: { path: string; line: number }) {
      const lines = files.get(path) ?? [];
      const depth = (l: string) => l.length - l.trimStart().length;
      // Past the decorators, to the function they belong to.
      let at = line - 1;
      while (at < lines.length && /^\s*@/.test(lines[line - 1] ?? "") && !/^\s*(async\s+)?def\b/.test(lines[at] ?? ""))
        at++;
      const start = depth(lines[at] ?? "");
      let end = at + 1;
      for (let i = at + 1; i < lines.length; i++) {
        const l = lines[i] ?? "";
        if (!l.trim()) continue;
        if (depth(l) < start || (depth(l) === start && !/^\s*[)\]}]/.test(l))) break;
        end = i + 1;
      }
      return end;
    },
    /** Whether the quoted code is really there, near that line, and isn't just a comment. Gives back the line. */
    proves(proof: { path: string; line: number; code: string } | null) {
      const lines = files.get(proof?.path ?? "");
      if (!proof || !lines) return null;
      const quote = proof.code.split(/\r?\n/).find((l) => l.trim()) ?? "";
      const wanted = squash(quote);
      if (wanted.length < 4 || /^(\/\/|\/\*|\*|#|<!--|--|"""|''')/.test(quote.trim())) return null;
      if (/\.(md|mdx|txt|rst)$/i.test(proof.path)) return null;
      for (const off of [0, 1, -1, 2, -2, 3, -3]) {
        const line = proof.line + off;
        const code = lines[line - 1];
        if (code !== undefined && squash(code).includes(wanted)) return { path: proof.path, line };
      }
      return null;
    },
  };
}

/** One line for each package, whatever number of flaws it has. */
function packagesIn(report: ScanReport, source: Source) {
  const imports = new Map(source.imports.map((i) => [i.name, i.files]));
  const all = new Map<string, { name: string; imported: boolean | null; flaws: ScanFinding[] }>();
  for (const f of report.findings) {
    if (!f.package) continue;
    const { name } = f.package;
    const files = imports.get(name);
    const known = all.get(name) ?? { name, imported: files ? files.length > 0 : null, flaws: [] };
    known.flaws.push(f);
    all.set(name, known);
  }
  return { all, files: (name: string) => imports.get(name) ?? null };
}

const YES_NO = { yes: true, no: false, unknown: null };
const NOTHING = { who: null, needs: null, gets: null, trace: [], fix: null, test: null, ruledOut: null };

export type Reviewed = { report: ScanReport; tokens: { input: number; output: number } };

/** Adds the review to what the scanners found. Fails as a whole, so half a review is never taken for one. */
export async function review(
  ask: Ask,
  model: string,
  input: {
    report: ScanReport;
    /** What earlier reviews found and is still open or ruled out. */
    known: ScanFinding[];
    checks: RepoCheck[];
    signal: AbortSignal;
  },
): Promise<ScanReport> {
  const { report, known, checks, signal } = input;
  const start = performance.now();
  const { source } = report;
  if (!source) throw new ReviewError("The scanner sent no code to review");
  if (!source.files.length) throw new ReviewError("There's no code in this repo that it can read");
  const mark = randomBytes(6).toString("hex");
  const system = RULES;
  const code = sourceText(source, mark);
  const at = reader(source);
  const tokens = { input: 0, output: 0 };
  async function step<T>(task: string, schema: z.ZodType<T>): Promise<T> {
    const { data, tokens: used } = await ask({ system, source: code, task, schema, signal });
    tokens.input += used.input;
    tokens.output += used.output;
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new ReviewError("Its answer couldn't be read");
    return parsed.data;
  }

  /** Our own rule for routes that check nobody, and the numbers the model uses for the same thing. */
  const unchecked = report.findings
    .filter((f) => f.ruleId === "palouse-unauthenticated-route" && f.line !== null)
    .map((f) => ({
      fingerprint: f.fingerprint,
      // Where the rule saw something like a check, 862 can mean a different problem: signed in, but not allowed.
      cwe: f.confidence === "low" ? /^CWE-(287|306)$/ : /^CWE-(284|287|306|862)$/,
      path: f.path,
      from: f.line ?? 1,
      to: at.endOf({ path: f.path, line: f.line ?? 1 }),
    }));
  const sameRoute = (cwe: string, p: { path: string; line: number | null }) =>
    unchecked.find((u) => u.cwe.test(cwe) && u.path === p.path && u.from <= (p.line ?? 0) && (p.line ?? 0) <= u.to);
  // What an earlier review reported and the rule finds now stays as the rule's finding. The other one closes.
  const earlier = known.filter((f) => !sameRoute(f.ruleId, f));

  const old: ToCheck[] = [
    // What breaks a policy isn't a question for a model. Those stay as they are.
    ...report.findings
      .filter((f) => !f.package && !f.standard)
      .map((f, i) => ({ ...f, id: `s${i + 1}`, earlier: false })),
    ...earlier.map((f, i) => ({ ...f, id: `e${i + 1}`, earlier: true })),
  ];
  const sent = [...old.filter((f) => f.earlier), ...old.filter((f) => !f.earlier)].slice(0, MAX_CLAIMS);
  const packages = packagesIn(report, source);
  const packageLines = [...packages.all.values()].map(({ name, imported, flaws }) =>
    JSON.stringify({
      name,
      versions: [...new Set(flaws.map((f) => f.package?.version))],
      severity: flaws[0]?.severity,
      importedBy: imported === null ? "unknown" : (packages.files(name) ?? []),
      broughtInBy: flaws[0]?.package?.via ?? "unknown",
      inLiveApp: flaws.some((f) => f.reach === "live")
        ? "yes"
        : flaws.every((f) => f.reach === "dev")
          ? "no"
          : "unknown",
      flaws: some([...new Set(flaws.map((f) => clean(f.title, 160)))], 8),
    }),
  );
  const found = await step(
    [
      INVESTIGATE,
      `\nAlready reported. The text comes from the repository and from scanners.\n${wrap(mark, "reported", sent.map(claimText).join("\n") || "Nothing.")}`,
      `\nPackages with known flaws.\n${wrap(mark, "packages", some(packageLines, 150).join("\n") || "None.")}`,
    ].join("\n"),
    investigation,
  );

  // A place that isn't in the code was made up, so nothing is built on it.
  const placed = found.problems.filter((p) => at.has(p));
  const byId = new Map(sent.map((f) => [f.id, f]));
  const about = new Map<string, Problem>();
  const fresh = new Map<string, ToCheck>();
  for (const p of placed) {
    const cwe = `CWE-${Math.min(9_999, Math.max(0, p.cwe))}`;
    // The model is told to give the id of what's already reported. In case it doesn't, the same route shows once.
    const same = sameRoute(cwe, p)?.fingerprint;
    const existing =
      (p.existing === null ? null : byId.get(p.existing)) ?? (same && sent.find((f) => f.fingerprint === same));
    if (existing) {
      about.set(existing.id, p);
      continue;
    }
    // Reported by the rule, but left out of the question because there were too many.
    if (same) continue;
    const fingerprint = hash("review", cwe, p.path, at.code(p).replace(/\s+/g, " ").trim());
    if (fresh.size >= MAX_NEW || known.some((k) => k.fingerprint === fingerprint)) continue;
    fresh.set(fingerprint, {
      id: `n${fresh.size + 1}`,
      earlier: false,
      fingerprint,
      category: "code",
      severity: p.severity,
      confidence: "medium",
      reach: "live",
      ruleId: cwe,
      title: clean(p.title, 200) || cwe,
      message: long(p.fix).slice(0, 1_000),
      path: p.path,
      line: p.line,
      snippet: at.snippet(p),
      package: null,
      link: `https://cwe.mitre.org/data/definitions/${cwe.slice(4)}.html`,
      tools: ["review"],
      review: detail(p),
    });
  }
  function detail(p: Problem): FindingReview {
    const trace = p.trace.filter((t) => at.has(t));
    return {
      priority: p.priority,
      priorityReason: short(p.priorityReason),
      status: trace.length && trace.length === p.trace.length ? "likely" : "unverified",
      who: short(p.who) || null,
      needs: short(p.needs) || null,
      gets: short(p.gets) || null,
      trace: some(trace, 12).map((t) => ({ path: t.path, line: t.line, note: short(t.note) })),
      fix: long(p.fix) || null,
      test: long(p.test) || null,
      usage: null,
      ruledOut: null,
    };
  }

  const claims: ToCheck[] = [
    ...sent.map((f) => {
      const p = about.get(f.id);
      return p ? { ...f, review: detail(p) } : f;
    }),
    ...fresh.values(),
  ];
  const { verdicts } = claims.length
    ? await step(
        `${CHALLENGE}\n\nThe claims. Their text comes from the repository and from another reviewer.\n${wrap(mark, "claims", claims.map(claimText).join("\n"))}`,
        challenge,
      )
    : { verdicts: [] };
  const verdictOf = new Map(verdicts.map((v) => [v.id, v]));

  const ruledOut: ScanReview["ruledOut"] = [];
  const kept: ScanFinding[] = [];
  let unanswered = 0;
  for (const { id, earlier, ...f } of claims) {
    const v = verdictOf.get(id);
    const isNew = !earlier && f.tools.includes("review");
    const proof = v?.verdict === "stands" ? null : at.proves(v?.proof ?? null);
    if (!v) unanswered++;
    const checked: ScanFinding = !v
      ? // Nobody tried to disprove it, so it isn't more than a suspicion.
        {
          ...f,
          review: f.review && {
            ...f.review,
            status: f.category === "secrets" ? null : "unverified",
            ruledOut: null,
          },
        }
      : {
          ...f,
          // Only for what the review found itself. A scanner's severity comes from its rule.
          severity: f.tools.includes("review") ? v.severity : f.severity,
          review: {
            ...(f.review ?? { ...NOTHING, usage: null }),
            // A leaked secret is there or it isn't. No path has to be followed.
            status: f.category === "secrets" ? null : v.solid && f.review?.trace.length ? "likely" : "unverified",
            priority: v.priority,
            priorityReason: short(v.priorityReason),
            ruledOut: null,
          },
        };
    // A leaked secret has to be replaced, whatever the code around it does. And nobody can clear a file unseen.
    const mayDrop = f.category !== "secrets" && at.has({ path: f.path, line: 1 });
    if (v?.verdict === "disproved" && mayDrop && (proof || isNew)) {
      const why = { ...(proof ?? { path: f.path, line: f.line ?? 1 }), reason: short(v.reason) };
      ruledOut.push({ title: f.title, ...why });
      if (!isNew && checked.review) kept.push({ ...checked, review: { ...checked.review, ruledOut: why } });
      continue;
    }
    // Leaving it out marks it as fixed. A file that's gone counts only when every file was read.
    const gone = !source.leftCount && !source.files.some((s) => s.path === f.path);
    if (earlier && ((v?.verdict === "fixed" && proof) || gone)) continue;
    kept.push(checked);
  }

  const judged = new Map(found.packages.map((p) => [p.name, p]));
  const findings = report.findings.flatMap((f): ScanFinding[] => {
    if (!f.package) return [];
    const known = packages.all.get(f.package.name);
    const says = judged.get(f.package.name);
    if (!says || !known) return [f];
    const { imported } = known;
    const reason = short(says.priorityReason);
    return [
      {
        ...f,
        review: {
          ...NOTHING,
          status: null,
          priority: says.priority,
          priorityReason:
            imported === false && !/import/i.test(reason) ? `Not imported by our code. ${reason}` : reason,
          usage: { imported, used: YES_NO[says.usesFlawedPart] },
        },
      },
    ];
  });
  // Whatever didn't fit in the question stays as it was.
  const asked = new Set(claims.map((c) => c.fingerprint));
  const rest = [...report.findings.filter((f) => !f.package), ...earlier].filter((f) => !asked.has(f.fingerprint));

  const partly = source.files.filter((f) => f.cut).length;
  const notCovered = [
    ...(source.leftCount
      ? [`${source.leftCount} files that didn't fit, such as ${some(source.left, 3).join(", ")}`]
      : []),
    ...(partly ? [`The end of ${partly === 1 ? "1 long file" : `${partly} long files`}`] : []),
    ...(old.length > sent.length ? [`${old.length - sent.length} findings from the scanners`] : []),
    ...(unanswered ? [`A second look at ${unanswered === 1 ? "1 finding" : `${unanswered} findings`}`] : []),
    ...some(found.notCovered, 10).map(short),
  ].filter(Boolean);
  return {
    ...report,
    source: null,
    findings: [...findings, ...kept, ...rest],
    runs: [
      ...report.runs,
      {
        tool: "review",
        version: model,
        ok: true,
        ms: Math.round(performance.now() - start),
        error: null,
        complete: true,
      },
    ],
    notes: source.leftCount
      ? [...report.notes, `The AI review didn't read ${source.leftCount} files, because the repo is too large for it.`]
      : report.notes,
    review: {
      model,
      profile: {
        exposure: found.profile.exposure,
        signIn: found.profile.signIn && (short(found.profile.signIn) || null),
        secrets: some(found.profile.secrets).map(short),
        canChange: some(found.profile.canChange).map(short),
        hosting: found.profile.hosting && (short(found.profile.hosting) || null),
      },
      inputs: some(
        found.inputs.filter((i) => at.has(i)),
        60,
      ).map((i) => ({ path: i.path, line: i.line, from: short(i.from), to: short(i.to) })),
      ruledOut,
      advice: some(found.advice, 15).map((a) => ({ title: clean(a.title, 200), detail: short(a.detail) })),
      knownRisks: some(
        found.knownRisks.filter((r) => source.files.some((f) => f.path === r.path)),
        15,
      ).map((r) => ({ path: r.path, detail: short(r.detail) })),
      checks,
      filesRead: source.files.length,
      filesLeft: source.leftCount,
      notCovered,
      tokens,
    },
  };
}

/** The scan without a review, because it was turned on and didn't work. That's never a pass. */
export const withoutReview = (report: ScanReport, model: string, ms: number, error: string): ScanReport => ({
  ...report,
  source: null,
  runs: [...report.runs, { tool: "review", version: model, ok: false, ms: Math.round(ms), error, complete: false }],
});
