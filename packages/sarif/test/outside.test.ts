import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESULTS_KEPT, RESULTS_READ, ResultsError, readResults } from "../src/index.ts";

const COMMIT = "50816024fc5952b01fffeb32ae2c9605b17d055f";
const redact = (text: string) => text.replace(/ghp_\w+/g, "[removed]");
const read = (raw: unknown, about: { folder?: string; commit?: string } = {}) =>
  readResults(raw, { tool: "outside:codeql", commit: COMMIT, folder: "", redact, ...about });
const real = (name: string) => JSON.parse(readFileSync(new URL(`files/${name}.sarif`, import.meta.url), "utf8"));
const one = (result: object = {}, rule: object = {}, run: object = {}) => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { name: "Tool", version: "1.2", rules: [{ id: "r1", ...rule }] } },
      results: [
        {
          ruleId: "r1",
          message: { text: "Something is wrong" },
          locations: [{ physicalLocation: { artifactLocation: { uri: "src/a.ts" }, region: { startLine: 3 } } }],
          ...result,
        },
      ],
      ...run,
    },
  ],
});
const first = (raw: unknown, about = {}) => read(raw, about).findings[0];

describe("real files", () => {
  it("reads CodeQL, whose rules are in an extension", () => {
    const { findings, problem, version } = read(real("codeql"));
    expect(problem).toBeNull();
    expect(version).toBe("2.27.7");
    expect(findings).toHaveLength(5);
    for (const f of findings) {
      expect(f.title).not.toBe(f.ruleId);
      expect(f.message).not.toMatch(/\]\(\d+\)/);
      expect(f).toMatchObject({ snippet: null, tools: ["outside:codeql"], line: expect.any(Number) });
    }
    expect(new Set(findings.map((f) => f.fingerprint)).size).toBe(5);
  });
  it("refuses it for another commit", () => {
    expect(() => read(real("codeql"), { commit: "a".repeat(40) })).toThrow("another commit");
  });
  it("reads Snyk Open Source", () => {
    expect(first(real("snyk-open-source"))).toMatchObject({
      category: "dependencies",
      severity: "critical",
      ruleId: "SNYK-HEX-PAGINATOR-1086684",
      path: "mix.exs",
    });
  });
});

describe("following a finding", () => {
  it("uses the tool's own fingerprint, so a line that moves is the same problem", () => {
    const at = (line: number, prints: object) =>
      first(
        one({
          ...prints,
          locations: [{ physicalLocation: { artifactLocation: { uri: "a.ts" }, region: { startLine: line } } }],
        }),
      )?.fingerprint;
    const mark = (h: string) => ({ partialFingerprints: { primaryLocationLineHash: h, other: "x" } });
    expect(at(1, mark("a:1"))).toBe(at(9, mark("a:1")));
    expect(at(1, mark("a:1"))).not.toBe(at(1, mark("b:1")));
    expect(at(1, { fingerprints: { "0": "a" } })).not.toBe(at(1, { fingerprints: { "0": "b" } }));
    // Without one, by what it says and where. The line isn't part of it.
    expect(at(1, {})).toBe(at(9, {}));
  });
  it("keeps two that look the same, and never mixes two tools", () => {
    const raw = one();
    raw.runs[0]?.results.push(...one().runs.flatMap((r) => r.results));
    expect(new Set(read(raw).findings.map((f) => f.fingerprint)).size).toBe(2);
    const other = readResults(one(), { tool: "outside:snyk", commit: COMMIT, folder: "", redact });
    expect(other.findings[0]?.fingerprint).not.toBe(first(one())?.fingerprint);
  });
});

describe("how serious it is", () => {
  it.each([
    [{}, { properties: { "security-severity": "9.8" } }, "critical"],
    [{ level: "error" }, { properties: { "security-severity": "4.0" } }, "medium"],
    [{ level: "error" }, {}, "high"],
    [{}, { defaultConfiguration: { level: "note" } }, "low"],
    // The standard says that a missing level is a warning.
    [{}, {}, "medium"],
    [{}, { properties: { "security-severity": "nonsense" } }, "medium"],
  ])("%j and %j is %s", (result, rule, severity) => {
    expect(first(one(result, rule))?.severity).toBe(severity);
  });
});

