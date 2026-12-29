import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SyntaxNode, Tree } from "@lezer/common";
import { parser as javascript } from "@lezer/javascript";
import { parser as python } from "@lezer/python";
import { isTestPath } from "../uses.ts";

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

export function parse(path: string, text: string): Code {
  const lines = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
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
const SKIP =
  /(^|\/)(node_modules|bower_components|vendor|dist|build|out|coverage|\.next|\.nuxt|\.output|\.vercel|\.venv|venv|site-packages|__pycache__|\.git)\/|(^|\/)\.[^/]+\/|(^|\/)(public|static|assets)\/.*\.[cm]?js$|\.min\.[cm]?js$|\.d\.[cm]?ts$/;
/** Nobody writes a file this long by hand. */
const MAX_FILE = 1_000_000;
/** A dump of a database can be longer. */
const MAX_TEXT = 5_000_000;
const MAX_TOTAL = 60_000_000;

/** The app's own code, and enough about its folders to follow imports the way they're usually set up. */
export class Project {
  readonly files = new Map<string, Code>();
  /** Files that weren't read, or not completely. */
  readonly unread = new Set<string>();
  readonly packages = new Map<string, string>();
  readonly texts = new Map<string, string>();

  add(path: string, text: string) {
    if (path.endsWith("package.json")) {
      try {
        const { name } = JSON.parse(text) as { name?: unknown };
        if (typeof name === "string") this.packages.set(name, path.slice(0, -"package.json".length));
      } catch {}
      return;
    }
    if (TEXTS.test(path)) {
      this.texts.set(path, text);
      return;
    }
    try {
      this.files.set(path, parse(path, text));
    } catch {
      this.unread.add(path);
    }
  }

  static async read(folder: string): Promise<Project> {
    const root = resolve(folder);
    const project = new Project();
    const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name).slice(root.length + 1))
      .filter(
        (p) => (SOURCE.test(p) || TEXTS.test(p) || /(^|\/)package\.json$/.test(p)) && !SKIP.test(p) && !isTestPath(p),
      )
      .sort();
    let total = 0;
    for (const path of paths) {
      const file = join(root, path);
      const info = await lstat(file).catch(() => null);
      if (!info?.isFile() || info.size > (TEXTS.test(path) ? MAX_TEXT : MAX_FILE) || total + info.size > MAX_TOTAL) {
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
      const file = this.files.get(p);
      if (file) return file;
    }
    return null;
  }

  /** The app's own file behind an import, or null when it comes from a package. */
  script(from: Code, name: string): Code | null {
    const endings = (base: string) => {
      const stem = base.replace(/\.[cm]?jsx?$/, "");
      const kinds = ["ts", "tsx", "js", "jsx", "mts", "mjs", "cts", "cjs"];
      return [base, ...kinds.map((k) => `${stem}.${k}`), ...kinds.map((k) => `${base}/index.${k}`)];
    };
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
    return this.first(endings(normal(["src", ...name.split("/")])));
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
