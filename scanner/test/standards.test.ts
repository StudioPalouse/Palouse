// biome-ignore-all lint/suspicious/noTemplateCurlyInString: code to scan, in strings
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Project } from "../src/checks/code.ts";
import { toSarif } from "../src/checks/main.ts";
import { checkStandards, isHost } from "../src/checks/standards.ts";
import { compact } from "../src/excerpts.ts";
import type { Packages } from "../src/packages.ts";
import { type Asked, readSettings } from "../src/settings.ts";

const LIST = JSON.stringify({ dependencies: { react: "19.0.0" } });
const packagesOf = (...names: (string | object)[]): Packages => ({
  list: names.map((n) => ({
    ...{ ecosystem: "npm", version: "1.0.0", path: "package-lock.json", direct: true, dev: false },
    ...(typeof n === "string" ? { name: n } : (n as { name: string })),
  })),
  missing: [],
  cut: false,
});
/** What one check says about an app made of these files: its findings, and whether it could be answered. */
function check(
  kind: Asked["kind"],
  names: string[],
  files: Record<string, string>,
  packages: Packages | null = packagesOf("react"),
) {
  const project = new Project();
  for (const [path, text] of Object.entries({ "package.json": LIST, ...files })) project.add(path, text);
  const { hits, answers } = checkStandards(project, packages, [{ kind, names }]);
  return { at: hits.map((h) => `${h.path}:${h.line}`), ok: answers[0]?.ok, why: answers[0]?.why, hits };
}
const FINE = { at: [], ok: true, why: null, hits: [] };

describe("packages", () => {
  const forbid = (names: string[], packages: Packages | null, files = {}) =>
    check("forbid_package", names, files, packages);

  it("finds direct ones where the app asks for them, and others in the lockfile", () => {
    const asked = { "package.json": JSON.stringify({ dependencies: { bcrypt: "5" } }) };
    expect(forbid(["bcrypt"], packagesOf("bcrypt"), asked).at).toEqual(["package.json:null"]);
    const { at, hits } = forbid(["bcrypt"], packagesOf({ name: "bcrypt", direct: false }));
    expect(at).toEqual(["package-lock.json:null"]);
    expect(hits[0]?.message).toContain("another package brings in");
  });
  it("matches a whole name, or all that start the same with a star", () => {
    expect(forbid(["bcrypt"], packagesOf("bcryptjs", "@x/bcrypt"))).toEqual(FINE);
    const { hits } = forbid(["@aws-sdk/*"], packagesOf("@aws-sdk/a", "@aws-sdk/b", "@aws/c"));
    expect(hits.map((h) => h.message)).toEqual(["The app has @aws-sdk/a, @aws-sdk/b."]);
  });
  it("knows every spelling of a Python package", () => {
    const listed = packagesOf({ name: "Zope.Interface", ecosystem: "pypi", path: "requirements.txt", direct: null });
    expect(forbid(["zope-interface"], listed).at).toEqual(["requirements.txt:null"]);
  });
  it("leaves out what only tests or the app's tools bring in", () => {
    const packages = packagesOf(
      { name: "bcrypt", direct: false, dev: true },
      { name: "bcrypt", path: "tests/yarn.lock" },
    );
    expect(forbid(["bcrypt"], packages)).toEqual(FINE);
  });
  it("isn't sure when the list isn't there or isn't complete, and still says what it saw", () => {
    const gap = { ...packagesOf("react"), missing: [{ path: "web/package.json", why: "no_lockfile" as const }] };
    for (const packages of [null, gap, { ...packagesOf("react"), cut: true }]) {
      expect(forbid(["bcrypt"], packages)).toMatchObject({ at: [], ok: false, why: "packages" });
      expect(check("require_package", ["zod"], {}, packages)).toMatchObject({ at: [], ok: false, why: "packages" });
    }
    const asked = { "package.json": JSON.stringify({ dependencies: { bcrypt: "5" } }) };
    expect(forbid(["bcrypt"], null, asked)).toMatchObject({ at: ["package.json:null"], ok: false });
    // A gap in a test folder changes nothing.
    const aside = { ...packagesOf("react"), missing: [{ path: "tests/package.json", why: "no_lockfile" as const }] };
    expect(forbid(["bcrypt"], aside)).toEqual(FINE);
  });
  it("isn't sure about an app without any list of packages", () => {
    const project = new Project();
    project.add("main.ts", "export {};");
    const { answers } = checkStandards(project, packagesOf(), [{ kind: "require_package", names: ["zod"] }]);
    expect(answers).toEqual([{ ok: false, why: "packages" }]);
  });
  it("asks for one of the names, and only counts what the app asks for itself", () => {
    const require = (packages: Packages) => check("require_package", ["zod", "valibot"], {}, packages);
    expect(require(packagesOf("valibot"))).toEqual(FINE);
    const { at, hits } = require(packagesOf({ name: "zod", direct: false }));
    expect(at).toEqual(["package.json:null"]);
    expect(hits[0]).toMatchObject({ name: null, message: "The app doesn't ask for any of zod, valibot." });
  });
});

