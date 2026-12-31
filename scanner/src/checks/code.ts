import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SyntaxNode, Tree } from "@lezer/common";
import { parser as javascript } from "@lezer/javascript";
import { parser as python } from "@lezer/python";
import { isDevList, isTestPath } from "../uses.ts";

/**
 * Reads the app's code as syntax trees, for checks that have to look at more than one file. The parser takes
 * text and gives back a tree: nothing is resolved, installed or run, and code it can't make sense of is marked.
 */
export type Lang = "js" | "py";
export type Code = {
  path: string;
  text: string;
  lang: Lang;
  tree: Tree;
  /** Where each line starts. */
  lines: number[];
};
export type Place = { file: Code; node: SyntaxNode };

const typescript = javascript.configure({ dialect: "ts" });
const typescriptJsx = javascript.configure({ dialect: "ts jsx" });
const plain = javascript.configure({ dialect: "jsx" });
const parserFor = (path: string) =>
  path.endsWith(".py") ? python : /\.[cm]?ts$/.test(path) ? typescript : path.endsWith(".tsx") ? typescriptJsx : plain;

function startsOf(text: string) {
  const lines = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
  return lines;
}
export function parse(path: string, text: string): Code {
  const lines = startsOf(text);
  const lang = path.endsWith(".py") ? "py" : "js";
  const blank = (_: string, start: string, type: string, end = "") => `${start}${" ".repeat(type.length)}${end}`;
  // The grammar doesn't know "catch (e: any)" or "(x): x is string". Spaces in their place keep every position the same.
  const known =
    lang === "js"
      ? text
          .replace(/(\bcatch\s{0,3}\(\s{0,3}\w{1,80})(\s{0,3}:\s{0,3}(?:any|unknown)\s{0,3})(\))/g, blank)
          .replace(/(\)\s{0,3}:\s{0,3})(\w{1,80}\s{1,3}is\s{1,3})(?=[\w"'{[(])/g, (_, a: string, b: string) =>
            blank(_, a, b),
          )
      : text;
  return { path, text, lang, tree: parserFor(path).parse(known), lines };
}

/** The scripts of a page or a component, each where it was, with spaces in place of everything else. */
export function parsePage(path: string, text: string): Code {
  const keep: [number, number][] = [];
  const front = path.endsWith(".astro") && /^\s{0,20}---\r?\n/.exec(text);
  let at = 0;
  if (front) {
    const end = text.indexOf("\n---", front[0].length - 1);
    at = end < 0 ? text.length : end + 4;
    keep.push([front[0].length, end < 0 ? text.length : end]);
  }
  const find = (tag: RegExp, start: number) => {
    tag.lastIndex = start;
    return tag.exec(text)?.index ?? -1;
  };
  const [opens, closes] = [/<script/gi, /<\/script/gi];
  for (;;) {
    const open = find(opens, at);
    const from = open < 0 ? -1 : text.indexOf(">", open) + 1;
    const to = from > 0 ? find(closes, from) : -1;
    if (to < 0) break;
    keep.push([from, to]);
    at = to;
  }
  let code = "";
  const blank = (s: string) => s.replace(/[^\r\n]/g, " ");
  for (const [from, to] of keep) code += `${blank(text.slice(code.length, from))}${text.slice(from, to)}`;
  return { ...parse(`${path}.ts`, code + blank(text.slice(code.length))), path, text };
}

export const textOf = ({ file, node }: Place) => file.text.slice(node.from, node.to);
export function lineOf(file: Code, at: number) {
  let [low, high] = [0, file.lines.length - 1];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((file.lines[middle] ?? 0) <= at) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}
export function childrenOf(node: SyntaxNode): SyntaxNode[] {
  const all: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) all.push(c);
  return all;
}
/** Every node in it, itself first. Return false to stay out of one. This doesn't call itself, so depth can't break it. */
export function walk(node: SyntaxNode, visit: (n: SyntaxNode) => boolean | undefined) {
  node.cursor().iterate((ref) => {
    if (COMMENTS.has(ref.name)) return false;
    return visit(ref.node) !== false;
  });
}
const COMMENTS = new Set(["LineComment", "BlockComment", "Comment", "Hashbang"]);
const SYNTAX = new Set(["(", ")", "[", "]", "{", "}", ",", ":", ";", "⚠", ...COMMENTS]);
/** What's between the brackets of a call or a list, without the punctuation. */
export const itemsOf = (list: SyntaxNode | null) => (list ? childrenOf(list).filter((c) => !SYNTAX.has(c.name)) : []);

