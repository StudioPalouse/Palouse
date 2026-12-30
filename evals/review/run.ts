import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { type Ask, claude, DEFAULT_MODEL, jsonSchema, review } from "../../packages/review/src/index.ts";
import { readScan, type ScanFinding, type ScanReport } from "../../packages/sarif/src/index.ts";

/** Compares scans with and without the AI review on small apps whose problems are known. See README.md. */
type Spot = { what: string; path: string; at: string; also?: string[] };
type Expected = {
  problems: (Spot & { cwe: number[]; priority: string[]; fixMentions?: string })[];
  safe: Spot[];
  /** Fair to report and fair to leave out. */
  maybe?: Spot[];
  packages?: { name: string; imported: boolean; priority: string[] }[];
};
const { values: args } = parseArgs({
  options: {
    runs: { type: "string", default: "3" },
    case: { type: "string", multiple: true },
    via: { type: "string", default: "api" },
    model: { type: "string", default: DEFAULT_MODEL },
    "at-once": { type: "string", default: "4" },
    /** Any folder, once and without a score. Shows how long a real repo takes and what it costs. */
    folder: { type: "string" },
  },
});
const here = import.meta.dirname;
const RUNS = Number(args.runs);
/** Dollars for a million tokens, for the default model. */
const PRICE = { input: 4, output: 20 };
let spent = 0;

/** The same questions through Claude Code, without tools, settings or anything from this folder. */
const claudeCode: Ask = async ({ system, source, task, schema, signal }) => {
  const box = await mkdtemp(join(tmpdir(), "palouse-ask-"));
  try {
    const flags = ["-p", "--model", args.model, "--effort", "high", "--tools", "", "--output-format", "json"];
    flags.push("--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--system-prompt", system);
    flags.push("--json-schema", JSON.stringify(jsonSchema(schema)));
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn("claude", flags, { cwd: box, signal, stdio: ["pipe", "pipe", "pipe"] });
      let text = "";
      let problem = "";
      child.stdout.on("data", (d) => (text += d));
      child.stderr.on("data", (d) => (problem += d));
      child.on("error", reject);
      child.on("close", (code) =>
        code ? reject(new Error(`claude stopped (${code}): ${(problem || text).slice(0, 500)}`)) : resolve(text),
      );
      child.stdin.end(`${source}\n\n${task}`);
    });
    const { structured_output: data, usage, total_cost_usd: cost, result } = JSON.parse(out);
    if (!data) throw new Error(`No answer: ${String(result).slice(0, 300)}`);
    spent += cost ?? 0;
    const input = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
    return { data, tokens: { input, output: usage.output_tokens } };
  } finally {
    await rm(box, { recursive: true, force: true });
  }
};
function pickAsk(): Ask {
  if (args.via === "claude-code") return claudeCode;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("Set ANTHROPIC_API_KEY, or use --via claude-code");
  const ask = claude({ apiKey, model: args.model });
  return async (question) => {
    const answer = await ask(question);
    spent += (answer.tokens.input * PRICE.input + answer.tokens.output * PRICE.output) / 1_000_000;
    return answer;
  };
}

async function scan(name: string, app = join(here, "cases", name, "app")): Promise<{ report: ScanReport; ms: number }> {
  const box = await mkdtemp(join(tmpdir(), "palouse-eval-"));
  await cp(app, join(box, "app"), { recursive: true });
  for (const f of await readdir(join(box, "app"), { recursive: true })) {
    if (f.endsWith(".fixture")) await rename(join(box, "app", f), join(box, "app", f.slice(0, -".fixture".length)));
  }
  const start = Date.now();
  await promisify(execFile)(join(here, "../../scripts/scan-fixture.sh"), [
    join(box, "app"),
    join(box, "result.json"),
    JSON.stringify({ review: true }),
  ]);
  const report = readScan(JSON.parse(await readFile(join(box, "result.json"), "utf8")));
  await rm(box, { recursive: true, force: true });
  if (report.error || report.runs.some((r) => !r.ok) || !report.source) throw new Error(`${name} didn't scan`);
  return { report, ms: Date.now() - start };
}

