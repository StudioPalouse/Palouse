import { describe, expect, it } from "vitest";
import { compareVersions, packageAdvice, updateFor, versionRange } from "../src/index.ts";

describe("choosing which version to update to", () => {
  const vite = "8.3.7, 8.2.5, 8.1.7, 7.3.8, 6.4.6";
  it.each([
    // The fix for the line of releases that's installed, not the newest one there is.
    ["6.4.3", [vite], "6.4.6"],
    ["8.1.1", [vite], "8.1.7"],
    ["7.8.5", ["5.7.3, 6.3.2, 7.8.6"], "7.8.6"],
    // No fix for this line, so the next one up that has it.
    ["5.0.0", [vite], "6.4.6"],
    ["8.0.2", [vite], "8.1.7"],
    ["5.18.2", ["7.0.6", "6.1.6", "7.4.7"], "7.4.7"],
    // One update has to fix them all. 3.3.18 has the second fix, and also the first.
    ["3.3.15", ["3.3.18, 5.1.6", "3.3.16, 5.1.16"], "3.3.18"],
    // 2.0.0 is above the first flaw's 1.2.0 fix, but that flaw is only fixed in 2.1.0 on the 2 line.
    ["1.0.0", ["1.2.0, 2.1.0", "2.0.0"], "2.1.0"],
    ["1.0.0", [">= 1.0.4"], "1.0.4"],
    ["v1.2.3", ["1.2.4"], "1.2.4"],
    ["1.0.0", ["not a version"], null],
    ["1.0.0", [], null],
  ])("%s with fixes %j goes to %s", (installed, fixes, expected) => expect(updateFor(installed, fixes)).toBe(expected));

  it("knows that a test version comes before the real one", () => {
    expect(["2.0.0", "2.0.0-beta.2", "1.10.0", "1.9.0", "2.0.0rc1", "2.0.0.post1"].sort(compareVersions)).toEqual([
      "1.9.0",
      "1.10.0",
      "2.0.0-beta.2",
      "2.0.0rc1",
      "2.0.0",
      "2.0.0.post1",
    ]);
  });
});

describe("versions made to be slow", () => {
  it("are compared quickly", () => {
    const start = performance.now();
    for (const v of [`9${".9".repeat(50_000)}\n`, `1${"+".repeat(100_000)}\n`]) compareVersions(v, "1.0.0");
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("what to do about a package", () => {
  const pack = { name: "semver", version: "7.8.5" };
  it("names the package the person can update", () => {
    expect(packageAdvice(pack, ["7.8.6"])).toBe("Update to semver 7.8.6 or later.");
    expect(packageAdvice({ ...pack, via: [] }, ["7.8.6"])).toBe("Update to semver 7.8.6 or later.");
    expect(packageAdvice({ ...pack, via: ["astro"] }, ["7.8.6", null])).toBe(
      "It comes in through astro, so update that. You need semver 7.8.6 or later. That fixes 1 of 2.",
    );
    expect(packageAdvice({ ...pack, via: ["a", "b"] }, ["7.8.6"])).toContain("through a and b, so update those.");
    expect(packageAdvice({ ...pack, via: ["a", "b", "c", "d"] }, ["7.8.6"])).toContain(
      "through a, b and 2 other packages",
    );
  });
  it("says so when there's no fix, or none it can read", () => {
    expect(packageAdvice({ ...pack, via: ["astro"] }, [null])).toBe(
      "There's no fixed version of semver yet. It comes in through astro. Check whether your app uses the affected part.",
    );
    expect(packageAdvice(pack, ["see notes"])).toBe("Update to semver, fixed in see notes.");
  });
});

describe("a range of versions", () => {
  const fits = (range: string, ...versions: string[]) => versions.filter((v) => versionRange(range)?.(v));
  it("reads what people and advisories write", () => {
    const all = ["1.2.5", "1.2.10", "1.10.0", "2.0.0-rc.1", "2.0.0", "2.1.0"];
    expect(fits("< 1.2.10", ...all)).toEqual(["1.2.5"]);
    expect(fits(">=1.2.10, <2.0.0", ...all)).toEqual(["1.2.10", "1.10.0", "2.0.0-rc.1"]);
    expect(fits(">=1.2.10 <2", ...all)).toEqual(["1.2.10", "1.10.0", "2.0.0-rc.1"]);
    expect(fits("<1.2.6 || >=2.1", ...all)).toEqual(["1.2.5", "2.1.0"]);
    expect(fits("1.2.x", ...all)).toEqual(["1.2.5", "1.2.10"]);
    expect(fits("=1.2.*", ...all)).toEqual(["1.2.5", "1.2.10"]);
    expect(fits("v2.0.0", ...all)).toEqual(["2.0.0"]);
    expect(fits(">1 !=1.10.0 <2", ...all)).toEqual(["1.2.5", "1.2.10", "2.0.0-rc.1"]);
  });
  it("refuses what it can't read, instead of guessing", () => {
    for (const bad of ["", "latest", "^1.2.3", "~1.2", "<", "<1 ||", ">=1.x", "1.2.3 - 2.0.0", "*"]) {
      expect(versionRange(bad), bad).toBeNull();
    }
  });
  it("doesn't decide about a version it can't compare", () => {
    expect(versionRange("<2")?.("git+https://example.com/x")).toBeNull();
  });
});
