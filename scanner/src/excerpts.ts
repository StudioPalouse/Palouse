import { lstat, readFile } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";

type Region = { startLine?: number; endLine?: number; snippet?: { text?: string } };
type Physical = { artifactLocation?: { uri?: string }; region?: Region; contextRegion?: Region };
export type SarifRule = {
  id?: string;
  shortDescription?: { text?: string };
  helpUri?: string;
  defaultConfiguration?: { level?: string };
  deprecatedIds?: string[];
  properties?: { "security-severity"?: string; tags?: string[]; title?: string; category?: string };
};
export type SarifResult = {
  ruleId?: string;
  level?: string;
  message?: { text?: string };
  locations?: { physicalLocation?: Physical }[];
  /** Only from our own checks, where one rule can be sure in one place and not in another. */
  properties?: { confidence?: string; severity?: string; check?: number; name?: string | null };
};
export type Sarif = {
  version: string;
  runs: {
    tool?: { driver?: { rules?: SarifRule[] } };
    results?: SarifResult[] | null;
    invocations?: { toolConfigurationNotifications?: { level?: string }[] }[];
    [key: string]: unknown;
  }[];
};
const CONTEXT = 2;
const MAX_LINES = 12;
const MAX_LINE = 300;

const isSettingsFile = (path: string) => /(^|\/)\.env(\.[^/]*)?$/.test(path);
const HIDDEN = "[value hidden]";
/**
 * A line of a settings file without what it sets. The lines around a problem can hold a password that nothing
 * recognized. A line that sets nothing may be the middle of a long value.
 */
export const withoutValue = (line: string) => {
  const name = /^\s{0,20}#?\s{0,20}(?:export\s{1,5})?[A-Za-z_][\w.-]{0,99}\s{0,5}=/.exec(line)?.[0];
  if (name) return line.length > name.length ? `${name}${HIDDEN}` : line;
  return !line.trim() || /^\s{0,20}#/.test(line) ? line : HIDDEN;
};

/**
 * Replaces each tool's own snippet with the same few lines read from the file,
 * so every tool's results look alike and match each other. Paths become
 * relative to the repository.
 */
export async function addExcerpts(sarif: Sarif, root: string, secrets: string[] = []) {
  const files = new Map<string, string[] | null>();
  async function lines(path: string) {
    if (!files.has(path)) {
      const file = join(root, path);
      const text = await lstat(file).then(
        (s) => (s.isFile() && s.size < 5_000_000 ? readFile(file, "utf8") : null),
        () => null,
      );
      // Before lines are cut short, so that no part of a secret is left. A secret never spans lines here.
      const clean = text === null ? null : redactAll(text, secrets).split(/\r?\n/);
      files.set(path, clean && (isSettingsFile(path) ? clean.map(withoutValue) : clean));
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
        const cut = (from: number, to: number) =>
          all
            .slice(from - 1, to)
            .map((l) => l.slice(0, MAX_LINE))
            .join("\n");
        at.region = { startLine: start, endLine: end, snippet: { text: cut(start, end) } };
        const [from, to] = [Math.max(1, start - CONTEXT), Math.min(all.length, end + CONTEXT)];
        at.contextRegion = { startLine: from, endLine: to, snippet: { text: cut(from, to) } };
      }
    }
  }
}

/** Supabase's anon and publishable keys are made to be sent to browsers, so finding one isn't a leak. */
function isPublicKey(text: string) {
  if (/\bsb_publishable_[\w-]+/.test(text)) return !/\bsb_secret_/.test(text);
  const payloads = [...text.matchAll(/\beyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g)].map((m) => {
    try {
      return JSON.parse(Buffer.from(m[1] ?? "", "base64url").toString()) as { iss?: string; role?: string };
    } catch {
      return null;
    }
  });
  return payloads.length > 0 && payloads.every((p) => p?.iss === "supabase" && p.role === "anon");
}
export function dropPublicKeys(sarif: Sarif) {
  for (const run of sarif.runs) {
    run.results = (run.results ?? []).filter(
      (r) =>
        !["jwt", "generic-api-key"].includes(r.ruleId ?? "") ||
        !isPublicKey(r.locations?.[0]?.physicalLocation?.region?.snippet?.text ?? ""),
    );
  }
}

/**
 * A Firebase web key only says which project an app belongs to, and every Firebase app sends it to browsers.
 * It looks like any other Google key, so the settings around it have to say what it is.
 */
