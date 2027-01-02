import { POLICY_CHECKS } from "@palouse/schemas";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY,
  DEFAULT_POLICY_YAML,
  evaluate,
  inWords,
  PolicyError,
  type PolicyFacts,
  type PolicyFinding,
  parsePolicy,
  policyJsonSchema,
  snapshotOf,
} from "../src/index.ts";

const AT = "2026-12-31T12:00:00.000Z";
const daysAgo = (n: number) => new Date(Date.parse(AT) - n * 86_400_000).toISOString();
const facts = (...findings: Partial<PolicyFinding>[]): PolicyFacts => ({
  at: AT,
  scan: { result: "done", finishedAt: daysAgo(1) },
  findings: findings.map((f) => ({
    category: "code",
    severity: "critical",
    confidence: "high",
    state: "open",
    count: 1,
    ...f,
  })),
});
const rules = (tier: Parameters<typeof snapshotOf>[1] = "team") => snapshotOf(DEFAULT_POLICY, tier);
const outcome = (f: PolicyFacts, tier?: Parameters<typeof snapshotOf>[1]) => evaluate(rules(tier), f).outcome;

describe("evaluating", () => {
  it("passes a clean app, unless its tier needs a person to approve", () => {
    expect(outcome(facts(), "personal")).toBe("passed");
    expect(outcome(facts(), "team")).toBe("passed");
    expect(evaluate(rules("business-critical"), facts())).toMatchObject({ outcome: "needs_approval", approvals: 1 });
  });

  it("lets only a person say yes to an app without source, and never because a scan failed", () => {
    const none: PolicyFacts = { ...facts(), scan: null, noSource: true };
    expect(outcome(none, "business-critical")).toBe("needs_approval");
    expect(outcome({ ...none, approvals: 1 }, "business-critical")).toBe("approved");
    // Nobody has to approve these, and nothing looked at them either.
    expect(outcome(none, "team")).toBe("unknown");
    expect(outcome({ ...none, approvals: 1 }, "personal")).toBe("unknown");
    expect(outcome({ ...none, findings: facts({}).findings, approvals: 1 }, "business-critical")).toBe("blocked");
    const failed: PolicyFacts = { ...none, scan: { result: "failed", finishedAt: none.at }, approvals: 1 };
    expect(outcome(failed, "business-critical")).toBe("unknown");
  });

  it("follows the default rules for each tier", () => {
    const secret = facts({ category: "secrets", severity: "medium" });
    expect(outcome(secret, "personal")).toBe("passed");
    expect(outcome(secret, "team")).toBe("blocked");
    const high = facts({ severity: "high" });
    expect(outcome(high, "team")).toBe("passed");
    expect(evaluate(rules("team"), high).checks).toContainEqual({
      check: "severity>=high",
      level: "warn",
      result: "warn",
      findings: 1,
      waiting: 0,
    });
    expect(outcome(high, "business-critical")).toBe("blocked");
    expect(outcome(facts({ severity: "low" }), "business-critical")).toBe("needs_approval");
  });

  it("only warns about low confidence", () => {
    const unsure = facts({ confidence: "low", count: 3 });
    const { outcome: out, checks } = evaluate(rules(), unsure);
    expect(out).toBe("passed");
    expect(checks.find((c) => c.check === "severity>=critical")).toMatchObject({ result: "warn", findings: 3 });
    // One sure finding is enough, and only that one is counted.
    const both = evaluate(rules(), facts({ confidence: "low", count: 3 }, { confidence: "medium" }));
    expect(both.outcome).toBe("blocked");
    expect(both.checks.find((c) => c.check === "severity>=critical")).toMatchObject({ result: "block", findings: 1 });
  });

  it("still blocks what the AI review ruled out, until a reviewer agrees", () => {
    const ruledOut = evaluate(rules(), facts({ state: "ruled_out", count: 2 }));
    expect(ruledOut.outcome).toBe("blocked");
    expect(ruledOut.checks.find((c) => c.result === "block")).toMatchObject({ findings: 2, waiting: 2 });
    expect(outcome(facts({ state: "agreed" }))).toBe("passed");
    // These would never have blocked.
    const minor = evaluate(rules(), facts({ state: "ruled_out", severity: "high" }));
    expect(minor.checks.every((c) => c.result === "pass")).toBe(true);
    expect(outcome(facts({ state: "ruled_out", confidence: "low" }))).toBe("passed");
  });

  it("leaves out a problem that was accepted for now", () => {
    expect(outcome(facts({ state: "waived" }))).toBe("passed");
    expect(outcome(facts({ state: "waived" }, {}))).toBe("blocked");
  });

  it("warns or blocks while a system still needs approval", () => {
    const waiting = { ...facts(), sensitiveSystems: 2 };
    expect(outcome(waiting)).toBe("blocked");
    expect(outcome(waiting, "personal")).toBe("passed");
    const find = (f: PolicyFacts, tier: "personal" | "team") =>
      evaluate(rules(tier), f).checks.find((c) => c.check === "sensitive-systems");
    expect(find(waiting, "team")).toMatchObject({ result: "block", findings: 2 });
    expect(find(waiting, "personal")).toMatchObject({ result: "warn", findings: 2 });
    expect(outcome({ ...facts(), sensitiveSystems: 0 })).toBe("passed");
    // Where nobody looked, the result doesn't say that it's fine.
    expect(find(facts(), "team")).toBeUndefined();
  });

  it("warns about a missing owner and a late answer, and leaves both out where nobody looked", () => {
    const find = (f: PolicyFacts, check: string, tier: "personal" | "team" | "business-critical" = "team") =>
      evaluate(rules(tier), f).checks.find((c) => c.check === check)?.result;
    for (const [check, fact] of [
      ["missing-owner", "missingOwner"],
      ["late-review", "lateReview"],
    ] as const) {
      expect(find({ ...facts(), [fact]: true }, check)).toBe("warn");
      expect(find({ ...facts(), [fact]: true }, check, "business-critical")).toBe("warn");
      expect(find({ ...facts(), [fact]: false }, check)).toBe("pass");
      expect(find({ ...facts(), [fact]: true }, check, "personal")).toBeUndefined();
      expect(find(facts(), check)).toBeUndefined();
    }
    expect(outcome({ ...facts(), missingOwner: true, lateReview: true })).toBe("passed");
  });

  it("asks for a complete and recent result from a scanner of your own", () => {
    const own = snapshotOf(
      parsePolicy(DEFAULT_POLICY_YAML.replaceAll("stale-scan,", 'stale-scan, "scanner:codeql",')),
      "business-critical",
    );
    const said = (scanners?: PolicyFacts["scanners"]) =>
      evaluate(own, { ...facts(), ...(scanners ? { scanners } : {}) }).checks.find((c) => c.check === "scanner:codeql")
        ?.result;
    const at = (result: "done" | "failed", n: number) => ({ codeql: { result, finishedAt: daysAgo(n) } });
    expect(said(at("done", 1))).toBe("pass");
    expect(said({})).toBe("block");
    expect(said(at("failed", 1))).toBe("block");
    expect(said(at("done", 31))).toBe("block");
    expect(said({ semgrep: { result: "done", finishedAt: daysAgo(1) } })).toBe("block");
    // For a pull request, nobody looked.
    expect(said()).toBeUndefined();
    for (const bad of ["scanner:", "scanner:Code QL", "scanner:-x", "Scanner:codeql"]) {
      expect(() => parsePolicy(DEFAULT_POLICY_YAML.replaceAll("stale-scan,", `stale-scan, "${bad}",`))).toThrow(
        PolicyError,
      );
    }
  });

  it("counts what breaks a policy, and never passes one that nobody could check", () => {
    const find = (f: PolicyFacts, tier: "team" | "business-critical" = "business-critical") =>
      evaluate(rules(tier), f).checks.find((c) => c.check === "standards");
    const broken = facts({ category: "standards", severity: "medium", count: 2 });
    expect(find({ ...broken, standards: { unchecked: 0 } })).toMatchObject({ result: "block", findings: 2 });
    expect(find(broken, "team")).toMatchObject({ result: "warn", findings: 2 });
    expect(find({ ...facts(), standards: { unchecked: 0 } })).toMatchObject({ result: "pass" });
    expect(find({ ...facts(), standards: { unchecked: 1 } })).toMatchObject({ result: "block", unchecked: 1 });
    const unsure = facts({ category: "standards", severity: "medium", confidence: "low" });
    expect(find({ ...unsure, standards: { unchecked: 0 } })).toMatchObject({ result: "warn" });
    // Nobody asked about a policy, so the result says nothing about them.
    expect(find(facts())).toBeUndefined();
  });

  it("never passes without a finished scan, whatever was found", () => {
    for (const tier of ["personal", "team", "business-critical"] as const) {
      expect(outcome({ ...facts(), scan: null }, tier)).toBe("unknown");
      expect(outcome({ ...facts(), scan: { result: "failed", finishedAt: AT } }, tier)).toBe("unknown");
      expect(outcome({ ...facts({}), scan: { result: "failed", finishedAt: AT } }, tier)).toBe("unknown");
    }
  });

  it("notices when a scan gets old", () => {
    const aged = (n: number): PolicyFacts => ({ ...facts(), scan: { result: "done", finishedAt: daysAgo(n) } });
    expect(outcome(aged(30), "business-critical")).toBe("needs_approval");
    expect(outcome(aged(30.01), "business-critical")).toBe("blocked");
    expect(outcome(aged(400), "team")).toBe("passed");
  });

  it("gives the same answer again from what was stored, even after the rules change", () => {
    const given = { rules: rules(), facts: facts({ severity: "high" }, { category: "secrets", state: "ruled_out" }) };
    const first = evaluate(given.rules, given.facts);
    const stored = JSON.parse(JSON.stringify(given)) as typeof given;
    parsePolicy(DEFAULT_POLICY_YAML.replace('[secrets, "severity>=critical"]', "[]"));
    expect(evaluate(stored.rules, stored.facts)).toEqual(first);
  });
});

