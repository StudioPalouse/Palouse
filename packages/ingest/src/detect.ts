import { type BuilderTool, type Detected, type Found, webUrl } from "@palouse/schemas";
import { SYSTEMS } from "./systems.ts";

/**
 * Works out what an app is from a few of its files. Everything here treats the
 * repository as untrusted text: it's read, never run, and nothing it says
 * becomes evidence except file, package and setting names.
 */
export type RepoFacts = {
  repoName: string;
  repoDescription: string | null;
  homepage: string | null;
  /** The app's folder in the repository, or "" for all of it. */
  folder: string;
  /** Every file, with paths from the root of the repository. */
  files: { path: string; size: number }[];
  /** Contents of the files that filesToRead asked for. */
  contents: Map<string, string>;
  commits: { name: string; email: string; login: string | null; message: string }[];
};
/** Whoever made most of the recent commits, leaving out bots. */
export type Author = { name: string; email: string; commits: number; of: number };

const MAX_FILE = 200_000;
const MAX_FILES = 16;
const MAX_NAMES = 3_000;
const IGNORED = /(^|\/)(node_modules|vendor|dist|build|\.next|\.venv|venv|site-packages|fixtures|examples?|tests?)\//;
const MANIFEST = /(^|\/)(package\.json|pyproject\.toml|requirements[\w.-]*\.txt)$/;
/** Names only. A real .env is never read. */
const ENV_EXAMPLE = /(^|\/)\.env\.(example|sample|template)$/;

const inFolder = (folder: string, path: string) => !folder || path.startsWith(`${folder}/`);
const local = (folder: string, path: string) => (folder ? path.slice(folder.length + 1) : path);
const depth = (path: string) => path.split("/").length;

/** The few files worth reading, closest to the top of the app first. */
export function filesToRead(files: RepoFacts["files"], folder: string): string[] {
  const wanted = files
    .filter((f) => f.size > 0 && f.size <= MAX_FILE && inFolder(folder, f.path))
    .map((f) => ({ path: f.path, rel: local(folder, f.path) }))
    .filter(
      ({ rel }) =>
        /^(readme\.md|CNAME|public\/CNAME|fly\.toml)$/i.test(rel) ||
        ((MANIFEST.test(rel) || ENV_EXAMPLE.test(rel)) && !IGNORED.test(rel)),
    );
  wanted.sort((a, b) => depth(a.rel) - depth(b.rel) || (a.path < b.path ? -1 : 1));
  return wanted.slice(0, MAX_FILES).map((f) => f.path);
}

/** Plain, short, single-line text: what's left can't hide or reorder characters on screen. */
export const clean = (text: string, max: number) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();

/** Longer lines aren't requirements or settings, and could be written to make a pattern slow. */
const shortLines = (text: string) => text.split("\n").filter((line) => line.length <= 500);

function parseJson(text: string | undefined): Record<string, unknown> {
  try {
    const value = JSON.parse(text ?? "");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Package names in lower case, with the file each came from. */
function packagesIn(path: string, text: string): string[] {
  if (path.endsWith("package.json")) {
    const json = parseJson(text);
    return ["dependencies", "devDependencies", "optionalDependencies"].flatMap((key) => {
      const deps = json[key];
      return deps && typeof deps === "object" ? Object.keys(deps) : [];
    });
  }
  const pypi = (name: string) => name.toLowerCase().replace(/[._]+/g, "-");
  if (path.endsWith(".txt")) {
    return shortLines(text)
      .flatMap((line) => line.match(/^\s*([A-Za-z0-9][\w.-]*)/)?.[1] ?? [])
      .map(pypi);
  }
  // pyproject.toml: quoted requirements in [project], and `name = "version"` lines under Poetry.
  const names: string[] = [];
  let section = "";
  for (const line of shortLines(text)) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/)?.[1];
    if (header) section = header;
    else if (/^tool\.poetry\..*dependencies$/.test(section)) {
      const name = line.match(/^\s*"?([A-Za-z0-9][\w.-]*)"?\s*=/)?.[1];
      if (name) names.push(name);
    } else if (/^(project|project\.optional-dependencies|dependency-groups)$/.test(section)) {
      if (/^\s*(name|description|version|readme|license|requires-python|keywords|authors|classifiers)\s*=/.test(line)) {
        continue;
      }
      for (const [, name] of line.matchAll(/["']([A-Za-z0-9][\w.-]*)(?=[^"']*["'])/g)) if (name) names.push(name);
    }
  }
  return names.map(pypi);
}

