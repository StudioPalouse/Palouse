import { describe, expect, it } from "vitest";
import { readScan, TOOLS } from "../src/index.ts";

type Hit = { ruleId: string; text?: string; path?: string; line?: number; code?: string; level?: string };
const run = (hits: Hit[], rules: object[] = []) => ({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { rules } },
      results: hits.map((h) => ({
        ruleId: h.ruleId,
        level: h.level,
        message: { text: h.text ?? "m" },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: h.path ?? "a.ts" },
              region: { startLine: h.line ?? 1, snippet: { text: h.code ?? "code" } },
              contextRegion: { startLine: h.line ?? 1, snippet: { text: h.code ?? "code" } },
            },
          },
        ],
      })),
    },
  ],
});
const scan = (by: Record<string, unknown> = {}, tools: Record<string, object> = {}) => ({
  version: 1,
  error: null,
  files: { files: 3 },
  notes: [],
  vulnerabilityDataAt: "2026-12-24T00:00:00.000Z",
  tools: TOOLS.map((name) => ({
    name,
    version: "1.0.0",
    ok: true,
    ms: 5,
    error: null,
    sarif: by[name] ?? run([]),
    ...tools[name],
  })),
});
const trivy = (id: string, name: string, version: string, fixed = "") =>
  `Package: ${name}\nInstalled Version: ${version}\nVulnerability ${id}\nSeverity: HIGH\nFixed Version: ${fixed}\nLink: x`;

describe("how sure our own checks are", () => {
  const hit = { ruleId: "palouse-unauthenticated-route", level: "note" };
  const withLow = () => {
    const sarif = run([hit]);
    for (const result of sarif.runs[0]?.results ?? [])
      Object.assign(result, { properties: { confidence: "low", severity: "critical" } });
    return sarif;
  };
  it("comes with each finding, and only our own checks may say it", () => {
    expect(readScan(scan({ palouse: withLow() })).findings).toMatchObject([
      { severity: "critical", confidence: "low", tools: ["palouse"] },
    ]);
    expect(readScan(scan({ opengrep: withLow() })).findings[0]).toMatchObject({
      severity: "low",
      confidence: "medium",
    });
  });
});

describe("following a finding from scan to scan", () => {
  const at = (line: number, code = "db.query(a + b)") =>
    readScan(scan({ opengrep: run([{ ruleId: "rules.palouse-sql", line, code }]) })).findings[0]?.fingerprint;

  it("survives code moving and being reindented, but not a change to the code itself", () => {
    expect(at(90)).toBe(at(10));
    expect(at(10, "    db.query(a + b)")).toBe(at(10));
    expect(at(10, "db.query(a + c)")).not.toBe(at(10));
  });

  it("counts the same line twice in one file as two", () => {
    const { findings } = readScan(
      scan({
        opengrep: run([
          { ruleId: "r", line: 1 },
          { ruleId: "r", line: 9 },
        ]),
      }),
    );
    expect(new Set(findings.map((f) => f.fingerprint)).size).toBe(2);
  });
});

