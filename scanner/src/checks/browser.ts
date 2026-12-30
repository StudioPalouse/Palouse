import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, type Project, stringOf, textOf, walk } from "./code.ts";

/**
 * Works out which of the app's files are sent to browsers: it starts at the pages and follows what they import.
 * "unsure" is an answer too. It's used whenever part of the way there couldn't be followed.
 */
export type Sent = "yes" | "no" | "unsure";
type Import = { module: string; at: number; names: string[]; originals: string[] };
type Range = [from: number, to: number];

/** The strings a file starts with, such as "use client". */
function directives(file: Code): string[] {
  const found: string[] = [];
  for (const n of childrenOf(file.tree.topNode)) {
    if (/Comment|Hashbang/.test(n.name)) continue;
    const text = n.name === "ExpressionStatement" && n.firstChild && stringOf({ file, node: n.firstChild });
    if (!text) break;
    found.push(text);
  }
  return found;
}

/** What it imports, without what's only there for types and gone once the app is built. */
export function importsOf(file: Code): Import[] {
  const found: Import[] = [];
  const add = (from: SyntaxNode | null, at: number, names: string[] = [], originals: string[] = []) => {
    const module = from && stringOf({ file, node: from });
    if (module) found.push({ module, at, names, originals });
  };
  walk(file.tree.topNode, (n) => {
    if (n.name === "ImportDeclaration" || n.name === "ExportDeclaration") {
      const from = n.getChild("String");
      if (!from) return n.name === "ExportDeclaration";
      if (n.getChild("type")) return false;
      const names = n.getChildren("VariableDefinition").map((node) => textOf({ file, node }));
      const originals = n.getChild("Star") ? ["*"] : names.map(() => "default");
      const group = n.getChild("ImportGroup") ?? n.getChild("ExportGroup");
      const parts = group ? textOf({ file, node: group }).slice(1, -1).split(",") : [];
      const values = parts.map((p) => p.trim()).filter((p) => p && !/^type\s/.test(p));
      if (group && !values.length && !names.length && parts.some((p) => p.trim())) return false;
      for (const value of values) {
        const [original = "", local] = value.split(/\s+as\s+/);
        names.push(local ?? original);
        originals.push(original);
      }
      add(from, n.from, n.name === "ImportDeclaration" ? names : [], originals);
      return false;
    }
    if (n.name === "DynamicImport") add(n.getChild("String"), n.from);
    if (n.name === "CallExpression" && n.firstChild && textOf({ file, node: n.firstChild }) === "require")
      add(n.getChild("ArgList")?.getChild("String") ?? null, n.from);
    return undefined;
  });
  return found;
}

const NEXT_SERVER =
  /^export\s+(?:async\s+)?(?:function|const|let)\s+(?:getServerSideProps|getStaticProps|getStaticPaths)\b/;