const matches = (pattern: string, name: string) =>
  pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

type Evidence = {
  packages: { name: string; path: string }[];
  settings: { name: string; path: string }[];
  rel: Set<string>;
};

function detectSystems(e: Evidence) {
  return SYSTEMS.flatMap((system) => {
    const evidence = [
      ...(system.files ?? []).filter((f) => e.rel.has(f)),
      ...e.packages
        .filter((p) => system.packages?.some((pattern) => matches(pattern, p.name)))
        .map((p) => `${p.name} in ${p.path}`),
      ...e.settings
        .filter((s) => system.env?.some((word) => `_${s.name}_`.includes(`_${word}_`)))
        .map((s) => `${s.name} in ${s.path}`),
    ];
    return evidence.length ? [{ name: system.name, evidence: [...new Set(evidence)].slice(0, 4) }] : [];
  });
}

/** Hosted builders come first: people often carry on in Cursor or Claude Code with an app that started in one. */
const BUILDERS: { tool: BuilderTool; files?: RegExp; package?: string; readme?: RegExp; commit?: RegExp }[] = [
  { tool: "power-apps", files: /^(power\.config\.json|.*\.msapp|(.*\/)?CanvasManifest\.json)$/ },
  { tool: "servicenow", files: /^now\.config\.json$/ },
  {
    tool: "lovable",
    files: /^\.lovable\//,
    package: "lovable-tagger",
    readme: /lovable\.dev/i,
    commit: /^(lovable|gpt-engineer-app)/i,
  },
  { tool: "replit", files: /^(\.replit|replit\.nix|replit\.md)$/, package: "@replit/*", commit: /^replit/i },
  { tool: "v0", readme: /\bv0\.(dev|app)\b/i, commit: /^v0(\[bot\]|$)/i },
  { tool: "bolt", files: /^\.bolt\//, commit: /^bolt-new-by-stackblitz/i },
  { tool: "cursor", files: /^(\.cursor\/.*|\.cursorrules)$/, commit: /^cursor ?agent/i },
  { tool: "claude-code", files: /^(CLAUDE\.md|\.claude\/.*)$/, commit: /^claude\b/i },
  { tool: "codex", files: /^\.codex\//, commit: /^(codex|chatgpt-codex)/i },
];

function detectBuilder(facts: RepoFacts, e: Evidence, readme: string): Found<BuilderTool> {
  const authors = facts.commits.map((c) => [
    c.name,
    c.login ?? "",
    ...[...c.message.matchAll(/^co-authored-by:\s*([^<\n]{1,80})/gim)].map((m) => (m[1] ?? "").trim()),
  ]);
  for (const b of BUILDERS) {
    const file = b.files && [...e.rel].find((p) => b.files?.test(p));
    const pkg = b.package && e.packages.find((p) => matches(b.package ?? "", p.name));
    const by = authors.filter((names) => names.some((name) => b.commit?.test(name))).length;
    // One or two commits out of a hundred don't make it the tool the app was built with.
    const commits = by / authors.length >= 0.1 ? by : 0;
    const evidence = [
      ...(file ? [clean(file, 120)] : []),
      ...(pkg ? [`${pkg.name} in ${pkg.path}`] : []),
      ...(b.readme?.test(readme) ? ["a link in the README"] : []),
      ...(commits ? [`${commits} of the last ${authors.length} commits`] : []),
    ];
    if (evidence.length) return { value: b.tool, evidence };
  }
  return { value: "unknown", evidence: [] };
}

const BOILERPLATE =
  /welcome to your|bootstrapped with|this template|getting started|this project was|project info|starter|automatically synced|^usage:/i;

/** The first real sentence or two of a README. */
function readmeSummary(readme: string) {
  const paragraphs = readme
    .slice(0, 8_000)
    // Comments, including one that never ends.
    .split("<!--")
    .map((part, i) => (i === 0 ? part : (part.split("-->", 2)[1] ?? "")))
    .join("")
    .replace(/^(```|~~~)[\s\S]*?^\1/gm, "")
    .split(/\n\s*\n/);
  for (const raw of paragraphs) {
    if (/^\s*([#>|<*+-]|\d+\.|\[!|!\[)/.test(raw)) continue;
    const text = clean(raw.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, ""), 500);
    if (text.length >= 20 && !BOILERPLATE.test(text))
      return text.length > 240 ? `${text.slice(0, 237).trim()}...` : text;
  }
  return "";
}

function detectUrl(facts: RepoFacts, read: (rel: string) => string | undefined): Found<string> | null {
  const cname = read("CNAME") ?? read("public/CNAME");
  const fly = read("fly.toml")?.match(/^app\s*=\s*["']([a-z0-9-]{1,63})["']/m)?.[1];
  // The website on the repository is about all of it, so it only counts when the app is all of it.
  const candidates: [string | null | undefined, string][] = [
    [facts.folder ? null : facts.homepage, "the website set on GitHub"],
    [cname && `https://${cname.trim()}`, "CNAME"],
    [fly && `https://${fly}.fly.dev`, "the app name in fly.toml"],
  ];
  for (const [candidate, evidence] of candidates) {
    if (!candidate) continue;
    const url = webUrl.safeParse(candidate.includes("://") ? candidate : `https://${candidate}`);
    if (url.success && !/^(www\.)?(github|npmjs)\.com$/.test(new URL(url.data).hostname)) {
      return { value: url.data, evidence: [evidence] };
    }
  }
  return null;
}

const BOT =
  /\[bot\]|\bbot\b|noreply@(anthropic|openai|cursor)|^(github|web-flow|lovable|replit agent|cursor agent|claude|v0|codex)$/i;

export function mainAuthor(commits: RepoFacts["commits"]): Author | null {
  const people = new Map<string, { name: string; email: string; commits: number }>();
  for (const c of commits) {
    if ([c.name, c.email, c.login ?? ""].some((v) => BOT.test(v))) continue;
    const key = c.login ?? c.email.toLowerCase();
    const seen = people.get(key);
    if (seen) seen.commits++;
    else people.set(key, { name: clean(c.name, 120), email: c.email.trim().toLowerCase(), commits: 1 });
  }
  const [top] = [...people.values()].filter((p) => p.name).sort((a, b) => b.commits - a.commits);
  return top ? { ...top, of: commits.length } : null;
}

const humanize = (name: string) => {
  const words = clean(name.replace(/[-_]+/g, " "), 120);
  return words && words === words.toLowerCase() ? words.charAt(0).toUpperCase() + words.slice(1) : words;
};

/** A folder called "web" says nothing alone, so it keeps the repository's name too. */
function appName({ repoName, folder }: RepoFacts) {
  const last = folder.split("/").at(-1);
  if (!last) return repoName;
  return /^(web|www|app|site|frontend|client|server|backend|api|src|main)$/i.test(last) ? `${repoName} ${last}` : last;
}

export function detect(facts: RepoFacts): Detected {
  const { folder, contents } = facts;
  const read = (rel: string) => contents.get(folder ? `${folder}/${rel}` : rel);
  const readmePath = [...contents.keys()].find((p) => /^readme\.md$/i.test(local(folder, p)));
  const readme = (readmePath && contents.get(readmePath)) || "";
  const e: Evidence = {
    packages: [],
    settings: [],
    rel: new Set(facts.files.filter((f) => inFolder(folder, f.path)).map((f) => local(folder, f.path))),
  };
  for (const [path, text] of contents) {
    const shown = clean(path, 120);
    if (MANIFEST.test(path)) {
      for (const name of new Set(packagesIn(path, text))) {
        if (e.packages.length >= MAX_NAMES) break;
        // npm names can't hold hidden characters or spaces, so anything that does isn't a package.
        if (name.length <= 100 && name === clean(name, 100)) e.packages.push({ name, path: shown });
      }
    } else if (ENV_EXAMPLE.test(path)) {
      for (const line of shortLines(text)) {
        const name = line.match(/^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]{1,79})\s*=/)?.[1];
        if (name && e.settings.length < MAX_NAMES) e.settings.push({ name, path: shown });
      }
    }
  }
  const packageDescription = parseJson(read("package.json")).description;
  const described = [folder ? "" : facts.repoDescription, packageDescription]
    .map((d) => (typeof d === "string" ? clean(d, 500) : ""))
    .find((d) => d && !BOILERPLATE.test(d));
  return {
    name: humanize(appName(facts)),
    description: described ?? readmeSummary(readme),
    builder: detectBuilder(facts, e, readme),
    deployedUrl: detectUrl(facts, read),
    systems: detectSystems(e),
  };
}
