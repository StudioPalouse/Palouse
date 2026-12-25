import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { redactAll } from "./excerpts.ts";
import { isTestPath } from "./uses.ts";

/**
 * The part of the code that the AI review reads. This machine has no network, so it only picks the files and
 * takes the secrets out. The Palouse server sends them on, and only when an admin turned the review on.
 */
export type Source = {
  files: {
    path: string;
    text: string;
    /** Only the start of it fits. */
    cut: boolean;
  }[];
  /** Files with code or settings that didn't fit. */
  left: string[];
  leftCount: number;
  /** For packages with known flaws: which of the app's own files import them. Null when that can't be told. */
  imports: { name: string; files: string[] | null }[];
};
export type SourceLimits = { total: number; file: number; doc: number };
export const SOURCE_LIMITS: SourceLimits = { total: 600_000, file: 60_000, doc: 20_000 };
const MAX_LEFT = 100;

const SKIP =
  /(^|\/)(node_modules|bower_components|vendor|dist|build|out|coverage|\.next|\.nuxt|\.svelte-kit|\.output|\.venv|venv|__pycache__|\.git)\//;
const GENERATED =
  /(\.min\.(js|css)|\.map|\.d\.ts|\.snap|\.bundle\.js|[-.]lock(\.json|\.ya?ml|b)?|(^|\/)(npm-shrinkwrap\.json|go\.sum))$/i;
const PRIVATE =
  /(\.(pem|key|p12|pfx|jks|keystore|kdbx)|(^|\/)(id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.npmrc|\.pypirc|credentials))$/i;
const ENV = /(^|\/)\.env(\.[^/]*)?$|\.env$|\.tfvars$/i;
const CODE =
  /\.([cm]?[jt]sx?|vue|svelte|astro|py|rb|php|go|rs|java|kt|kts|cs|cshtml|razor|scala|swift|ex|exs|sql|graphql|gql|prisma|html?|ejs|hbs|erb|twig|jinja2?|liquid|sh|rules)$/i;
const SETTINGS =
  /\.(json|ya?ml|toml|ini|conf|cfg|xml|tf|bicep|properties)$|(^|\/)(Dockerfile[^/]*|Procfile|Caddyfile|_headers|_redirects|\.replit|requirements[^/]*\.txt)$/i;
const DOCS =
  /(^|\/)((readme|security|todo|changelog|known[-_ ]?issues|roadmap)[^/]*|(docs?|adr)\/.*)\.(md|mdx|txt|rst)$/i;

/** Where requests come in, and where they're checked. Read first when not everything fits. */
const ENTRY =
  /(^|\/)(api|routes?|router|controllers?|handlers?|functions|server|middleware|webhooks?|actions|auth|pages\/api|views|graphql|rpc|jobs|workers?)(\/|\.|[-_])|(^|\/)(server|app|main|index|middleware|route|urls|views|program|startup)\.[a-z]+$/i;
const INPUT =
  /\b(req|request|ctx|c)\.(body|query|params|headers|json|form|files|args|GET|POST|param|cookies)\b|\b(app|router|api)\.(get|post|put|patch|delete|route|all)\s*\(|@(app|router|api|Get|Post|Put|Delete|Patch|RequestMapping)\b|\bformData\s*\(|searchParams|\[Http(Get|Post|Put|Delete|Patch)/;
const SINK =
  /\b(fetch|axios|requests|httpx|urlopen|got|exec|spawn|query|execute|raw|readFile|createReadStream|sendFile|writeFile|open|redirect|innerHTML|dangerouslySetInnerHTML|eval|csv)\b/;

function rank(path: string, text: string) {
  if (DOCS.test(path)) return 3;
  // Below the top folder, these are mostly data.
  if (SETTINGS.test(path)) return path.includes("/") && /\.(json|xml)$/i.test(path) ? 4 : 2;
  const points = (ENTRY.test(path) ? 1 : 0) + (INPUT.test(text) ? 2 : 0) + (SINK.test(text) ? 1 : 0);
  return points >= 3 ? 0 : points >= 1 ? 1 : 3;
}

/** The names of settings, without what they're set to. */
const settingNames = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=/.exec(l)?.[1])
    .map((name) => (name ? `${name}=[value removed]` : ""))
    .join("\n");

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MAX_FILE = 5_000_000;

export async function readSource(
  root: string,
  secrets: string[],
  packages: { name: string; path: string }[],
  limits = SOURCE_LIMITS,
): Promise<Source> {
  const all = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(root.length + 1))
    .filter((p) => !SKIP.test(p) && !GENERATED.test(p) && !PRIVATE.test(p))
    .filter((p) => ENV.test(p) || CODE.test(p) || SETTINGS.test(p) || DOCS.test(p))
    .sort();
  const npm = [...new Set(packages.filter((p) => /\.(json|ya?ml|lock)$/.test(p.path)).map((p) => p.name))];
  const wanted = npm.length
    ? new RegExp(
        `["'\`](${[...npm]
          .sort((a, b) => b.length - a.length)
          .map(literal)
          .join("|")})(?=["'\`/])`,
        "g",
      )
    : null;
  const importedBy = new Map<string, Set<string>>(npm.map((name) => [name, new Set()]));
  let sawAll = true;

  const picked: { path: string; text: string; cut: boolean; rank: number }[] = [];
  const left: string[] = [];
  let leftCount = 0;
  const leave = (path: string) => {
    leftCount++;
    if (left.length < MAX_LEFT) left.push(path);
  };
  // Sizes first, so a huge repo never sits in memory: only what may still fit in its group is kept.
  const held = [0, 0, 0, 0, 0];
  for (const path of all) {
    const file = join(root, path);
    const info = await lstat(file).catch(() => null);
    const isCode = CODE.test(path);
    if (!info?.isFile() || info.size > MAX_FILE) {
      if (isCode) sawAll = false;
      leave(path);
      continue;
    }
    const raw = await readFile(file, "utf8");
    if (raw.includes("\0")) continue;
    const test = isTestPath(path);
    if (isCode && !test && wanted) for (const m of raw.matchAll(wanted)) importedBy.get(m[1] ?? "")?.add(path);
    // Tests aren't part of the app, and there can be more of them than of everything else.
    if (test || !raw.trim()) continue;
    // Whole before it's cut, so no part of a secret is left.
    const text = ENV.test(path) ? settingNames(raw) : redactAll(raw, secrets);
    const max = DOCS.test(path) ? limits.doc : limits.file;
    const at = rank(path, text);
    const room = limits.total - held.slice(0, at + 1).reduce((a, b) => a + b, 0);
    const kept = text.length > max ? text.slice(0, text.lastIndexOf("\n", max) + 1 || max) : text;
    if (kept.length > room) {
      leave(path);
      continue;
    }
    held[at] = (held[at] ?? 0) + kept.length;
    picked.push({ path, text: kept, cut: kept.length < text.length, rank: at });
  }
  picked.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
  const files: Source["files"] = [];
  let size = 0;
  for (const { rank: _, ...f } of picked) {
    if (size + f.text.length > limits.total) leave(f.path);
    else {
      size += f.text.length;
      files.push(f);
    }
  }
  return {
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    left,
    leftCount,
    imports: [...new Set(packages.map((p) => p.name))].slice(0, 2_000).map((name) => {
      const found = importedBy.get(name);
      if (!found) return { name, files: null };
      return { name, files: found.size ? [...found].slice(0, 5) : sawAll ? [] : null };
    }),
  };
}