export async function dropWebKeys(sarif: Sarif, root: string) {
  const at = (r: SarifResult) => r.locations?.[0]?.physicalLocation;
  const keyOf = (r: SarifResult) => /\bAIza[\w-]{35}/.exec(at(r)?.region?.snippet?.text ?? "")?.[0];
  const open = new Set<string>();
  const mine = (r: SarifResult) => ["gcp-api-key", "generic-api-key"].includes(r.ruleId ?? "");
  for (const run of sarif.runs) {
    for (const r of run.results ?? []) {
      const key = mine(r) && keyOf(r);
      const path = resolve(root, (at(r)?.artifactLocation?.uri ?? "").replace(/^file:\/\//, ""));
      if (!key || open.has(key) || !path.startsWith(root + sep)) continue;
      const info = await lstat(path).catch(() => null);
      if (!info?.isFile() || info.size > 5_000_000) continue;
      const text = await readFile(path, "utf8");
      const place = text.indexOf(key);
      const around = text.slice(Math.max(0, place - 1_000), place + 1_000);
      if (place >= 0 && /authDomain|messagingSenderId|AUTH_DOMAIN|MESSAGING_SENDER_ID|firebaseapp\.com/.test(around))
        open.add(key);
    }
  }
  for (const run of sarif.runs) run.results = (run.results ?? []).filter((r) => !mine(r) || !open.has(keyOf(r) ?? ""));
}

const linesOf = (value: string) => value.split(/\r?\n/).flatMap((l) => (l.trim().length >= 6 ? [l.trim()] : []));
/** Leaves out what our own check already says more about: the same key, in the same file. */
export function dropSaid(sarif: Sarif, root: string, values: { path: string; value: string; said: boolean }[]) {
  const said = values.filter((v) => v.said);
  for (const run of sarif.runs) {
    run.results = (run.results ?? []).filter((r) => {
      const at = r.locations?.[0]?.physicalLocation;
      const uri = (at?.artifactLocation?.uri ?? "").replace(/^file:\/\//, "");
      const path = uri.startsWith(root + sep) ? uri.slice(root.length + 1) : uri;
      const text = at?.region?.snippet?.text ?? "";
      const found = linesOf(text);
      return !said.some(
        (v) =>
          v.path === path && (text.includes(v.value) || (found.length > 0 && found.every((l) => v.value.includes(l)))),
      );
    });
  }
}

/** The values Gitleaks and our own check found, longest first so one inside another is still removed whole. */
export function secretsIn(sarif: Sarif | null | undefined, more: string[] = []): string[] {
  const found = new Set<string>(more.flatMap(linesOf));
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

const MAX_RESULTS = 1_000;
const cut = (s: string | undefined, max: number) => (typeof s === "string" ? s.slice(0, max) : undefined);
/** Titles and categories of our own rules, which Opengrep leaves out. The key is the rule's id. */
export type RuleNames = Map<string, { title: string; category: string }>;

/** Keeps only what Palouse reads. Tools repeat long help texts that a small server shouldn't have to hold. */
export function compact(sarif: Sarif, names: RuleNames): { sarif: Sarif; truncated: boolean } {
  let left = MAX_RESULTS;
  let truncated = false;
  const runs = sarif.runs.map((run) => {
    const all = run.results ?? [];
    const kept = all.slice(0, left);
    truncated ||= kept.length < all.length;
    left -= kept.length;
    const used = new Set(kept.map((r) => r.ruleId));
    const rules = (run.tool?.driver?.rules ?? []).flatMap((r): SarifRule[] => {
      if (!r.id || !used.has(r.id)) return [];
      const { tags = [], ...p } = r.properties ?? {};
      return [
        {
          id: r.id,
          shortDescription: { text: cut(r.shortDescription?.text, 300) ?? "" },
          ...(r.helpUri ? { helpUri: cut(r.helpUri, 500) ?? "" } : {}),
          ...(r.defaultConfiguration?.level ? { defaultConfiguration: { level: r.defaultConfiguration.level } } : {}),
          deprecatedIds: (r.deprecatedIds ?? []).slice(0, 20),
          properties: {
            ...(p["security-severity"] ? { "security-severity": p["security-severity"] } : {}),
            tags: tags.slice(0, 20),
            ...names.get(r.id.split(".").at(-1) ?? ""),
          },
        },
      ];
    });
    const results = kept.map((r) => {
      const at = r.locations?.[0]?.physicalLocation;
      return {
        ruleId: r.ruleId ?? "",
        ...(r.level ? { level: r.level } : {}),
        message: { text: cut(r.message?.text, 2_000) ?? "" },
        ...(r.properties?.confidence
          ? {
              properties: {
                confidence: r.properties.confidence,
                severity: r.properties.severity,
                // Our own, for a check from the organization's policies.
                ...(r.properties.check === undefined ? {} : { check: r.properties.check, name: r.properties.name }),
              },
            }
          : {}),
        locations: at ? [{ physicalLocation: at }] : [],
      };
    });
    return { tool: { driver: { rules } }, results };
  });
  return { sarif: { version: "2.1.0", runs }, truncated };
}

/** Our rules keep their details on one line, so this doesn't need a YAML reader. */
export function readNames(yaml: string): RuleNames {
  const names: RuleNames = new Map();
  for (const part of yaml.split(/^ {2}- id: /m).slice(1)) {
    const meta = /^ {4}metadata: \{ title: (.+?), category: (\w+),/m.exec(part);
    if (meta?.[1] && meta[2]) names.set(part.split("\n")[0]?.trim() ?? "", { title: meta[1], category: meta[2] });
  }
  return names;
}