describe("imports", () => {
  const forbid = (code: string, path = "src/a.ts", names = ["firebase/auth"]) =>
    check("forbid_import", names, { [path]: code });

  it.each([
    ['import { getAuth } from "firebase/auth";'],
    ['import type { User } from "firebase/auth";'],
    ['export * from "firebase/auth/web-extension";'],
    ['const a = require("firebase/auth");'],
    ['const a = await import("firebase/auth");'],
  ])("finds %s", (code) => expect(forbid(`\n${code}`)).toMatchObject({ at: ["src/a.ts:2"], ok: true }));

  it.each([
    ['import { getFirestore } from "firebase/firestore";'],
    ['import x from "./firebase/auth";'],
    ['// import { getAuth } from "firebase/auth";'],
    ['const text = "firebase/auth";'],
    ['import x from "firebase/authentic";'],
  ])("leaves out %s", (code) => expect(forbid(code)).toEqual(FINE));

  it("takes a package for all of its parts, and Node's own with or without the prefix", () => {
    expect(forbid('import a from "firebase/auth";', "a.ts", ["firebase"]).at).toEqual(["a.ts:1"]);
    expect(forbid('import a from "node:vm";', "a.ts", ["vm"]).at).toEqual(["a.ts:1"]);
  });
  it.each([
    ["import google.cloud.storage"],
    ["from google.cloud import storage"],
    ["from google.cloud import (\n  bigquery,\n  storage as s,\n)"],
    ["from google.cloud.storage import Client"],
    ['x = importlib.import_module("google.cloud.storage")'],
  ])("reads Python: %s", (code) => {
    expect(forbid(code, "a.py", ["google.cloud.storage"]).at).toEqual(["a.py:1"]);
    expect(forbid(code, "a.py", ["google.cloud.pubsub"])).toEqual(FINE);
  });
  it("doesn't count tests, sample data and documents, but does count a page about them", () => {
    const code = 'import "firebase/auth";';
    for (const path of ["src/a.test.ts", "tests/a.ts", "examples/a.ts", "src/fixtures/a.ts", "docs/a.ts"]) {
      expect(forbid(code, path)).toEqual(FINE);
    }
    expect(forbid(code, "app/examples/page.tsx").at).toEqual(["app/examples/page.tsx:1"]);
  });
  it("isn't sure when the name is in code that it can't read", () => {
    const broken = 'const x = {{{ ;;; import("firebase/auth"';
    expect(forbid(broken).ok).toBe(false);
    expect(forbid("const x = {{{ ;;; (")).toEqual(FINE);
    expect(check("forbid_import", ["Newtonsoft.Json"], { "A.cs": "using Newtonsoft.Json;" })).toMatchObject({
      at: [],
      ok: false,
      why: "code",
    });
    expect(check("forbid_import", ["Newtonsoft.Json"], { "A.cs": "using System;" })).toEqual(FINE);
    const project = new Project();
    project.unread.add("src/huge.ts");
    expect(checkStandards(project, null, [{ kind: "forbid_import", names: ["x"] }]).answers[0]?.ok).toBe(false);
  });
  it("says when none of them is imported", () => {
    const names = ["zod", "valibot"];
    expect(check("require_import", names, { "a.ts": 'import * as v from "valibot";' })).toEqual(FINE);
    expect(check("require_import", names, { "a.ts": "export {};" }).at).toEqual(["package.json:null"]);
  });
  it("keeps the first ones when there are too many, and says that it's not all", () => {
    const files = Object.fromEntries([...Array(60).keys()].map((i) => [`src/f${i}.ts`, 'import "ws";']));
    const { at, ok, why } = check("forbid_import", ["ws"], files);
    expect([at.length, ok, why]).toEqual([50, false, "many"]);
  });
});

