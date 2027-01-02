import type { SyntaxNode } from "@lezer/common";
import type { Packages } from "../packages.ts";
import type { Asked } from "../settings.ts";
import { isDevList, isTestPath } from "../uses.ts";
import { type Code, isBroken, lineOf, type Project, stringOf, textOf, walk } from "./code.ts";
import { EXAMPLE } from "./env-files.ts";
import type { Hit } from "./routes.ts";
import { hostIn, pythonList, useOf, withoutComments } from "./uses.ts";

export const STANDARD = "palouse-standard";

/**
 * What the organization's own policies look for: a package, an import or a host that has to be there, or can't be.
 * Names match exactly, or with a star at one end. The server knows which policy each check belongs to, so that isn't
 * here. A check that can't be answered says so, and never counts as followed.
 */
export type StandardHit = Omit<Hit, "line" | "severity"> & {
  line: number | null;
  severity: "medium";
  /** Which check it's about, and which of its names. */
  check: number;
  name: string | null;
};
export type Answer = { ok: boolean; why: "packages" | "code" | "many" | null };

const MAX_HITS = 50;
/** Tests, sample data and documents. What's in them isn't something the app uses. */
const SAMPLES = /(^|\/)(__fixtures__|fixtures?|mocks?|examples?|samples?|sample-data)\/|^docs?\//;
const ROUTES = /(^|\/)(app|pages|api|routes|functions)\//;
export const isAside = (path: string) => {
  const found = SAMPLES.exec(path);
  return isTestPath(path) || isDevList(path) || (!!found && !ROUTES.test(path.slice(0, found.index + 1)));
};

const plain = (name: string, python: boolean) =>
  python ? name.toLowerCase().replace(/[-_.]+/g, "-") : name.toLowerCase();
/** The whole name, or the start of it when the pattern ends in a star. */
export function isNamed(pattern: string, name: string, python = false): boolean {
  const star = pattern.endsWith("*");
  const [wanted, given] = [plain(star ? pattern.slice(0, -1) : pattern, python), plain(name, python)];
  return star ? given.startsWith(wanted) : given === wanted;
}
/** An import also counts for what it's part of: "firebase/auth" is in "firebase". */
const isImport = (pattern: string, name: string) =>
  isNamed(pattern, name) ||
  (!pattern.endsWith("*") && /^[/.]/.test(name.slice(pattern.length)) && isNamed(`${pattern}*`, name));

/** "maybe" is for an address that's partly filled in when the app runs, so it could be this host. */
export function isHost(pattern: string, host: string): "yes" | "no" | "maybe" {
  const wanted = pattern.toLowerCase();
  if (wanted === host || (wanted.startsWith("*.") && host.endsWith(wanted.slice(1)))) return "yes";
  return host.startsWith("*.") && wanted.endsWith(host.slice(1)) ? "maybe" : "no";
}

type Found = { name: string; path: string; line: number | null };

/** A host on its own, such as "db.example.com:5432", or the last part of one that's put together. */
function bareHost(text: string): string | null {
  const filled = text
    .slice(0, 500)
    .replace(/\$?\{[^{}]{0,200}\}/g, "*")
    .trim();
  const host = /^((?:[a-z0-9*][a-z0-9*-]{0,62})?(?:\.[a-z0-9-]{1,63}){1,8})(?::(?:\d{1,5}|\*))?(?:\/\S{0,300})?$/i.exec(
    filled,
  )?.[1];
  return host ? hostIn(`https://${host.startsWith(".") ? "*" : ""}${host}`) : null;
}
/** What the browser loads or sends to by itself. A plain link isn't something the app uses. */
const LOADS =
  /<(?:script|iframe|form|embed)\b[^>]{0,2000}?\s(?:src|action)\s{0,5}=\s{0,5}\{?["'`]([^"'`]{1,500})["'`]/gi;
const ADDRESSES = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'`<>;,)]{1,300}/gi;