function score(expected: Expected, lines: Map<string, string[]>, report: ScanReport) {
  const lineOf = (path: string, text: string) => {
    const at = (lines.get(path) ?? []).findIndex((l) => l.includes(text));
    if (at < 0) throw new Error(`${path} doesn't have: ${text}`);
    return at + 1;
  };
  const open = report.findings.filter((f) => !f.package && !f.review?.ruledOut);
  /** On the line itself or right beside it. Handlers here are short, so further away is another one. */
  const hits = (f: ScanFinding, s: Spot) =>
    f.path === s.path && [s.at, ...(s.also ?? [])].some((t) => Math.abs((f.line ?? -99) - lineOf(s.path, t)) <= 2);
  const problems = expected.problems.map((p) => {
    const f = open.find((f) => hits(f, p));
    return {
      what: p.what,
      found: !!f,
      rightKind: !!f && p.cwe.some((n) => f.ruleId === `CWE-${n}`),
      rightPriority: !!f?.review && p.priority.includes(f.review.priority),
      fixKeepsPurpose: p.fixMentions ? !!f?.review?.fix && new RegExp(p.fixMentions, "i").test(f.review.fix) : null,
      status: f?.review?.status ?? null,
    };
  });
  const isReal = (f: ScanFinding) => expected.problems.some((p) => hits(f, p));
  const alarms = expected.safe.filter((s) => open.some((f) => hits(f, s) && !isReal(f)));
  const other = open.filter(
    (f) => !isReal(f) && ![...expected.safe, ...(expected.maybe ?? [])].some((s) => hits(f, s)),
  );
  return {
    problems,
    falseAlarms: alarms.map((s) => s.what),
    /** Neither planted nor known to be safe. Somebody has to read these. */
    other: other.map((f) => `${f.title} (${f.path}:${f.line}, ${f.severity}, ${f.review?.priority ?? "no priority"})`),
    packages: (expected.packages ?? []).map((p) => {
      const f = report.findings.find((f) => f.package?.name === p.name);
      return {
        name: p.name,
        rightPriority: !!f?.review && p.priority.includes(f.review.priority),
        rightImport: f?.review?.usage?.imported === p.imported,
        priority: f?.review?.priority ?? null,
      };
    }),
  };
}

const ask = pickAsk();
if (args.folder) {
  const { report } = await scan(args.folder, args.folder);
  const start = Date.now();
  const signal = AbortSignal.timeout(900_000);
  const done = await review(ask, args.model, { report, known: [], checks: [], signal });
  console.log(JSON.stringify({ ms: Date.now() - start, spent, review: done.review, findings: done.findings }, null, 2));
  process.exit(0);
}
const all = (await readdir(join(here, "cases"))).sort();
const names = args.case ?? all;
const jobs: (() => Promise<void>)[] = [];
const results: Record<string, { before: object; scanMs: number; after: object[] }> = {};
for (const name of names) {
  const expected = JSON.parse(await readFile(join(here, "cases", name, "expected.json"), "utf8")) as Expected;
  // One after another, because the scanner is heavy.
  const { report, ms } = await scan(name);
  const lines = new Map(report.source?.files.map((f) => [f.path, f.text.split("\n")]));
  const entry = { before: score(expected, lines, report), scanMs: ms, after: [] as object[] };
  results[name] = entry;
  for (let run = 1; run <= RUNS; run++) {
    jobs.push(async () => {
      const start = Date.now();
      try {
        const signal = AbortSignal.timeout(600_000);
        const done = await review(ask, args.model, { report, known: [], checks: [], signal });
        entry.after.push({
          run,
          ms: Date.now() - start,
          tokens: done.review?.tokens,
          ...score(expected, lines, done),
          ruledOut: done.review?.ruledOut,
          review: done.review,
          findings: done.findings,
        });
        console.log(`${name} ${run}: ${Math.round((Date.now() - start) / 1000)}s`);
      } catch (error) {
        entry.after.push({ run, ms: Date.now() - start, failed: String(error).slice(0, 500) });
        console.log(`${name} ${run}: failed, ${String(error).slice(0, 200)}`);
      }
    });
  }
}
await Promise.all(
  Array.from({ length: Number(args["at-once"]) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }),
);

type Scored = ReturnType<typeof score> & { ms: number; failed?: string };
const seconds = (ms: number[]) => Math.round(ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length) / 1000);
console.log("\nCase | Found before | Found after | False alarms before | after | Priority right | Review time");
for (const [name, r] of Object.entries(results)) {
  const before = r.before as ReturnType<typeof score>;
  const after = (r.after as Scored[]).filter((a) => !a.failed);
  const sum = (count: (a: Scored) => number) => after.reduce((n, a) => n + count(a), 0);
  const wanted = before.problems.length;
  const rated = wanted + before.packages.length;
  console.log(
    [
      name,
      `${before.problems.filter((p) => p.found).length}/${wanted}`,
      `${sum((a) => a.problems.filter((p) => p.found).length)}/${wanted * after.length}`,
      before.falseAlarms.length,
      `${sum((a) => a.falseAlarms.length)} in ${after.length} runs`,
      `${sum((a) => [...a.problems, ...a.packages].filter((p) => p.rightPriority).length)}/${rated * after.length}`,
      `${seconds(after.map((a) => a.ms))}s`,
    ].join(" | "),
  );
  for (const o of new Set(after.flatMap((a) => a.other))) console.log(`   also reported: ${o}`);
  for (const f of (r.after as Scored[]).filter((a) => a.failed)) console.log(`   failed: ${f.failed}`);
}
console.log(`\nCost: about $${spent.toFixed(2)}`);
await mkdir(join(here, "results"), { recursive: true });
const file = join(here, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(file, JSON.stringify({ model: args.model, via: args.via, spent, results }, null, 2));
console.log(file);