const problems = (text: string) => {
  try {
    parsePolicy(text);
  } catch (error) {
    if (error instanceof PolicyError) return error.problems;
    throw error;
  }
  throw new Error("It was accepted");
};
const changed = (from: string, to: string) => {
  expect(DEFAULT_POLICY_YAML).toContain(from);
  return problems(DEFAULT_POLICY_YAML.replace(from, to));
};

describe("reading rules", () => {
  it("refuses anything it doesn't know, and says where", () => {
    expect(changed("stale-scan,", "stale-scam,")).toEqual([
      { line: 11, message: expect.stringContaining("Not a check that Palouse knows") },
    ]);
    expect(changed("personal:", "personnel:").length).toBeGreaterThan(0);
    expect(changed("    warn: [secrets,", "    wran: [secrets,").length).toBeGreaterThan(0);
    expect(changed("count: 1", "count: 1\n      reviewers: [security]")[0]?.message).toContain("reviewers");
    expect(changed("version: 1", "version: 2")[0]?.line).toBe(1);
    expect(changed("name: Company", "name: x\nname: Company")[0]?.message).toMatch(/unique/i);
  });
  it("refuses rules that don't make sense", () => {
    expect(changed('["severity>=high", standards, missing-owner, late-review]', "[secrets]")[0]?.message).toContain(
      "not both",
    );
    expect(changed("[secrets, ", "[secrets, secrets, ")[0]?.message).toContain("twice");
    for (const age of ["0d", "30", "30h", "-1d", "9999d", "1e3d"]) {
      expect(changed("stale_scan_after: 30d", `stale_scan_after: ${age}`)[0]?.line).toBe(18);
    }
    for (const text of ["", "[]", "hello", "---\nversion: 1\n---\nversion: 1\n"]) {
      expect(problems(text).length).toBeGreaterThan(0);
    }
  });
  it("can't be made to hang or crash", () => {
    const bomb = ["a: &a [x, x]", ..."bcdefgh".split("").map((k, i) => `${k}: &${k} [*${"abcdefg"[i]}, *a]`)].join(
      "\n",
    );
    const hostile = [
      bomb,
      "a: *b",
      "a: !!js/function x",
      "[".repeat(19_000),
      "{a: ".repeat(4_000),
      "- ".repeat(9_000),
      "? ".repeat(9_000),
      Array.from({ length: 150 }, (_, i) => `${" ".repeat(i)}a:`).join("\n"),
      "x".repeat(20_001),
      `${DEFAULT_POLICY_YAML}__proto__: { a: 1 }\n`,
    ];
    for (const text of hostile) {
      const start = performance.now();
      expect(problems(text).length).toBeGreaterThan(0);
      expect(performance.now() - start).toBeLessThan(2_000);
    }
  });
  it("describes itself to editors", () => {
    const schema = policyJsonSchema();
    expect(schema).toMatchObject({ type: "object", additionalProperties: false });
    for (const check of POLICY_CHECKS) expect(JSON.stringify(schema)).toContain(JSON.stringify(check));
  });
});