describe("what doesn't count as a pass", () => {
  it.each([
    ["no results", { results: null }],
    ["results left out", { results: undefined }],
    ["a tool that failed", { results: [], invocations: [{ executionSuccessful: false }] }],
    [
      "a tool that reported an error",
      { results: [], invocations: [{ executionSuccessful: true, toolExecutionNotifications: [{ level: "error" }] }] },
    ],
    ["a result that can't be read", { results: [7] }],
  ])("%s", (_, run) => {
    expect(read(one({}, {}, run)).problem).toBeTruthy();
  });
  it("a clean result does, and small notices don't matter", () => {
    const run = {
      results: [],
      invocations: [{ executionSuccessful: true, toolExecutionNotifications: [{ level: "none" }] }],
    };
    expect(read(one({}, {}, run))).toMatchObject({ problem: null, findings: [] });
  });
  it("says when it keeps only some, starting with the most serious", () => {
    const raw = one();
    const run = raw.runs[0];
    if (run) {
      run.results = Array.from({ length: RESULTS_KEPT + 1 }, (_, i) => ({
        ruleId: "r1",
        message: { text: `n ${i}` },
        locations: [],
        level: i === RESULTS_KEPT ? "error" : "note",
      }));
    }
    const { findings, problem } = read(raw);
    expect(findings).toHaveLength(RESULTS_KEPT);
    expect(findings[0]?.severity).toBe("high");
    expect(problem).toContain("5001");
  });
});

describe("broken and hostile files", () => {
  it.each([
    ["nothing", null],
    ["an older version", { version: "2.0.0", runs: [] }],
    ["no runs", { version: "2.1.0", runs: [] }],
    ["runs that aren't", { version: "2.1.0", runs: [{}] }],
    ["too many runs", { version: "2.1.0", runs: Array(21).fill(one().runs[0]) }],
    ["too many results", one({}, {}, { results: Array(RESULTS_READ + 1).fill(0) })],
  ])("refuses %s", (_, raw) => {
    expect(() => read(raw)).toThrow(ResultsError);
  });
  it("never keeps code, and takes keys out of everything", () => {
    const key = `ghp_${"a".repeat(36)}`;
    const raw = one(
      {
        message: { text: `Found ${key.slice(0, 10)}\u200b${key.slice(10)} here` },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: `src/${key}.ts` },
              region: { startLine: 1, snippet: { text: "const password = 'hunter2'" } },
            },
          },
        ],
      },
      { shortDescription: { text: `Key ${key}` } },
    );
    const text = JSON.stringify(read(raw));
    expect(text).not.toContain("ghp_");
    expect(text).not.toContain("hunter2");
  });
  it("doesn't repeat what a tool says about a secret", () => {
    const f = first(
      one({ message: { text: "The password is hunter2" } }, { properties: { tags: ["external/cwe/cwe-798"] } }),
    );
    expect(f).toMatchObject({ category: "secrets", reach: "live" });
    expect(JSON.stringify(f)).not.toContain("hunter2");
  });
  it.each([
    ["../../../etc/passwd", "etc/passwd"],
    ["file:///home/runner/work/a.ts", "home/runner/work/a.ts"],
    ["src/%2e%2e/%2E%2E/a%20b.ts", "src/a b.ts"],
    ["100%.ts", "100%.ts"],
    ["..\\..\\a.ts", "a.ts"],
  ])("keeps the path %s inside the repo", (uri, path) => {
    expect(first(one({ locations: [{ physicalLocation: { artifactLocation: { uri } } }] }))?.path).toBe(path);
  });
  it("only links to websites over https", () => {
    expect(first(one({}, { helpUri: "javascript:alert(1)" }))?.link).toBeNull();
    expect(first(one({}, { helpUri: "https://example.com/r1" }))?.link).toBe("https://example.com/r1");
  });
  it("isn't fooled by names that every object has", () => {
    const raw = one(
      { ruleId: "__proto__", message: { id: "constructor" }, rule: { index: -1 } },
      { messageStrings: {} },
    );
    expect(first(raw)).toMatchObject({ ruleId: "__proto__", message: "" });
  });
  it("skips what isn't a problem", () => {
    for (const r of [{ kind: "pass" }, { kind: "notApplicable" }, { baselineState: "absent" }]) {
      expect(read(one(r))).toMatchObject({ findings: [], problem: null });
    }
    // Someone turned this off in the code. Here a reviewer decides that.
    expect(read(one({ suppressions: [{ kind: "inSource" }] })).findings).toHaveLength(1);
  });
  it("leaves out other folders of the repo, and says so", () => {
    expect(read(one(), { folder: "apps/web" })).toMatchObject({
      findings: [],
      notes: [expect.stringContaining("1 result")],
    });
    expect(read(one(), { folder: "src" }).findings).toHaveLength(1);
  });
});
