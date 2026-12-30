import { isDevList, isTestPath } from "./uses.ts";

export type Listed = {
  /** The type in a package URL, such as "npm" or "pypi". */
  ecosystem: string;
  name: string;
  version: string;
  path: string;
  /** Whether the app asks for it itself. Null when the file doesn't say. */
  direct: boolean | null;
  dev: boolean;
};
/** What isn't in the list, and why: it couldn't be read, it says no exact version, or there's no lockfile. */
export type Gap = { path: string; why: "unread" | "unpinned" | "no_lockfile" };
export type Packages = { list: Listed[]; missing: Gap[]; cut: boolean };

type Report = {
  Results?: {
    Target?: string;
    Class?: string;
    Packages?: {
      Name?: string;
      Version?: string;
      Dev?: boolean;
      Relationship?: string;
      Identifier?: { PURL?: string };
    }[];
  }[];
};

const JS_LOCK = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;
const PY_LOCK = /^(poetry\.lock|uv\.lock|pdm\.lock|pylock(\.[\w-]+)?\.toml|Pipfile\.lock|requirements[\w.-]*\.txt)$/;
const OTHER_LOCK = /^(go\.mod|Cargo\.lock|Gemfile\.lock|composer\.lock|packages\.lock\.json|pubspec\.lock|mix\.lock)$/;
const REQUIREMENTS = /^requirements[\w.-]*\.txt$/;
export const MAX_LISTED = 20_000;
const MAX_GAPS = 200;

const nameOf = (path: string) => path.split("/").at(-1) ?? "";
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const isLock = (path: string) => [JS_LOCK, PY_LOCK, OTHER_LOCK].some((l) => l.test(nameOf(path)));
/** The files worth reading for this. */
export const isPackageFile = (path: string) =>
  !/(^|\/)node_modules\//.test(path) && (isLock(path) || /^(package\.json|pyproject\.toml)$/.test(nameOf(path)));

const requirements = (text: string) =>
  text.split(/\r?\n/).filter((l) => /^\s{0,20}(-e\s|--editable|[A-Za-z0-9])/.test(l));
const hasExact = (line: string) => /={2,3}\s{0,5}[\w.!+-]+(?![\w.!+*-])/.test(line.slice(0, 500));

/** A lockfile that really has nothing in it. Trivy leaves those out, just like the ones it can't read. */
function isEmpty(path: string, text: string) {
  const name = nameOf(path);
  if (/^(package-lock|npm-shrinkwrap)\.json$/.test(name)) {
    try {
      const { lockfileVersion, packages = {}, dependencies = {} } = JSON.parse(text);
      return !!lockfileVersion && [...Object.keys(packages), ...Object.keys(dependencies)].every((key) => !key);
    } catch {
      return false;
    }
  }
  if (name === "yarn.lock") return /yarn lockfile|__metadata/.test(text) && !/^\s+"?version"?:?\s/m.test(text);
  if (name === "pnpm-lock.yaml") return /^lockfileVersion:/m.test(text) && !/^(packages|snapshots):/m.test(text);
  if (REQUIREMENTS.test(name)) return !requirements(text).length;
  if (name === "go.mod") return /^module\s/m.test(text) && !/^\s*require\b/m.test(text);
  return false;
}

function asksForPackages(path: string, text: string) {
  if (nameOf(path) === "pyproject.toml") {
    return /^dependencies\s{0,5}=\s{0,5}\[\s{0,200}["']|^\[tool\.poetry\.(group\.[\w-]+\.)?dependencies\]/m.test(text);
  }
  try {
    const { dependencies, devDependencies } = JSON.parse(text);
    return Object.keys({ ...dependencies, ...devDependencies }).length > 0;
  } catch {
    return true;
  }
}

/** Whether a lockfile in this folder or one above it, as in a monorepo, covers the file. */
function isCovered(path: string, locks: string[]) {
  const kind = nameOf(path) === "package.json" ? JS_LOCK : PY_LOCK;
  const folder = folderOf(path);
  return locks.some((lock) => {
    const at = folderOf(lock);
    return kind.test(nameOf(lock)) && (!at || at === folder || folder.startsWith(`${at}/`));
  });
}

/**
 * Every package in the lockfiles, from what Trivy read. Trivy says nothing about a lockfile it can't read, so this
 * compares its answer with the files that are there. `texts` are the package files, null for one that wasn't read.
 */
export function packagesOf(report: Report, texts: Map<string, string | null>): Packages {
  const found = new Map<string, Listed>();
  const listed = new Set<string>();
  const missing = new Map<string, Gap>();
  const miss = (path: string, why: Gap["why"]) => {
    if (!missing.has(path)) missing.set(path, { path, why });
  };
  for (const { Target: path = "", Class: kind, Packages: packages = [] } of report.Results ?? []) {
    if (kind !== "lang-pkgs" || /(^|\/)node_modules\//.test(path)) continue;
    listed.add(path);
    const aside = isDevList(path) || isTestPath(path);
    for (const p of packages) {
      if (p.Relationship === "root" || p.Relationship === "workspace") continue;
      const ecosystem = /^pkg:([a-z][a-z0-9.+-]*)\//.exec(p.Identifier?.PURL ?? "")?.[1];
      // A version can be a repo's address, with a password in it.
      const version = (p.Version ?? "").replace(/\/\/[^/@\s]*@/, "//");
      if (!p.Name || !version || !ecosystem) {
        miss(path, "unpinned");
        continue;
      }
      const key = JSON.stringify([path, ecosystem, p.Name, version]);
      const direct = p.Relationship === "direct" ? true : p.Relationship === "indirect" ? false : null;
      const dev = aside || !!p.Dev;
      const old = found.get(key);
      if (!old) found.set(key, { ecosystem, name: p.Name, version, path, direct, dev });
      else Object.assign(old, { direct: old.direct || direct, dev: old.dev && dev });
    }
  }
  const locks = [...texts.keys()].filter(isLock);
  for (const [path, text] of texts) {
    if (isLock(path)) {
      if (text === null) miss(path, "unread");
      else if (REQUIREMENTS.test(nameOf(path)) && requirements(text).some((l) => !hasExact(l))) miss(path, "unpinned");
      else if (!listed.has(path) && !isEmpty(path, text)) miss(path, "unread");
    } else if (!isCovered(path, locks) && (text === null || asksForPackages(path, text))) miss(path, "no_lockfile");
  }
  const list = [...found.values()];
  return {
    list: list.slice(0, MAX_LISTED),
    missing: [...missing.values()].slice(0, MAX_GAPS),
    cut: list.length > MAX_LISTED || missing.size > MAX_GAPS,
  };
}