describe("the rules in words", () => {
  const said = (text = DEFAULT_POLICY_YAML) => inWords(parsePolicy(text));
  it("has words for every check", () => {
    for (const check of POLICY_CHECKS) {
      const rules = parsePolicy(DEFAULT_POLICY_YAML);
      rules.tiers.personal.warn = [check];
      const [line] = inWords(rules).tiers.find((t) => t.tier === "personal")?.warns ?? [];
      expect(line, check).toMatch(/^[A-Z].{5,}/);
      expect(line, check).not.toContain(check);
    }
  });
  it("says each tier, the strictest first", () => {
    const { tiers, always } = said();
    expect(tiers.map((t) => t.tier)).toEqual(["business-critical", "team", "personal"]);
    expect(tiers[0]).toMatchObject({
      blocks: [
        "A leaked secret",
        "A high or critical finding",
        "A last scan that's more than 30 days old",
        "A system that still needs approval for this app",
        "A policy that the app breaks, or that the last scan couldn't check",
      ],
      warns: [
        "A medium, high or critical finding",
        "An app with no owner, or one whose owner has left",
        "An app that nobody has confirmed is still needed, past its date",
      ],
      approval: "One reviewer or admin has to approve each version. That lasts 90 days.",
    });
    expect(tiers[2]).toMatchObject({ blocks: [], approval: "Nobody has to approve it." });
    expect(always.join(" ")).toContain("90 days");
  });
  it("names a scanner of your own", () => {
    const text = DEFAULT_POLICY_YAML.replace("[secrets,", '["scanner:codeql", secrets,')
      .replace("block: []", 'block: ["scanner:codeql"]')
      .replace('warn: ["scanner:codeql", ', "warn: [");
    expect(said(text).tiers[2]?.blocks).toEqual(["No complete result from CodeQL in the last 30 days"]);
  });
});
