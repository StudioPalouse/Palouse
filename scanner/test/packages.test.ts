import { describe, expect, it } from "vitest";
import { isPackageFile, packagesOf } from "../src/packages.ts";

const npm = (Name: string, Version: string, more = {}) => ({
  Name,
  Version,
  Identifier: { PURL: `pkg:npm/${encodeURIComponent(Name)}@${Version}` },
  ...more,
});
const result = (Target: string, Packages: object[]) => ({ Target, Class: "lang-pkgs", Packages });
const gaps = (texts: Record<string, string | null>, Results: object[] = []) =>
  packagesOf({ Results }, new Map(Object.entries(texts))).missing.map((m) => `${m.path} ${m.why}`);

describe("listing packages", () => {
  it("keeps names, versions and files, and marks what's for development", () => {
    const lock = "package-lock.json";
    const { list, missing, cut } = packagesOf(
      {
        Results: [
          result(lock, [
            npm("react", "19.0.0", { Relationship: "direct" }),
            npm("vitest", "5.0.0", { Relationship: "direct", Dev: true }),
            npm("tiny", "1.0.0", { Relationship: "indirect", Dev: true }),
            // Two copies of one version, of which one is for the app.
            npm("tiny", "1.0.0", { Relationship: "indirect" }),
            npm("mine", "1.0.0", { Relationship: "root" }),
          ]),
          result("tests/fixture/package-lock.json", [npm("left", "1.0.0")]),
          result("node_modules/x/package-lock.json", [npm("hidden", "1.0.0")]),
          { Target: "Dockerfile", Class: "config" },
        ],
      },
      new Map([[lock, '{"lockfileVersion":3,"packages":{"node_modules/react":{}}}']]),
    );
    expect(list).toEqual([
      { ecosystem: "npm", name: "react", version: "19.0.0", path: lock, direct: true, dev: false },
      { ecosystem: "npm", name: "vitest", version: "5.0.0", path: lock, direct: true, dev: true },
      { ecosystem: "npm", name: "tiny", version: "1.0.0", path: lock, direct: false, dev: false },
      {
        ecosystem: "npm",
        name: "left",
        version: "1.0.0",
        path: "tests/fixture/package-lock.json",
        direct: null,
        dev: true,
      },
    ]);
    expect([missing, cut]).toEqual([[], false]);
  });

  it("says which lockfiles couldn't be read, instead of calling them empty", () => {
    expect(
      gaps({ "bun.lockb": "\0junk", "a/package-lock.json": '{"lockfileVersion": 3, "pack', "b/yarn.lock": null }),
    ).toEqual(["bun.lockb unread", "a/package-lock.json unread", "b/yarn.lock unread"]);
    expect(gaps({ "a/pnpm-lock.yaml": "<<<<<<< HEAD\nlockfileVersion: '9.0'\npackages:\n" })).toEqual([
      "a/pnpm-lock.yaml unread",
    ]);
  });
  it("knows a lockfile that has nothing in it", () => {
    expect(
      gaps({
        "a/package-lock.json": '{"lockfileVersion":3,"packages":{"":{"name":"x"}}}',
        "b/yarn.lock": "# yarn lockfile v1\n\n",
        "c/pnpm-lock.yaml": "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
        "d/requirements.txt": "# nothing yet\n",
      }),
    ).toEqual([]);
  });
  it("says when a list has no exact versions", () => {
    const pinned =
      "flask==3.0.0 # web\nrequests[socks]==2.32.3 ; python_version > '3.8' \\\n    --hash=sha256:aa\n-r more.txt\n";
    const flask = [
      result("requirements.txt", [{ ...npm("flask", "3.0.0"), Identifier: { PURL: "pkg:pypi/flask@3.0.0" } }]),
    ];
    expect(gaps({ "requirements.txt": pinned }, flask)).toEqual([]);
    for (const line of ["django>=4", "django", "django==4.*", "git+https://example.com/x"]) {
      expect(gaps({ "requirements.txt": `${pinned}${line}\n` }, flask)).toEqual(["requirements.txt unpinned"]);
    }
  });
  it("says when there's no lockfile, unless one above covers it", () => {
    const asks = '{"dependencies":{"react":"^19"}}';
    expect(gaps({ "package.json": asks })).toEqual(["package.json no_lockfile"]);
    expect(gaps({ "package.json": '{"name":"x"}' })).toEqual([]);
    const lock = { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" };
    expect(gaps({ ...lock, "package.json": asks, "apps/web/package.json": asks })).toEqual([]);
    expect(gaps({ "apps/web/yarn.lock": "# yarn lockfile v1\n", "apps/webshop/package.json": asks })).toEqual([
      "apps/webshop/package.json no_lockfile",
    ]);
    expect(gaps({ "pyproject.toml": '[project]\ndependencies = [\n  "flask>=3",\n]\n' })).toEqual([
      "pyproject.toml no_lockfile",
    ]);
    expect(gaps({ "pyproject.toml": "[tool.ruff]\nline-length = 100\n" })).toEqual([]);
  });
  it("takes a password out of a version that's an address", () => {
    const Results = [result("yarn.lock", [npm("x", "git+https://user:pa55@example.com/x.git#1")])];
    expect(packagesOf({ Results }, new Map()).list[0]?.version).toBe("git+https://example.com/x.git#1");
  });
  it("reads only files that list packages", () => {
    expect(["a/package.json", "uv.lock", "requirements-dev.txt", "go.mod"].every(isPackageFile)).toBe(true);
    expect(["node_modules/a/package.json", "src/a.ts", ".env"].some(isPackageFile)).toBe(false);
  });
});