describe("web addresses", () => {
  const forbid = (code: string, path = "src/a.ts", names = ["*.herokuapp.com"]) =>
    check("forbid_host", names, { [path]: code });

  it.each([
    ['fetch("https://a.herokuapp.com/x");'],
    ["fetch(`https://${name}.herokuapp.com/x`);"],
    ['const url = "https://" + name + ".herokuapp.com/x";'],
    ['new Pool({ host: "db.herokuapp.com" });'],
    ['connect("postgres://me:pass@db.herokuapp.com:5432/x");'],
  ])("finds %s", (code) => {
    const { at, hits } = forbid(code);
    expect(at).toEqual(["src/a.ts:1"]);
    expect(JSON.stringify(hits)).not.toContain("pass");
  });
  it.each([
    ['<a href="https://a.herokuapp.com">Old site</a>;', "src/a.tsx"],
    ["// https://a.herokuapp.com", "src/a.ts"],
    ['fetch("https://herokuapp.com.example.net");', "src/a.ts"],
    ["API=https://a.herokuapp.com", ".env.example"],
  ])("leaves out %s", (code, path) => expect(forbid(code, path)).toEqual(FINE));

  it("reads scripts in pages, settings files and web server settings, without giving away a value", () => {
    expect(forbid('<p>\n<script src="https://a.herokuapp.com/x.js"></script>', "index.html").at).toEqual([
      "index.html:2",
    ]);
    const { at, hits } = forbid("KEY=1\nAPI=https://tok3n@secret-name.herokuapp.com/x", ".env");
    expect(at).toEqual([".env:2"]);
    expect(JSON.stringify(hits)).not.toMatch(/tok3n|secret-name/);
    expect(forbid('{\n"destination": "https://a.herokuapp.com/$1" }', "vercel.json").at).toEqual(["vercel.json:2"]);
  });
  it("isn't sure about an address that's partly filled in when it runs", () => {
    expect(isHost("api.example.com", "*.example.com")).toBe("maybe");
    expect(forbid("fetch(`https://${x}.ridgeline.net`);", "a.ts", ["api.ridgeline.net"])).toMatchObject({
      at: [],
      ok: false,
      why: "code",
    });
  });
  it("is less sure that an address is missing, because it can be in a setting", () => {
    const names = ["api.ridgeline.net"];
    expect(check("require_host", names, { "a.ts": 'fetch("https://api.ridgeline.net/x");' })).toEqual(FINE);
    expect(check("require_host", names, { "a.ts": "export {};" }).hits).toMatchObject([
      { path: "package.json", confidence: "low" },
    ]);
  });
});

describe("the sample apps", () => {
  const scan = async (name: string) => {
    const root = join(import.meta.dirname, "../../fixtures", name);
    const checks: Asked[] = JSON.parse(await readFile(join(root, "policy-checks.json"), "utf8"));
    const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    const own = lock.packages[""].dependencies;
    const names = Object.keys(lock.packages).flatMap((p) => p.split("node_modules/")[1] ?? []);
    const packages = packagesOf(...names.map((n) => ({ name: n, direct: n in own })));
    return checkStandards(await Project.read(root), packages, checks);
  };
  it("breaks each check once, or follows them all", async () => {
    const broken = await scan("policies");
    expect([...new Set(broken.hits.map((h) => h.check))].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(broken.answers.every((a) => a.ok)).toBe(true);
    const fixed = await scan("policies-fixed");
    expect(fixed.hits).toEqual([]);
    expect(fixed.answers.every((a) => a.ok)).toBe(true);
  });
});

it("says which check and name it's about in the result", () => {
  const { hits } = check("forbid_import", ["ws"], { "a.ts": 'import "ws";' });
  const { sarif } = compact(toSarif(hits), new Map());
  expect(sarif.runs[0]?.results?.[0]?.properties).toMatchObject({ check: 0, name: "ws" });
});

it("refuses settings that make no sense as a whole, so that none is quietly left out", () => {
  const good = { kind: "forbid_host", names: ["a.b"] };
  const read = (standards?: unknown) => readSettings(JSON.stringify({ standards })).standards;
  expect(read()).toEqual([]);
  expect(read([good])).toEqual([good]);
  for (const bad of [{}, { kind: "run", names: ["x"] }, { kind: "forbid_host", names: [] }, null]) {
    expect(read([good, bad])).toBeNull();
  }
});
