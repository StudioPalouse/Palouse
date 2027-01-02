import { deepStrictEqual } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { readScan } from "../packages/sarif/src/index.ts";

/** Used by check-fixtures.sh: node check-fixtures.ts <results folder> <app>... */
// `fixed` marks a fixed copy: code findings must still match exactly, but a package finding only warns.
type Expected = { findings: string[]; packages: Record<string, string[]>; buildOnly?: string[]; fixed?: boolean };
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const [results = "", ...apps] = process.argv.slice(2);
let failed = false;
for (const app of apps) {
  const expected: Expected = read(`fixtures/${app}/expected-findings.json`);
  const checks = `fixtures/${app}/policy-checks.json`;
  const asked = existsSync(checks)
    ? read(checks).map((c: object) => ({
        ...c,
        severity: "medium",
        standardId: "1",
        version: 1,
        title: "A",
        guidance: "B",
      }))
    : [];
  const scan = readScan(read(`${results}/${app}.json`), asked);
  const packages: Record<string, string[]> = {};
  for (const f of scan.findings) {
    if (f.package) {
      const name = `${f.package.name}@${f.package.version} ${f.path}`;
      packages[name] = [...(packages[name] ?? []), f.ruleId].sort();
    }
  }
  try {
    deepStrictEqual([scan.error, ...scan.runs.map((r) => r.error)], [null, null, null, null, null, null]);
    deepStrictEqual(scan.standards?.unchecked, []);
    deepStrictEqual(
      scan.findings
        .filter((f) => !f.package)
        .map((f) => `${f.severity} ${f.category} ${f.ruleId} ${f.path}:${f.line}`)
        .sort(),
      [...expected.findings].sort(),
    );
    if (expected.fixed) {
      // A package that's fine today can get a new flaw tomorrow, which shouldn't fail CI for a fixed copy.
      for (const [name, ids] of Object.entries(packages))
        console.warn(`${app}: warning, ${name} has ${ids.join(", ")}`);
      console.log(`${app}: ${expected.findings.length || "no"} code findings, as expected`);
      continue;
    }
    deepStrictEqual(Object.keys(packages).sort(), Object.keys(expected.packages).sort());
    // Everything else has to count as something that may affect the live app.
    const buildOnly = scan.findings
      .filter((f) => f.reach !== "live")
      .map((f) => `${f.package?.name}@${f.package?.version} ${f.path}`);
    deepStrictEqual([...new Set(buildOnly)].sort(), expected.buildOnly ?? []);
    for (const [name, ids] of Object.entries(expected.packages)) {
      deepStrictEqual(
        ids.filter((id) => !packages[name]?.includes(id)),
        [],
      );
    }
    console.log(`${app}: ${scan.findings.length} findings, as expected`);
  } catch (error) {
    failed = true;
    console.error(`${app}: ${(error as Error).message}`);
  }
}
process.exit(failed ? 1 : 0);