/** Every import and host in the app's own code. */
export function usedIn(project: Project): { imports: Found[]; hosts: Found[] } {
  const imports: Found[] = [];
  const hosts: Found[] = [];
  const own = [...project.packages.keys()].map((n) => n.toLowerCase());
  const isOwn = (name: string) => own.some((n) => name === n || name.startsWith(`${n}/`));
  for (const file of [...project.files.values(), ...project.pages.values()]) {
    const { path, lang } = file;
    if (isAside(path)) continue;
    const text = withoutComments(file);
    for (const m of text.matchAll(LOADS)) {
      const host = hostIn(m[1] ?? "");
      if (host) hosts.push({ name: host, path, line: lineOf(file, m.index) });
    }
    if (!file.tree.topNode.firstChild) continue;
    const add = (name: string, node: SyntaxNode) => imports.push({ name, path, line: lineOf(file, node.from) });
    walk(file.tree.topNode, (node) => {
      if (node.name === "ImportStatement" && lang === "py") {
        for (const name of pythonImports(project, file, textOf({ file, node }))) add(name, node);
        return false;
      }
      if (!/^(String|TemplateString|FormatString)$/.test(node.name)) return true;
      const place = { file, node };
      const raw = lang === "py" ? textOf(place).replace(/^[a-zA-Z]{0,2}["']{1,3}|["']{1,3}$/g, "") : null;
      const said = raw ?? stringOf(place) ?? textOf(place).slice(1, -1);
      const before = node.parent;
      const asked = before?.name === "ArgList" ? file.text.slice(before.parent?.from, before.from).trim() : "";
      if (lang === "py" && /(^|\.)(import_module|__import__)$/.test(asked)) add(said, node);
      const imported =
        lang === "js" &&
        (/^(ImportDeclaration|ExportDeclaration|DynamicImport)$/.test(before?.name ?? "") ||
          /^(require|import|require\.resolve)$/.test(asked));
      if (imported) {
        const name = said.replace(/^node:/, "").toLowerCase();
        if (!/^(\.|\/|~|#|\$|@\/|https?:)/.test(name) && !isOwn(name) && !project.script(file, said)) add(name, node);
        return false;
      }
      const host = hostIn(said) ?? bareHost(said);
      if (host && useOf(file, node) !== "link") hosts.push({ name: host, path, line: lineOf(file, node.from) });
      return true;
    });
  }
  // Settings that are in the repo with their values. Only the host is looked at, and it isn't sent anywhere.
  for (const [path, text] of project.settings) {
    if (isAside(path) || EXAMPLE.test(path.split("/").at(-1) ?? "")) continue;
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const value = /^\s{0,20}(?:export\s{1,5})?[A-Za-z_][\w.-]{0,99}\s{0,5}=\s{0,5}["']?([^\s"'#]{1,500})/.exec(
        line,
      )?.[1];
      const host = value && (hostIn(value) ?? bareHost(value));
      if (host) hosts.push({ name: host, path, line: i + 1 });
    }
  }
  for (const [path, text] of project.hosts) {
    for (const [i, line] of isAside(path) ? [] : text.split(/\r?\n/).entries()) {
      for (const [address] of line.slice(0, 20_000).matchAll(ADDRESSES)) {
        const host = hostIn(address);
        if (host) hosts.push({ name: host, path, line: i + 1 });
      }
    }
  }
  return { imports, hosts };
}

/** "from google.cloud import storage" uses google.cloud and google.cloud.storage. */
function pythonImports(project: Project, file: Code, statement: string): string[] {
  const text = statement
    .replace(/#[^\n]*/g, "")
    .replace(/[\s\\()]+/g, " ")
    .slice(0, 5_000);
  const [, from, parts = ""] = /^from ([\w.]+) import (.*)$/.exec(text) ?? [];
  const list = (from ? parts : text.replace(/^import /, "")).split(",").map((n) => n.trim().split(" ")[0] ?? "");
  const names = from ? [from, ...list.filter((n) => /^\w+$/.test(n)).map((n) => `${from}.${n}`)] : list;
  // Its own files, and "from . import x".
  return names.filter((n) => /^[A-Za-z_]\w*(\.\w+)*$/.test(n) && !project.module(file, 0, n.split(".")[0] ?? ""));
}

/** Whether text that couldn't be read as code has the name in it. Then nobody can say that it isn't used. */
function mentions(text: string, pattern: string, quoted: boolean): boolean {
  const wanted = pattern.replace(/^\*|\*$/g, "").toLowerCase();
  const all = text.toLowerCase();
  for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + 1)) {
    const [before = " ", after = " "] = [all[at - 1], all[at + wanted.length]];
    const starts = pattern.startsWith("*") || (quoted ? /["'`:]/.test(before) : !/[\w-]/.test(before));
    const ends = pattern.endsWith("*") || (quoted ? /["'`/]/.test(after) : !/[\w-]/.test(after));
    if (starts && ends) return true;
  }
  return false;
}

const listOf = (names: string[]) => {
  const all = [...new Set(names)];
  return all.slice(0, 5).join(", ") + (all.length > 5 ? ` and ${all.length - 5} more` : "");
};
const CODE = /\.([cm]?[jt]sx?|py|html|vue|svelte|astro)$/;

export function checkStandards(
  project: Project,
  packages: Packages | null,
  checks: Asked[],
): { hits: StandardHit[]; answers: Answer[] } {
  const hits: StandardHit[] = [];
  if (!checks.length) return { hits, answers: [] };
  const own = [...project.packages.keys()].map((n) => n.toLowerCase());

  /** What the app asks for itself, from its own lists. */
  const direct = [
    ...[...project.manifests].flatMap(([folder, names]) =>
      [...names].map((name) => ({ name, path: `${folder}package.json`, python: false })),
    ),
    ...[...project.lists].flatMap(([path, text]) =>
      pythonList(path, text).map((name) => ({ name, path, python: true })),
    ),
  ].filter((p) => !isAside(p.path) && !own.includes(p.name.toLowerCase()));
  /** Everything in the lockfiles, leaving out what only the app's tools bring in. */
  const listed = (packages?.list ?? [])
    .filter((p) => !isAside(p.path) && !(p.dev && p.direct === false))
    .map((p) => ({ ...p, python: p.ecosystem === "pypi" }));
  /** The list closest to the top of the app, and one that a person edits before a lockfile. */
  const [packageList] = [
    [...project.manifests.keys()].map((folder) => `${folder}package.json`),
    [...project.lists.keys()],
    listed.map((p) => p.path),
  ].flatMap((paths) =>
    paths.filter((p) => !isAside(p)).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b)),
  );
  const knowsPackages = !!packages && !packages.cut && !!packageList && !packages.missing.some((m) => !isAside(m.path));

  const { imports, hosts } = usedIn(project);
  const unread = [...project.unread].some((p) => CODE.test(p) && !isAside(p));
  /** Code in languages that aren't read here, and code that the parser had to skip parts of. */
  const unsure = [
    ...[...project.others].map(([path, text]) => ({ path, text, quoted: false })),
    ...[...project.files.values(), ...project.pages.values()]
      .filter((f) => isBroken(f))
      .map((f) => ({ path: f.path, text: f.text, quoted: f.lang === "js" })),
  ].filter((f) => !isAside(f.path));
  const knowsCode = (pattern: string, isAddress: boolean) =>
    !unread && !unsure.some((f) => mentions(f.text, pattern, f.quoted && !isAddress));

  const answers = checks.map(({ kind, names }, check): Answer => {
    const found: StandardHit[] = [];
    const hit = (name: string | null, path: string, line: number | null, message: string, sure = true) =>
      found.push({
        ...{ rule: STANDARD, path, line, severity: "medium", confidence: sure ? "high" : "low", message },
        ...{ check, name },
      });
    /** Keeps the first ones. A finding for every place would bury the rest. */
    const done = (known: boolean, why: "packages" | "code"): Answer => {
      hits.push(...found.slice(0, MAX_HITS));
      return found.length > MAX_HITS
        ? { ok: false, why: "many" }
        : known
          ? { ok: true, why: null }
          : { ok: false, why };
    };

    if (kind === "forbid_package") {
      for (const name of names) {
        const asked = direct.filter((p) => isNamed(name, p.name, p.python));
        for (const [path, some] of Map.groupBy(asked, (p) => p.path)) {
          hit(name, path, null, `The app asks for ${listOf(some.map((p) => p.name))}.`);
        }
        const rest = listed.filter(
          (p) => isNamed(name, p.name, p.python) && !asked.some((a) => isNamed(a.name, p.name, p.python)),
        );
        for (const [path, some] of Map.groupBy(rest, (p) => p.path)) {
          const through = some.every((p) => p.direct === false) ? ", which another package brings in" : "";
          hit(name, path, null, `The app has ${listOf(some.map((p) => p.name))}${through}.`);
        }
      }
      return done(knowsPackages, "packages");
    }
    if (kind === "require_package") {
      const has = names.some(
        (name) =>
          direct.some((p) => isNamed(name, p.name, p.python)) ||
          listed.some((p) => p.direct !== false && isNamed(name, p.name, p.python)),
      );
      if (has) return done(true, "packages");
      if (knowsPackages) {
        hit(
          null,
          packageList ?? "",
          null,
          `The app doesn't ask for ${names.length > 1 ? "any of " : ""}${listOf(names)}.`,
        );
      }
      return done(knowsPackages, "packages");
    }

    const isAddress = kind.endsWith("_host");
    const used = isAddress ? hosts : imports;
    const match = (name: string, u: Found) =>
      isAddress ? isHost(name, u.name) : isImport(name, u.name) ? "yes" : "no";
    const known = names.every(
      (name) => knowsCode(name, isAddress) && !(isAddress && used.some((u) => match(name, u) === "maybe")),
    );
    if (kind === "forbid_import" || kind === "forbid_host") {
      for (const name of names) {
        const places = Map.groupBy(
          used.filter((u) => match(name, u) === "yes"),
          (u) => u.path,
        );
        for (const [path, some] of places) {
          // The name from the policy for a host, because what's around it could be a setting's value.
          const what = isAddress ? `an address at ${name}` : listOf(some.map((u) => u.name));
          hit(name, path, some[0]?.line ?? null, `This file ${isAddress ? "uses" : "imports"} ${what}.`);
        }
      }
      return done(known, "code");
    }
    if (names.some((name) => used.some((u) => match(name, u) === "yes"))) return done(true, "code");
    if (known) {
      const what = `${names.length > 1 ? "any of " : ""}${listOf(names)}`;
      hit(
        null,
        packageList ?? [...project.files.keys()].sort()[0] ?? "",
        null,
        isAddress
          ? `Nothing in the code calls ${what}. The address could be in a setting that isn't in the repo.`
          : `Nothing in the code imports ${what}.`,
        !isAddress,
      );
    }
    return done(known, "code");
  });
  return { hits, answers };
}
