import { CST, LineCounter, Parser, parseDocument } from "yaml";
import { type Policy, policySchema } from "./schema.ts";

/** Real rules are about 1 KB. */
const MAX_CHARS = 20_000;
const MAX_DEPTH = 8;
const MAX_PROBLEMS = 20;

export type PolicyProblem = { line: number | null; message: string };
export class PolicyError extends Error {
  readonly problems: PolicyProblem[];
  constructor(problems: PolicyProblem[]) {
    super(problems.map((p) => (p.line ? `Line ${p.line}: ${p.message}` : p.message)).join("\n"));
    this.problems = problems.slice(0, MAX_PROBLEMS);
  }
}
const refuse = (message: string, line: number | null = null): never => {
  throw new PolicyError([{ line, message }]);
};

/**
 * Refuses what could take a lot of time or memory, before anything is built from the text. The parser that reads it
 * here only makes a flat list of tokens and doesn't follow aliases. This walks them without calling itself, so
 * deep nesting can't run out of stack.
 */
function checkShape(text: string, lines: LineCounter) {
  const waiting: { token: CST.Token; depth: number }[] = [];
  const add = (token: CST.Token | null | undefined, depth: number) => {
    if (token) waiting.push({ token, depth });
  };
  const line = (token: CST.Token | CST.SourceToken) => ("offset" in token ? lines.linePos(token.offset).line : null);
  const plain = (tokens: CST.SourceToken[] | undefined) => {
    for (const t of tokens ?? []) {
      if (t.type === "anchor") refuse("Anchors (&) aren't allowed here. Write the value out.", line(t));
      if (t.type === "tag") refuse("Tags (!) aren't allowed here", line(t));
    }
  };
  for (const token of new Parser(lines.addNewLine).parse(text)) add(token, 0);
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { token, depth } = next;
    if (token.type === "alias") refuse("Aliases (*) aren't allowed here. Write the value out.", line(token));
    if (token.type === "document") {
      plain(token.start);
      add(token.value, depth);
    } else if (CST.isCollection(token)) {
      if (depth >= MAX_DEPTH) refuse("This is nested too deeply", line(token));
      for (const item of token.items) {
        plain(item.start);
        plain(item.sep);
        add(item.key, depth + 1);
        add(item.value, depth + 1);
      }
    }
  }
}

/** Reads release rules. Throws a `PolicyError` that says what to change, and on which line where that's known. */
export function parsePolicy(text: string): Policy {
  if (text.length > MAX_CHARS) refuse(`Use ${MAX_CHARS.toLocaleString("en-US")} characters or fewer`);
  const lines = new LineCounter();
  checkShape(text, lines);
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false, stringKeys: true, logLevel: "silent" });
  const broken = [...doc.errors, ...doc.warnings];
  if (broken.length) {
    throw new PolicyError(broken.map((e) => ({ line: counter.linePos(e.pos[0]).line || null, message: e.message })));
  }
  const read = policySchema.safeParse(doc.toJS({ maxAliasCount: 0 }));
  if (read.success) return read.data;
  throw new PolicyError(
    read.error.issues.map((issue) => {
      const path = issue.path.map((p) => (typeof p === "symbol" ? String(p) : p));
      // The value itself, or the closest thing around it when it's missing.
      let line: number | null = null;
      for (let at = path; line === null; at = at.slice(0, -1)) {
        const node = at.length ? doc.getIn(at, true) : doc.contents;
        const range = node && typeof node === "object" && "range" in node ? (node.range as number[] | null) : null;
        if (range?.[0] !== undefined) line = counter.linePos(range[0]).line;
        if (!at.length) break;
      }
      const where = path.join(".");
      return { line, message: where ? `${where}: ${issue.message}` : issue.message };
    }),
  );
}

/** What counts until an admin publishes something else. */
export const DEFAULT_POLICY_YAML = `version: 1
name: Company baseline
tiers:
  personal:
    block: []
    warn: [secrets, "severity>=high", sensitive-systems, standards]
  team:
    block: [secrets, "severity>=critical", sensitive-systems]
    warn: ["severity>=high", standards, missing-owner, late-review]
  business-critical:
    block: [secrets, "severity>=high", stale-scan, sensitive-systems, standards]
    warn: ["severity>=medium", missing-owner, late-review]
    approval:
      required: true
      count: 1
      expires_after: 90d
settings:
  stale_scan_after: 30d
  waiver_max_age: 90d
`;
export const DEFAULT_POLICY: Policy = parsePolicy(DEFAULT_POLICY_YAML);