/** The text of a string, when it's a plain one. */
export function stringOf(at: Place): string | null {
  const text = textOf(at);
  if (at.node.name === "String") return text.replace(/^[a-zA-Z]{0,2}("""|'''|["'])/, "").replace(/("""|'''|["'])$/, "");
  if (at.node.name === "TemplateString" && !at.node.firstChild) return text.slice(1, -1);
  return null;
}

/** Ordinary code that the grammar trips over without losing its place: a bare yield, and comments in JSX. */
const HARMLESS = new Set(["YieldStatement", "YieldExpression", "JSXEscape", "MemberExpression", "ExpressionStatement"]);
/** Whether the parser had to skip something inside. */
export function isBroken(file: Code): boolean {
  let broken = false;
  file.tree.iterate({
    enter: (n) => {
      broken ||= n.type.isError && !(n.to - n.from <= 1 && HARMLESS.has(n.node.parent?.name ?? ""));
      return !broken;
    },
  });
  return broken;
}

const SOURCE = /\.([cm]?[jt]sx?|py)$/;
/** Database rules, which are read as they are. */
const TEXTS =
  /(^|\/)supabase\/((migrations|schemas)\/.*\.sql|schema\.sql|config\.toml)$|(^|\/)firebase\.json$|\.rules$|rules[^/]*\.json$/;
/** Where a host or a web server is told which headers to send. Some of these are only searched for names. */
const HOSTS =
  /(^|\/)(vercel\.json|netlify\.toml|_headers|staticwebapp\.config\.json|Caddyfile|\.htaccess|nginx[^/]*\.conf|default\.conf(\.template)?)$/;
const OTHERS =
  /(^|\/)(node_modules|bower_components|vendor|dist|build|out|coverage|\.next|\.nuxt|\.output|\.vercel|\.venv|venv|site-packages|__pycache__|\.git)\/|(^|\/)\.[^/]+\//;
const SKIP = /(^|\/)(public|static|assets)\/.*\.[cm]?js$|\.min\.[cm]?js$|\.d\.[cm]?ts$/;
/** Pages, components and scripts that are sent as they are. Only the check for keys in the browser reads these. */
const PAGES = /\.(html|vue|svelte|astro)$|(^|\/)(public|static)\/.*\.[cm]?js$/;
const SETTINGS = /(^|\/)\.env(\.[^/]+)?$/;
/** Large data files are never a service account. */
const MAX_DATA = 100_000;
const DOCKER = /(^|\/)((Docker|Container)file(\.(?!dockerignore$)[^/]+)?|[^/]+\.dockerfile)$/i;
/** Code in languages that nothing here reads. */
const OTHER_CODE =
  /\.(go|rb|java|kts?|scala|cs|fs|vb|php|rs|swift|mm?|c|cc|cpp|h|hpp|dart|exs?|erl|clj|lua|pl|r|jl|groovy)$/i;
/** Python lists of packages. */
const LISTS = /(^|\/)(requirements[\w.-]*\.txt|pyproject\.toml)$/;
const isManifest = (path: string) => /(^|\/)package\.json$/.test(path);
/** Nobody writes a file this long by hand. */
const MAX_FILE = 1_000_000;
/** A dump of a database can be longer. */
const MAX_TEXT = 5_000_000;
const MAX_TOTAL = 60_000_000;

const KINDS = ["ts", "tsx", "js", "jsx", "mts", "mjs", "cts", "cjs"];
const endings = (base: string) => {
  const stem = base.replace(/\.[cm]?jsx?$/, "");
  return [base, ...KINDS.map((k) => `${stem}.${k}`), ...KINDS.map((k) => `${base}/index.${k}`)];
};

/** The app's own code, and enough about its folders to follow imports the way they're usually set up. */
export class Project {
  readonly files = new Map<string, Code>();
  /** Files that weren't read, or not completely. */
  readonly unread = new Set<string>();
  readonly packages = new Map<string, string>();
  readonly texts = new Map<string, string>();
  /** Settings for a host or a web server that can add headers. */
  readonly hosts = new Map<string, string>();
  readonly pages = new Map<string, Code>();
  /** JSON files with a private key in them. */
  readonly data = new Map<string, string>();
  readonly settings = new Map<string, string>();
  readonly lists = new Map<string, string>();
  readonly dockerfiles = new Map<string, string>();
  /** Code in other languages, when someone asked for it. */
  readonly others = new Map<string, string>();
  /** The packages that each package.json lists, by its folder. */
  readonly manifests = new Map<string, Set<string>>();

  add(path: string, text: string) {
    if (OTHER_CODE.test(path)) {
      this.others.set(path, text);
      return;
    }
    if (isManifest(path)) {
      const folder = path.slice(0, -"package.json".length);
      try {
        const { name, ...rest } = JSON.parse(text) as Record<string, unknown>;
        if (typeof name === "string") this.packages.set(name, folder);
        const lists = [rest.dependencies, rest.devDependencies, rest.peerDependencies, rest.optionalDependencies];
        this.manifests.set(folder, new Set(lists.flatMap((l) => (l && typeof l === "object" ? Object.keys(l) : []))));
      } catch {}
      return;
    }
    if (SETTINGS.test(path)) {
      this.settings.set(path, text);
      return;
    }
    if (DOCKER.test(path)) {
      this.dockerfiles.set(path, text);
      return;
    }
    if (LISTS.test(path)) {
      if (!isDevList(path)) this.lists.set(path, text);
      return;
    }
    if (PAGES.test(path)) {
      // A script that's sent as it is has nothing to follow, and can be too long to parse.
      const page = /js$/.test(path) ? { ...parse(path, ""), text, lines: startsOf(text) } : parsePage(path, text);
      this.pages.set(path, page);
      return;
    }
    if (path.endsWith(".json") && text.includes("-----BEGIN ")) this.data.set(path, text);
    if (TEXTS.test(path)) {
      this.texts.set(path, text);
      return;
    }
    if (HOSTS.test(path)) {
      this.hosts.set(path, text);
      return;
    }
    if (path.endsWith(".json")) return;
    try {
      this.files.set(path, parse(path, text));
    } catch {
      this.unread.add(path);
    }
  }

  static async read(folder: string, { others = false } = {}): Promise<Project> {
    const root = resolve(folder);
    const project = new Project();
    const all = (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name).slice(root.length + 1))
      .filter((p) => !OTHERS.test(p) && !isTestPath(p))
      .sort();
    const isCode = (p: string) => (SOURCE.test(p) || TEXTS.test(p) || HOSTS.test(p) || isManifest(p)) && !SKIP.test(p);
    const isMore = (p: string) =>
      !isCode(p) && (PAGES.test(p) || SETTINGS.test(p) || LISTS.test(p) || DOCKER.test(p) || p.endsWith(".json"));
    const more = [...all.filter(isMore), ...(others ? all.filter((p) => OTHER_CODE.test(p)) : [])];
    let total = 0;
    // The rest comes last, so a folder full of pages never takes the room of the app's own code.
    for (const path of [...all.filter(isCode), ...more]) {
      const file = join(root, path);
      const info = await lstat(file).catch(() => null);
      if (!isCode(path) && path.endsWith(".json") && (info?.size ?? 0) > MAX_DATA) continue;
      const most = TEXTS.test(path) || (PAGES.test(path) && path.endsWith("js")) ? MAX_TEXT : MAX_FILE;
      if (!info?.isFile() || info.size > most || total + info.size > MAX_TOTAL) {
        project.unread.add(path);
        continue;
      }
      total += info.size;
      project.add(path, await readFile(file, "utf8"));
    }
    return project;
  }

  private first(paths: string[]): Code | null {
    for (const p of paths) {
      const file = this.files.get(p) ?? this.pages.get(p);
      if (file) return file;
    }
    return null;
  }

  /** The script a page asks for. "/src/main.tsx" starts at the page's folder. */
  find(folder: string, address: string): Code | null {
    return this.first(endings(normal([...folder.split("/"), ...address.split("/")])));
  }
  /** Where an imported data file is, when it's one that we kept. */
  dataFile(from: Code, name: string): string | null {
    const folder = from.path.split("/").slice(0, -1);
    const short = /^(?:@|~)\/(.+)$/.exec(name)?.[1];
    const paths = short
      ? folder.flatMap((_, i) => [folder.slice(0, i), [...folder.slice(0, i), "src"]]).map((f) => normal([...f, short]))
      : [normal([...folder, ...name.split("/")])];
    return paths.find((p) => this.data.has(p)) ?? null;
  }

  /** The app's own file behind an import, or null when it comes from a package. */
  script(from: Code, name: string): Code | null {
    const folder = from.path.split("/").slice(0, -1);
    if (name.startsWith(".")) return this.first(endings(normal([...folder, ...name.split("/")])));
    // "@/lib/auth" and "~/lib/auth" start at the app's folder, or at src in it.
    const short = /^(?:@|~|#|\$lib)\/(.+)$/.exec(name)?.[1];
    if (short) {
      for (let up = folder.length; up >= 0; up--) {
        const base = folder.slice(0, up);
        for (const inside of [[], ["src"], ["lib"], ["server"]]) {
          const found = this.first(endings(normal([...base, ...inside, ...short.split("/")])));
          if (found) return found;
        }
      }
      return null;
    }
    // A package in the same repo.
    const own = [...this.packages].find(([n]) => name === n || name.startsWith(`${n}/`));
    if (own) {
      const rest = name.slice(own[0].length + 1);
      return this.first(
        [`${own[1]}src/${rest}`, `${own[1]}${rest}`].flatMap((b) => endings(b.replace(/\/$/, "") || "index")),
      );
    }
    // Some apps are set up so that "api/login" means src/api/login.
    for (let up = folder.length; up >= 0; up--) {
      const found = this.first(endings(normal([...folder.slice(0, up), "src", ...name.split("/")])));
      if (found) return found;
    }
    return null;
  }

  /** The same for Python, where "app.auth" can start in any folder above. */
  module(from: Code, dots: number, name: string): Code | null {
    const parts = name ? name.split(".") : [];
    const folder = from.path.split("/").slice(0, -1);
    const at = (base: string[]) => {
      const path = [...base, ...parts].join("/");
      return this.first([`${path}.py`, `${path ? `${path}/` : ""}__init__.py`]);
    };
    if (dots) return at(folder.slice(0, folder.length - dots + 1));
    for (let up = folder.length; up >= 0; up--) {
      const found = parts.length ? at(folder.slice(0, up)) : null;
      if (found) return found;
    }
    return null;
  }
}

function normal(parts: string[]) {
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}
