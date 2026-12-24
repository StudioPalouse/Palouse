import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Which of the app's own packages bring in another one, so the advice can name something the person can
 * update. This only reads what the lockfile already says. Nothing is resolved, downloaded or run.
 */
export type Origin = {
  path: string;
  name: string;
  version: string;
  /** The app's own packages that need it. Empty when the app asks for it directly. */
  via: string[];
};
type Entry = {
  version?: unknown;
  name?: unknown;
  link?: unknown;
  resolved?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
  optionalDependencies?: unknown;
  peerDependencies?: unknown;
};
const MAX_LOCKFILE = 30_000_000;
const MAX_ORIGINS = 2_000;
const MAX_VIA = 50;
const INSIDE = "node_modules/";

const namesIn = (value: unknown) => (value && typeof value === "object" ? Object.keys(value) : []);

export function npmOrigins(path: string, lockfile: string, wanted: (name: string) => boolean): Origin[] {
  const { packages } = JSON.parse(lockfile) as { packages?: Record<string, Entry> };
  if (!packages || typeof packages !== "object") return [];
  const all = new Map(Object.entries(packages).filter(([, e]) => e && typeof e === "object"));
  /** Node looks in the nearest node_modules first, then in each folder above. */
  const find = (from: string, name: string) => {
    for (let at = from; ; ) {
      const key = `${at ? `${at}/` : ""}${INSIDE}${name}`;
      const found = all.get(key);
      if (found) return found.link && typeof found.resolved === "string" ? found.resolved : key;
      if (!at) return null;
      const up = at.lastIndexOf(`/${INSIDE}`);
      at = up >= 0 ? at.slice(0, up) : "";
    }
  };
  // The app itself, and its workspaces.
  const own = [...all.keys()].filter((key) => !key.includes(INSIDE));
  const ownSet = new Set(own);
  const direct = new Map<string, string>();
  for (const root of own) {
    const e = all.get(root);
    for (const name of [e?.dependencies, e?.devDependencies, e?.optionalDependencies].flatMap(namesIn)) {
      const key = find(root, name);
      if (key !== null && !ownSet.has(key)) direct.set(key, name);
    }
  }
  const via = new Map<string, Set<string>>();
  for (const [start, name] of direct) {
    const seen = new Set([start]);
    const queue = [start];
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      const e = all.get(at);
      for (const dep of [e?.dependencies, e?.optionalDependencies, e?.peerDependencies].flatMap(namesIn)) {
        const key = find(at, dep);
        if (key === null || seen.has(key) || ownSet.has(key)) continue;
        seen.add(key);
        queue.push(key);
        const from = via.get(key) ?? new Set();
        via.set(key, from.add(name));
      }
    }
  }
  // The same version can be installed in several places.
  const merged = new Map<string, Origin & { direct: boolean }>();
  for (const [key, e] of all) {
    if (ownSet.has(key) || typeof e.version !== "string") continue;
    const name = typeof e.name === "string" ? e.name : key.slice(key.lastIndexOf(INSIDE) + INSIDE.length);
    if (!wanted(name) || !(direct.has(key) || via.has(key))) continue;
    const id = `${name}\n${e.version}`;
    const old = merged.get(id);
    merged.set(id, {
      path,
      name,
      version: e.version,
      direct: direct.has(key) || !!old?.direct,
      via: [...new Set([...(old?.via ?? []), ...(via.get(key) ?? [])])].sort(),
    });
  }
  return [...merged.values()].map(({ direct, ...o }) => ({ ...o, via: direct ? [] : o.via.slice(0, MAX_VIA) }));
}

/** For the packages that were reported. Advice without a name is still useful, so a lockfile that can't be read is skipped. */
export async function originsOf(root: string, reported: { path: string; name: string }[]): Promise<Origin[]> {
  const origins: Origin[] = [];
  for (const path of new Set(reported.map((r) => r.path))) {
    if (!/(^|\/)(package-lock|npm-shrinkwrap)\.json$/.test(path)) continue;
    const names = new Set(reported.filter((r) => r.path === path).map((r) => r.name));
    const file = join(root, path);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > MAX_LOCKFILE) continue;
      origins.push(...npmOrigins(path, await readFile(file, "utf8"), (name) => names.has(name)));
    } catch {}
  }
  return origins.slice(0, MAX_ORIGINS);
}

/** Trivy and OSV-Scanner name the package in the message. */
export function reportedIn(message: string): string | null {
  return (/^Package: (.+)$/m.exec(message) ?? /^Package '(.+)@[^@']+' is vulnerable to/.exec(message))?.[1] ?? null;
}