describe("two tools that check packages", () => {
  it("make one finding for one flaw, whatever each calls it", () => {
    const { findings } = readScan(
      scan({
        trivy: run([
          { ruleId: "GHSA-aaaa", path: "requirements.txt", text: trivy("GHSA-aaaa", "Jinja2", "2.10", "2.11") },
          { ruleId: "NSWG-ECO-1", path: "requirements.txt", text: trivy("NSWG-ECO-1", "Jinja2", "2.10") },
        ]),
        "osv-scanner": run(
          [
            {
              ruleId: "CVE-2020-1",
              path: "requirements.txt",
              text: "Package 'jinja2@2.10' is vulnerable to 'CVE-2020-1'.",
            },
          ],
          [{ id: "CVE-2020-1", deprecatedIds: ["GHSA-aaaa"], properties: { "security-severity": "9.8" } }],
        ),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: "CVE-2020-1",
      severity: "critical",
      tools: ["trivy", "osv-scanner"],
      package: { version: "2.10", fixedIn: "2.11" },
      message: "Update to Jinja2 2.11 or later.",
      link: "https://osv.dev/vulnerability/CVE-2020-1",
    });
  });

  it("keep flaws in different lockfiles apart", () => {
    const hits = ["a/package-lock.json", "b/package-lock.json"].map((path) => ({
      ruleId: "CVE-1",
      path,
      text: trivy("CVE-1", "x", "1"),
    }));
    expect(readScan(scan({ trivy: run(hits) })).findings).toHaveLength(2);
  });
});

describe("several copies of one package", () => {
  const hits = (...versions: string[]) =>
    versions.map((v, i) => ({
      ruleId: "CVE-1",
      path: "package-lock.json",
      line: 10 * (i + 1),
      text: trivy("CVE-1", "vite", v, "8.1.7, 6.4.6"),
    }));
  const osv = (...versions: string[]) =>
    versions.map((v) => ({
      ruleId: "CVE-1",
      path: "package-lock.json",
      text: `Package 'vite@${v}' is vulnerable to 'CVE-1'.`,
    }));
  const found = (...versions: string[]) =>
    readScan(scan({ trivy: run(hits(...versions)), "osv-scanner": run(osv(...versions)) })).findings;

  it("are each shown, with the update that fits", () => {
    const both = found("8.1.1", "6.4.3");
    expect(both.map((f) => [f.package?.version, f.tools.length, f.message])).toEqual([
      ["6.4.3", 2, "Update to vite 6.4.6 or later."],
      ["8.1.1", 2, "Update to vite 8.1.7 or later."],
    ]);
    expect(new Set(both.map((f) => f.fingerprint)).size).toBe(2);
    // Even when they're close enough to share a history.
    expect(new Set(found("6.4.3", "6.2.0", "6.4.1").map((f) => f.fingerprint)).size).toBe(3);
  });

  it("are followed separately, through updates that don't fix them", () => {
    const [six, eight] = found("6.4.3", "8.1.1").map((f) => f.fingerprint);
    expect(found("8.1.2").map((f) => f.fingerprint)).toEqual([eight]);
    expect(found("6.4.4").map((f) => f.fingerprint)).toEqual([six]);
  });

  it("say which of the app's packages brings them in", () => {
    const origins = [{ path: "package-lock.json", name: "vite", version: "6.4.3", via: ["astro"] }];
    const { findings } = readScan({ ...scan({ trivy: run(hits("6.4.3", "8.1.1")) }), origins });
    expect(findings.map((f) => f.package?.via)).toEqual([["astro"], null]);
    expect(findings[0]?.message).toBe("It comes in through astro, so update that. You need vite 6.4.6 or later.");
  });
});

describe("what may affect the live app", () => {
  const origin = (live: boolean | null) => [
    { path: "package-lock.json", name: "vite", version: "6.4.3", via: [], live },
  ];
  const flaw = { ruleId: "CVE-1", path: "package-lock.json", text: trivy("CVE-1", "vite", "6.4.3", "6.4.6") };
  const reach = (extra: object) => readScan({ ...scan({ trivy: run([flaw]) }), ...extra }).findings.map((f) => f.reach);

  it("comes from what the scanner worked out, and is unknown when it didn't", () => {
    expect(reach({ origins: origin(true), notLive: [] })).toEqual(["live"]);
    expect(reach({ origins: origin(false), notLive: [] })).toEqual(["dev"]);
    expect(reach({ origins: origin(null), notLive: [] })).toEqual([null]);
    expect(reach({ notLive: [] })).toEqual([null]);
    expect(reach({})).toEqual([null]);
  });

  it("always counts a secret, even in a test", () => {
    const secret = scan({ gitleaks: run([{ ruleId: "key", path: "test/a.ts" }]) });
    expect(readScan({ ...secret, notLive: ["test/a.ts"] }).findings.map((f) => f.reach)).toEqual(["live"]);
    const code = scan({ opengrep: run([{ ruleId: "r", path: "test/a.ts" }]) });
    expect(readScan({ ...code, notLive: ["test/a.ts"] }).findings.map((f) => f.reach)).toEqual(["dev"]);
    expect(readScan({ ...code, notLive: [] }).findings.map((f) => f.reach)).toEqual(["live"]);
  });
});

describe("output that can't be trusted", () => {
  it("is never a clean scan when it's broken or missing", () => {
    for (const raw of [null, "", [], {}, { version: 2 }, { ...scan(), tools: "x" }]) {
      expect(readScan(raw).error).toBeTruthy();
    }
    expect(readScan({ version: 1, error: "Bad archive", tools: [] }).error).toBe("Bad archive");
    const partial = readScan({ ...scan(), tools: scan().tools.slice(1) });
    expect(partial.runs.map((r) => r.ok)).toEqual([false, true, true, true, true]);
    const odd = readScan(scan({ trivy: { runs: [{ results: [{ nope: 1 }] }] }, opengrep: "hello" }));
    expect(odd.runs.filter((r) => !r.ok).map((r) => r.tool)).toEqual(["opengrep", "trivy"]);
  });

  it("loses hidden characters and links that aren't https", () => {
    const { findings } = readScan(
      scan({
        opengrep: run(
          [{ ruleId: "r", text: "a\u202eb\u0000c\u001b[31m", path: "x\u200by.ts", code: "one\n\ttwo\u202e" }],
          [{ id: "r", helpUri: "javascript:alert(1)" }],
        ),
      }),
    );
    expect(findings[0]).toMatchObject({ message: "abc[31m", path: "xy.ts", link: null });
    expect(findings[0]?.snippet?.text).toBe("one\n\ttwo");
  });

  it("says nothing about the code when the tool that finds secrets failed", () => {
    const by = { opengrep: run([{ ruleId: "r", code: 'key = "hunter2hunter2"' }]) };
    const broken = readScan(scan(by, { gitleaks: { ok: false, error: "x", sarif: null } }));
    expect(broken.findings).toEqual([]);
    expect(broken.runs.some((r) => r.complete)).toBe(false);
    expect(broken.notes[0]).toContain("Gitleaks didn't finish");
    expect(JSON.stringify(broken)).not.toContain("hunter2");
  });

  it("cleans the package list, and drops it when it's odd or could hold a secret", () => {
    const pack = {
      ecosystem: "npm",
      name: "le\u202eft",
      version: "1.0\n",
      path: "a\u0000.json",
      direct: null,
      dev: false,
    };
    const packages = { list: [pack, { ...pack, name: "\u200b" }], missing: [], cut: false };
    expect(readScan({ ...scan(), packages }).packages).toEqual({
      list: [{ ...pack, name: "left", version: "1.0", path: "a.json" }],
      missing: [],
      cut: true,
    });
    const odd = readScan({ ...scan(), packages: { ...packages, list: [{ ...pack, ecosystem: "../x" }] } });
    expect([odd.error, odd.packages]).toEqual([null, null]);
    const unsafe = scan({}, { gitleaks: { ok: false, error: "x", sarif: null } });
    expect(readScan({ ...unsafe, packages }).packages).toBeNull();
  });

  it("shows no code for a secret that wasn't taken out", () => {
    const leak = readScan(scan({ gitleaks: run([{ ruleId: "jwt", code: "value-still-here" }]) }));
    expect(leak.findings[0]).toMatchObject({ category: "secrets", snippet: null });
    expect(JSON.stringify(leak)).not.toContain("value-still-here");
  });

  it("is marked incomplete when there's too much of it", () => {
    const { findings, runs, notes } = readScan(
      scan({ opengrep: run(Array.from({ length: 3_100 }, (_, i) => ({ ruleId: "r", code: `c${i}` }))) }),
    );
    expect(findings).toHaveLength(3_000);
    expect(runs.every((r) => !r.complete)).toBe(true);
    expect(notes[0]).toMatch(/too many/);
  });

  it("keeps advice about reliability out of the findings", () => {
    const hits = [
      { ruleId: "DS-0026", path: "Dockerfile" },
      { ruleId: "DS-0026", path: "api/Dockerfile" },
      { ruleId: "DS-0002", path: "Dockerfile" },
    ];
    const { findings, notes } = readScan(scan({ trivy: run(hits) }));
    expect(findings.map((f) => f.ruleId)).toEqual(["DS-0002"]);
    expect(notes).toEqual([expect.stringContaining("add a health check (Dockerfile and 1 more)")]);
  });
});
