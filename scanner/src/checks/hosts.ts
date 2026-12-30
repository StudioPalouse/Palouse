import type { Project } from "./code.ts";

/** What vercel.json, netlify.toml and _headers files say about the headers an app sends. */
export type HostHeader = { name: string; value: string; line: number };
export type HostRule = {
  path: string;
  host: "vercel" | "netlify" | "headers";
  /** The addresses it's for: "/api/(.*)". Null when it doesn't say. */
  source: string | null;
  headers: HostHeader[];
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const listOf = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
const textOr = <T>(v: unknown, or: T) => (typeof v === "string" ? v : or);

function fromVercel(path: string, text: string): HostRule[] {
  const file: unknown = JSON.parse(text);
  if (!isObject(file)) return [];
  // JSON doesn't say where anything was, so this goes through the lines in the same order.
  const lines = text.split("\n");
  let at = 0;
  const lineOf = (name: string) => {
    const found = lines.findIndex((l, i) => i >= at && l.includes(JSON.stringify(name)));
    if (found >= 0) at = found;
    return at + 1;
  };
  const rule = (source: unknown, headers: [string, string][]): HostRule => ({
    path,
    host: "vercel",
    source: textOr(source, null),
    headers: headers.map(([name, value]) => ({ name: name.toLowerCase(), value, line: lineOf(name) })),
  });
  const current = () =>
    listOf(file.headers).map((r) =>
      rule(
        r.source,
        listOf(r.headers).map((h) => [textOr(h.key, ""), textOr(h.value, "")]),
      ),
    );
  // The older way.
  const older = () =>
    listOf(file.routes).map((r) =>
      rule(r.src, isObject(r.headers) ? Object.entries(r.headers).map(([k, v]) => [k, textOr(v, "")]) : []),
    );
  return Object.keys(file).indexOf("routes") < Object.keys(file).indexOf("headers")
    ? [...older(), ...current()]
    : [...current(), ...older()];
}

const PAIR = /(?:"([\w-]{1,100})"|([\w-]{1,100}))\s{0,20}=\s{0,20}(?:"([^"]{0,2000})"|'([^']{0,2000})')/g;
/** Only the parts of netlify.toml that set headers. */
function fromNetlify(path: string, text: string): HostRule[] {
  const rules: HostRule[] = [];
  let inside = false;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      if (/^\[\[\s*headers\s*\]\]/.test(line)) rules.push({ path, host: "netlify", source: null, headers: [] });
      inside = /^\[\[?\s*headers(\s*\.\s*values)?\s*\]/.test(line);
      continue;
    }
    const rule = rules.at(-1);
    if (!inside || !rule) continue;
    const from = /^for\s*=\s*["']([^"']+)["']/.exec(line)?.[1];
    if (from) rule.source = from;
    else
      for (const [, quoted, plain, a, b] of line.slice(0, 5_000).matchAll(PAIR))
        rule.headers.push({ name: (quoted ?? plain ?? "").toLowerCase(), value: a ?? b ?? "", line: i + 1 });
  }
  return rules;
}

/** An address at the start of a line, then its headers, each further in. */
function fromHeaders(path: string, text: string): HostRule[] {
  const rules: HostRule[] = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\S/.test(line)) rules.push({ path, host: "headers", source: line.trim(), headers: [] });
    else {
      const at = line.indexOf(":");
      const name = line.slice(0, at).trim().toLowerCase();
      if (at > 0) rules.at(-1)?.headers.push({ name, value: line.slice(at + 1).trim(), line: i + 1 });
    }
  }
  return rules;
}

export function hostRules(project: Project): { rules: HostRule[]; unread: string[] } {
  const rules: HostRule[] = [];
  const unread: string[] = [];
  for (const [path, text] of project.hosts) {
    try {
      if (path.endsWith("vercel.json")) rules.push(...fromVercel(path, text));
      else if (path.endsWith("netlify.toml")) rules.push(...fromNetlify(path, text));
      else if (path.endsWith("_headers")) rules.push(...fromHeaders(path, text));
    } catch {
      unread.push(path);
    }
  }
  return { rules, unread };
}
