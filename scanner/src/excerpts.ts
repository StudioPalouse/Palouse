import { lstat, readFile } from "node:fs/promises";
import { join, normalize, sep } from "node:path";

type Region = { startLine?: number; endLine?: number; snippet?: { text?: string } };
type Physical = { artifactLocation?: { uri?: string }; region?: Region; contextRegion?: Region };
export type SarifResult = { ruleId?: string; message?: { text?: string }; locations?: { physicalLocation?: Physical }[] };
export type Sarif = {
  version: string;
  runs: {
    results?: SarifResult[];
    invocations?: { toolConfigurationNotifications?: { level?: string }[] }[];
    [key: string]: unknown;
  }[];
};
const CONTEXT = 2;
const MAX_LINES = 12;
const MAX_LINE = 300;

/**
 * Replaces each tool's own snippet with the same few lines read from the file,
 * so every tool's results look alike and match each other. Paths become
 * relative to the repository.
 */
export async function addExcerpts(sarif: Sarif, root: string) {
  const files = new Map<string, string[] | null>();
  async function lines(path: string) {
    if (!files.has(path)) {
      const file = join(root, path);
      const text = await lstat(file).then(
        (s) => (s.isFile() && s.size < 5_000_000 ? readFile(file, "utf8") : null),
        () => null,
      );
      files.set(path, text?.split(/\r?\n/) ?? null);
    }
    return files.get(path) ?? null;
  }
  for (const run of sarif.runs) {
    for (const result of run.results ?? []) {
      for (const { physicalLocation: at } of result.locations ?? []) {
        if (!at?.artifactLocation) continue;
        let uri = (at.artifactLocation.uri ?? "").replace(/^file:\/\//, "");
        try {
          uri = decodeURIComponent(uri);
        } catch {}
        const path = normalize(uri.startsWith(root + sep) ? uri.slice(root.length + 1) : uri);
        if (path.startsWith("..") || path.startsWith("/")) {
          delete at.artifactLocation.uri;
          continue;
        }
        at.artifactLocation = { uri: path };
        const region = at.region;
        const all = await lines(path);
        if (!region?.startLine || !all) continue;
        const start = Math.min(region.startLine, all.length);
        const end = Math.min(Math.max(region.endLine ?? start, start), start + MAX_LINES - 1, all.length);
        const cut = (from: number, to: number) => all.slice(from - 1, to).map((l) => l.slice(0, MAX_LINE)).join("\n");
        at.region = { startLine: start, endLine: end, snippet: { text: cut(start, end) } };
        const [from, to] = [Math.max(1, start - CONTEXT), Math.min(all.length, end + CONTEXT)];
        at.contextRegion = { startLine: from, endLine: to, snippet: { text: cut(from, to) } };
      }
    }
  }
}

/** The values Gitleaks found, longest first so one inside another is still removed whole. */
export function secretsIn(sarif: Sarif | null | undefined): string[] {
  const found = new Set<string>();
  for (const run of sarif?.runs ?? []) {
    for (const r of run.results ?? []) {
      for (const l of r.locations ?? []) {
        // Keys can cover many lines, and another tool may show only some of them.
        for (const line of (l.physicalLocation?.region?.snippet?.text ?? "").split(/\r?\n/)) {
          if (line.trim().length >= 6) found.add(line.trim());
        }
      }
    }
  }
  return [...found].sort((a, b) => b.length - a.length);
}

export const REDACTED = "[secret removed]";
export function redactAll<T>(value: T, secrets: string[]): T {
  if (!secrets.length) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return secrets.reduce((text, s) => text.replaceAll(s, REDACTED), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}