const REMIX_SERVER = /^export\s+(?:async\s+)?(?:function|const|let)\s+(?:loader|action|headers|middleware)\b/;
/** Parts that the framework takes out before it sends the file to a browser. */
function serverParts(file: Code): Range[] {
  const parts: Range[] = [];
  const front = file.path.endsWith(".astro") ? /^\s{0,20}---\r?\n/.exec(file.text) : null;
  if (front) {
    const end = file.text.indexOf("\n---", front[0].length - 1);
    parts.push([0, end < 0 ? file.text.length : end + 4]);
  }
  const routeOf = (kind: RegExp, sign: RegExp) => kind.test(file.path) && sign.test(file.text);
  const next = routeOf(/(^|\/)pages\//, /\bget(ServerSide|Static)(Props|Paths)\b/);
  const remix = routeOf(/(^|\/)app\/(routes\/|root\.)/, /@remix-run\/|react-router|\.\/\+types\//);
  const start = /\bcreate(ServerFn|Middleware|IsomorphicFn|ServerOnlyFn|(Root|File)Route)\b/.test(file.text);
  const inside = /["']use server["']/.test(file.text);
  if (!next && !remix && !start && !inside) return parts;
  walk(file.tree.topNode, (n) => {
    const text = () => file.text.slice(n.from, n.from + 200);
    if (
      n.name === "ExportDeclaration" &&
      ((next && NEXT_SERVER.test(text())) || (remix && REMIX_SERVER.test(text())))
    ) {
      parts.push([n.from, n.to]);
      return false;
    }
    if (start && n.name === "CallExpression" && n.firstChild) {
      const called = textOf({ file, node: n.firstChild });
      const list = n.getChild("ArgList");
      if (
        list &&
        /^create(ServerFn|Middleware|IsomorphicFn)\b[\s\S]*\.(handler|server)$|^createServerOnlyFn$/.test(called)
      )
        parts.push([list.from, list.to]);
    }
    if (start && n.name === "Property" && /^server\s*:/.test(text())) parts.push([n.from, n.to]);
    if (inside && n.name === "Block") {
      const first = childrenOf(n).find((c) => c.name === "ExpressionStatement");
      const said = first?.firstChild && stringOf({ file, node: first.firstChild });
      if (said === "use server") parts.push([n.from, n.to]);
    }
    return undefined;
  });
  return parts;
}
const within = (ranges: Range[], at: number) => ranges.some(([from, to]) => from <= at && at < to);

const ON_SERVER =
  /(^|\/)(server|backend|scripts?|cron|prisma|migrations|supabase\/functions)\/|\.server\.[cm]?[jt]sx?$|(^|\/)(route|middleware|proxy|instrumentation|server|\+server)\.[cm]?[jt]sx?$|\.config\.[cm]?[jt]s$|^(?!(.*\/)?src\/)(.*\/)?(functions|api|workers?|jobs|db|cli|bin)\//;
/** Packages that only work on a server. */
const SERVER_ONLY =
  /^(node:.+|fs|fs\/promises|http|https|net|child_process|server-only|express|fastify|koa|next\/headers|next\/server|firebase-admin(\/.+)?|nodemailer|pg|postgres|mysql2|\$env\/(static|dynamic)\/private|\$app\/env\/private|(npm:|jsr:|https:\/\/(deno\.land|esm\.sh)\/).+)$/;
const FRONTEND =
  /^(react|react-dom|react-native|vue|svelte|next|nuxt|expo|vite|astro|preact|solid-js|gatsby|webpack|parcel|@angular\/core)$/;
/** Not code, or code that has nothing to follow. */
const ASSET =
  /\.(css|s[ac]ss|less|styl|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp[34]|webm|wav|pdf|md|mdx|txt|csv|glsl|wasm|graphql|gql|ya?ml)$/i;
/** Puts the app on the page. Whatever builds it, this is where it starts. */
const MOUNTS = /\b(createRoot|hydrateRoot|registerRootComponent)\s{0,5}\(|\bReactDOM\.(render|hydrate)\s{0,5}\(/;
const MOUNTS_VUE = /\bcreateApp\s{0,5}\(/;
const API_ROUTE = /\bcreate(ServerFileRoute|APIFileRoute)\b/;
const SERVED = /(^|\/)(public|static)\//;
const BUILTIN =
  /^(node:|bun:|virtual:|astro:|cloudflare:|https?:|npm:|jsr:|\$(app|env|service-worker)\b|~icons\/|~react-pages$|#(imports|components|app|build)\b)/;

export class Browser {
  /** Files that get there, and data files they import. */
  private readonly reached = new Set<string>();
  private readonly servers = new Map<string, Range[]>();
  /** Whether every import on the way could be followed. */
  private complete = true;
  private readonly frontend: boolean;
  private readonly project: Project;

  constructor(project: Project) {
    this.project = project;
    const uses = [...project.manifests.values()].some((m) => [...m].some((name) => FRONTEND.test(name)));
    this.frontend = uses || [...project.pages.keys()].some((p) => p.endsWith(".html"));
    const queue = this.entries();
    for (let file = queue.pop(); file; file = queue.pop()) {
      if (this.reached.has(file.path)) continue;
      this.reached.add(file.path);
      queue.push(...this.next(file));
    }
  }

  /** Whether a browser gets what's written at this place. */
  at(path: string, position = 0): Sent {
    if (SERVED.test(path) || path.endsWith(".html")) return "yes";
    const file = this.project.files.get(path) ?? this.project.pages.get(path);
    if (this.reached.has(path)) {
      if (!file) return "yes";
      if (within(this.partsOf(file), position)) return "no";
      // It's asked for, but it can't work there, so something along the way takes it out or never runs.
      return importsOf(file).some((i) => SERVER_ONLY.test(i.module)) ? "unsure" : "yes";
    }
    if (!this.frontend || ON_SERVER.test(path)) return "no";
    if (file && (directives(file).includes("use server") || importsOf(file).some((i) => SERVER_ONLY.test(i.module))))
      return "no";
    return this.complete && this.hasStart(path) ? "no" : "unsure";
  }

  private partsOf(file: Code) {
    const known = this.servers.get(file.path);
    if (known) return known;
    const parts = serverParts(file);
    this.servers.set(file.path, parts);
    return parts;
  }

  /** The folder of the closest package.json. */
  private appOf(path: string): string {
    const folders = path.split("/").slice(0, -1);
    for (let up = folders.length; up >= 0; up--) {
      const folder = folders
        .slice(0, up)
        .map((f) => `${f}/`)
        .join("");
      if (this.project.manifests.has(folder)) return folder;
    }
    return "";
  }
  /** The packages it lists. */
  private uses(path: string): ReadonlySet<string> {
    return this.project.manifests.get(this.appOf(path)) ?? new Set();
  }
  /** Whether we know where the app that this file is in starts. If not, nobody can say what it leads to. */
  private hasStart(path: string) {
    const app = this.appOf(path);
    const uses = this.uses(path);
    const isApp = !uses.size || [...uses].some((name) => FRONTEND.test(name));
    const isStart = (p: string) => this.project.files.has(p) || /\.(vue|svelte|astro)$/.test(p);
    return [...this.reached].some((p) => isStart(p) && (!isApp || p.startsWith(app)));
  }

  private entries(): Code[] {
    const all: Code[] = [];
    for (const file of this.project.pages.values()) {
      if (!/\.server\./.test(file.path)) all.push(file);
      if (file.path.endsWith(".html"))
        for (const src of scriptsIn(file.text)) {
          const folder = file.path.split("/").slice(0, -1).join("/");
          const entry = this.project.find(folder, src.replace(/[?#].*$/, ""));
          if (entry) all.push(entry);
        }
    }
    for (const file of this.project.files.values()) {
      if (file.lang !== "js") continue;
      const uses = this.uses(file.path);
      const has = (...names: string[]) => names.some((n) => uses.has(n));
      const { path } = file;
      const starts =
        directives(file).includes("use client") ||
        (this.frontend && (MOUNTS.test(file.text) || (MOUNTS_VUE.test(file.text) && file.text.includes(".mount(")))) ||
        /\.client\.[cm]?[jt]sx?$/.test(path) ||
        (has("react-scripts") && /(^|\/)src\/index\.[jt]sx?$/.test(path)) ||
        (has("@angular/core") && /(^|\/)src\/main\.ts$/.test(path)) ||
        (has("next") && /^(.*\/)?(src\/)?pages\/(?!api\/)(?!_document\.).+\.[jt]sx?$/.test(path)) ||
        (has("next") && /(^|\/)instrumentation-client\.[jt]s$/.test(path)) ||
        (has("gatsby") && /(^|\/)(src\/pages\/|gatsby-browser\.)/.test(path)) ||
        (has("expo", "react-native") &&
          /^(.*\/)?((index|App)\.[jt]sx?$|(src\/)?app\/(?!.*\+api\.).+\.[jt]sx?$)/.test(path)) ||
        (has("nuxt") && /(^|\/)(composables|stores|plugins|middleware|utils)\//.test(path) && !ON_SERVER.test(path)) ||
        (has("@sveltejs/kit") && /(^|\/)\+(page|layout)\.[jt]s$/.test(path)) ||
        (has("@remix-run/react", "@react-router/dev") && /(^|\/)app\/(routes\/|root\.|entry\.client\.)/.test(path)) ||
        (has("@tanstack/react-start", "@tanstack/solid-start") && /(^|\/)src\/(routes\/|router\.)/.test(path));
      if (starts && !/\.server\./.test(path) && !API_ROUTE.test(file.text)) all.push(file);
    }
    return all;
  }

  private next(file: Code): Code[] {
    const found: Code[] = [];
    const parts = this.partsOf(file);
    // Where names are used, but only when some of the file stays on the server.
    const used = new Map<string, number[]>();
    if (parts.length)
      walk(file.tree.topNode, (n) => {
        if (n.name === "ImportDeclaration") return false;
        if (n.name === "VariableName" || n.name === "JSXIdentifier") {
          const name = textOf({ file, node: n });
          used.set(name, [...(used.get(name) ?? []), n.from]);
        }
        return undefined;
      });
    for (const i of importsOf(file)) {
      if (within(parts, i.at)) {
        // An Astro page runs on the server, other than the components it marks with "client:".
        const island = i.names.some((n) =>
          new RegExp(`<${n.replace(/\W/g, "")}\\b[^>]{0,2000}\\sclient:`).test(file.text),
        );
        if (!island) continue;
      } else if (i.names.length && parts.length) {
        const places = i.names.flatMap((n) => used.get(n) ?? []);
        if (places.length && places.every((p) => within(parts, p))) continue;
      }
      const name = i.module.replace(/\?.*$/, "");
      if (ASSET.test(name) || BUILTIN.test(name)) continue;
      const data = name.endsWith(".json") ? this.project.dataFile(file, name) : null;
      if (data) this.reached.add(data);
      if (name.endsWith(".json")) continue;
      const next = this.project.script(file, name);
      if (!next) {
        if (this.isOurs(file, name)) this.complete = false;
        continue;
      }
      if (/\.server\.|(^|\/)lib\/server\//.test(next.path) || directives(next).includes("use server")) continue;
      if (API_ROUTE.test(next.text)) continue;
      // Types are gone from the finished app, even when the import doesn't say that it's one.
      const types = i.originals.length > 0 && i.originals.every((n) => isType(next, n));
      if (!types) found.push(next);
    }
    return found;
  }

  /** Whether an import that couldn't be found should have been one of the app's own files. */
  private isOurs(file: Code, name: string) {
    if (/^([./~#]|@\/|\$)/.test(name)) return true;
    const root = name
      .split("/")
      .slice(0, name.startsWith("@") ? 2 : 1)
      .join("/");
    return (
      this.project.manifests.size > 0 &&
      ![...this.project.manifests.values()].some((m) => m.has(root)) &&
      !SERVER_ONLY.test(name) &&
      !this.uses(file.path).has(root)
    );
  }
}

const isType = (file: Code, name: string) =>
  /^[\w$]{1,100}$/.test(name) &&
  new RegExp(
    `\\bexport\\s{1,5}(?:declare\\s{1,5})?(?:interface|type)\\s{1,5}${name.replaceAll("$", "\\$")}(?![\\w$])`,
  ).test(file.text);

/** The addresses of a page's own scripts. */
function scriptsIn(html: string): string[] {
  const found: string[] = [];
  for (const m of html.matchAll(/<script\b[^<>]{0,1000}?\ssrc\s{0,5}=\s{0,5}["']([^"'<>]{1,500})["']/gi))
    if (m[1] && !/^(https?:)?\/\//.test(m[1])) found.push(m[1]);
  return found;
}
