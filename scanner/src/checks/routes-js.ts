import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, itemsOf, lineOf, type Place, type Project, stringOf, textOf, walk } from "./code.ts";
import { JudgeJs, nameOfCall } from "./judge-js.ts";
import { bare, isFunction, lookUp, Names, namesOf, paramsOf } from "./names-js.ts";
import {
  ASKS_TOKEN,
  better,
  covers,
  type Framework,
  joinPath,
  NOTHING,
  type Route,
  sample,
  type Verdict,
  weaker,
} from "./signs.ts";

/** Finds what answers requests in Next.js, Express and Hono, and whether anything checks who's asking. */
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const VERBS = ["get", "post", "put", "patch", "delete", "all"];
type Outside = Pick<Verdict, "check" | "hint">;
const NONE: Outside = { check: "no", hint: null };

export function routesInScripts(project: Project): Route[] {
  const names = new Names(project);
  const judge = new JudgeJs(names);
  const files = [...project.files.values()].filter((f) => f.lang === "js");
  return [...nextRoutes(project, files, names, judge), ...appRoutes(files, names, judge)];
}

const lineStart = (file: Code, node: SyntaxNode) => lineOf(file, node.from);

// --- Next.js ---

const APP_ROUTE = /^(.*?)(?:src\/)?app\/((?:.*\/)?)route\.[cm]?[jt]sx?$/;
const PAGES_ROUTE = /^(.*?)(?:src\/)?pages\/(api\/.*?)\.[cm]?[jt]sx?$/;
const addressOf = (folders: string) =>
  joinPath(
    ...folders
      .replace(/(^|\/)index$/, "")
      .split("/")
      .filter((p) => p && !/^\(.*\)$/.test(p) && !p.startsWith("@")),
  );

function nextRoutes(project: Project, files: Code[], names: Names, judge: JudgeJs): Route[] {
  const routes: Route[] = [];
  const proxies = new Map<string, Proxy | null>();
  const around = (root: string, path: string): Outside => {
    if (!proxies.has(root)) proxies.set(root, readProxy(project, root, names, judge));
    return proxies.get(root)?.(path) ?? NONE;
  };
  for (const file of files) {
    const app = APP_ROUTE.exec(file.path);
    const pages = app ? null : PAGES_ROUTE.exec(file.path);
    if (app || pages) {
      const [, root = "", folders = ""] = app ?? pages ?? [];
      const path = addressOf(folders);
      for (const method of app ? METHODS : ["default"]) {
        const out = names.exported(file, method);
        if (!out) continue;
        const inside = out.part ? judge.handler({ file: out.file, node: out.node }) : judge.handler(out);
        // Made by a package, such as the sign-in pages of an auth library.
        if (!inside && /auth|uploadthing|inngest|clerk|stripe/i.test(textOf(out).slice(0, 300))) continue;
        const best = better<Outside>(inside ?? { check: "maybe", hint: "code from a package" }, around(root, path));
        const at = whereExported(file, method) ?? out.node;
        routes.push({
          framework: "next",
          path: file.path,
          line: lineStart(file, at),
          name: app ? `${method} ${path}` : path,
          changes: app ? method !== "GET" : null,
          check: best.check,
          hint: best.hint,
          effect: inside?.effect ?? 0,
        });
      }
      continue;
    }
    routes.push(...serverFunctions(file, names, judge));
  }
  return routes;
}

/** Where a handler gets its name in this file, so the finding stays put when its code changes. */
function whereExported(file: Code, name: string): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (const e of file.tree.topNode.getChildren("ExportDeclaration")) {
    if (
      name === "default"
        ? e.getChild("default")
        : new RegExp(`\\b${name}\\b`).test(textOf({ file, node: e }).split("{\n")[0] ?? "")
    )
      found ??= e;
  }
  return found;
}

const isServer = (file: Code, body: SyntaxNode) => {
  for (const c of childrenOf(body)) {
    if (["{", "LineComment", "BlockComment"].includes(c.name)) continue;
    const text = c.name === "ExpressionStatement" && c.firstChild ? stringOf({ file, node: c.firstChild }) : null;
    if (text === null) return false;
    if (text === "use server") return true;
  }
  return false;
};
/** Functions marked "use server". Anyone can call them, whatever page they're used on. */
function serverFunctions(file: Code, names: Names, judge: JudgeJs): Route[] {
  if (!/["']use server["']/.test(file.text)) return [];
  const found: { name: string; at: SyntaxNode; place: Place }[] = [];
  if (isServer(file, file.tree.topNode)) {
    for (const [name, out] of namesOf(file).exported) {
      const value = "local" in out ? names.exported(file, name) : null;
      if (value && value.file === file) found.push({ name, at: whereExported(file, name) ?? value.node, place: value });
    }
  } else {
    walk(file.tree.topNode, (n) => {
      const body = isFunction(n) ? n.getChild("Block") : null;
      if (!body || !isServer(file, body)) return undefined;
      const own = n.getChild("VariableDefinition") ?? n.parent?.getChild("VariableDefinition");
      const name =
        own && !paramsOf(file, n).some((p) => p.node.from === own.from)
          ? textOf({ file, node: own })
          : "a server function";
      found.push({ name, at: n, place: { file, node: n } });
      return undefined;
    });
  }
  return found.flatMap(({ name, at, place }) => {
    const inside = judge.handler(place);
    if (!inside) return [];
    // A one-time link hands its token over, and the database is what knows it.
    const token = paramsOf(place.file, place.node).find((p) =>
      ASKS_TOKEN.test(textOf({ file: place.file, node: p.node })),
    );
    if (token && inside.check === "no") Object.assign(inside, { check: "maybe", hint: "a token it's given" });
    return {
      framework: "action" as const,
      path: file.path,
      line: lineStart(file, at),
      name,
      changes: null,
      check: inside.check,
      hint: inside.hint,
      effect: inside.effect,
    };
  });
}

type Proxy = (path: string) => Outside;
/** middleware.ts, or proxy.ts from version 16 on. Its matcher says which addresses it sees. */
function readProxy(project: Project, root: string, names: Names, judge: JudgeJs): Proxy | null {
  const file = ["proxy", "middleware"]
    .flatMap((n) => ["", "src/"].flatMap((d) => ["ts", "js", "mts", "mjs", "tsx"].map((x) => `${root}${d}${n}.${x}`)))
    .map((p) => project.files.get(p))
    .find((f) => f !== undefined);
  if (!file) return null;
  const config = names.exported(file, "config");
  const patterns: string[] = [];
  if (config) {
    for (const p of bare(config.node).getChildren("Property")) {
      const key = p.getChild("PropertyDefinition");
      if (!key || textOf({ file: config.file, node: key }) !== "matcher") continue;
      walk(p, (n) => {
        // In { source: "/api/:path*", has: [...] }, only the source is an address.
        const inside = n.parent?.name === "Property" ? n.parent.getChild("PropertyDefinition") : null;
        const s = stringOf({ file: config.file, node: n });
        const called = inside && textOf({ file: config.file, node: inside });
        if (s?.startsWith("/") && (!called || called === "matcher" || called === "source")) patterns.push(s);
        return undefined;
      });
    }
  }
  const main = ["default", "proxy", "middleware"].map((n) => names.exported(file, n)).find((v) => v);
  // export { default } from "next-auth/middleware"
  const fromPackage = ["default", "proxy", "middleware"]
    .map((n) => namesOf(file).exported.get(n))
    .some((e) => e && "module" in e && /next-auth\/middleware/.test(e.module));
  let verdict: Verdict = fromPackage ? { ...NOTHING, check: "yes", refuses: true } : NOTHING;
  let rule: Exemptions = { kind: "none", patterns: [] };
  if (main) {
    const node = bare(main.node);
    if (
      main.part ||
      /NextAuth/.test(nameOfCall(main.file, node)) ||
      /^(auth|withAuth)$/.test(textOf(main).slice(0, 40))
    )
      // It loads the session. Whether it turns anyone away depends on settings we don't follow.
      verdict = { ...NOTHING, check: "maybe", hint: "the proxy" };
    else {
      const own = isFunction(node) ? judge.judge({ file: main.file, node }) : judge.handler({ file: main.file, node });
      verdict = own?.check === "yes" && !own.refuses ? { ...own, check: "no" } : (own ?? NOTHING);
      if (node.name === "CallExpression") verdict = better(verdict, judge.guard({ file: main.file, node }));
      rule = exemptions(judge, names, main);
      if (rule.kind === "none") {
        // The Supabase template keeps the check in a file of its own.
        walk(node, (n) => {
          const target =
            n.name === "CallExpression" && n.firstChild ? names.value({ file: main.file, node: n.firstChild }) : null;
          if (rule.kind === "none" && target && isFunction(bare(target.node))) rule = exemptions(judge, names, target);
          return undefined;
        });
      }
    }
  }
  if (verdict.check === "no") return null;
  const outside = { check: verdict.check, hint: verdict.check === "maybe" ? (verdict.hint ?? "the proxy") : null };
  return (path) => {
    if (config && patterns.length) {
      const seen = patterns.map((p) => covers(p, path, false));
      if (!seen.includes(true)) return seen.includes(null) ? { check: "maybe", hint: "the proxy" } : NONE;
    } else if (config && /matcher/.test(textOf(config))) return { check: "maybe", hint: "the proxy" };
    return exempt(rule, path, outside, "the proxy");
  };
}

/** Addresses named in a check: ones it lets through, or the only ones it looks at. */
type Exemptions = { kind: "none" | "open" | "only" | "unknown"; patterns: { text: string; whole: boolean }[] };
function exemptions(judge: JudgeJs, names: Names, at: Place): Exemptions {
  const { file, node } = at;
  const patterns: Exemptions["patterns"] = [];
  const kinds = new Set<"open" | "only">();
  walk(node, (n) => {
    if (n.name !== "IfStatement" && n.name !== "VariableDeclaration" && n.name !== "ReturnStatement") return undefined;
    const part = n.name === "IfStatement" ? n.getChild("ParenthesizedExpression") : n;
    if (!part) return undefined;
    const text = textOf({ file, node: part });
    const here: string[] = [];
    let list = "";
    walk(part, (c) => {
      const s = stringOf({ file, node: c });
      if (s?.startsWith("/") && !/redirect|URL|rewrite/.test(callAround(file, c))) here.push(s);
      if (c.name === "VariableName") {
        const name = textOf({ file, node: c });
        const known = lookUp(file, name, c.from);
        const outside = known && !known.param && known.from <= node.from ? names.value({ file, node: c }) : null;
        const value = outside && bare(outside.node);
        // const isPublic = createRouteMatcher([...]), or a list of addresses.
        if (outside && value && /^(ArrayExpression|CallExpression|NewExpression|String)$/.test(value.name)) {
          const strings = judge.stringsIn({ file: outside.file, node: value }).filter((x) => x.startsWith("/"));
          if (strings.length) list = name;
          here.push(...strings);
        }
      }
      return !isFunction(c) || c.parent?.name === "ArgList";
    });
    if (!here.length) return undefined;
    // Only a whole address when it's compared with ===. Everything else is taken as a start.
    patterns.push(
      ...here.map((h) => ({ text: h, whole: here.length === 1 && /===/.test(text) && !/startsWith/.test(text) })),
    );
    const label = `${list} ${n.name === "VariableDeclaration" ? text.split("=")[0] : ""}`;
    if (/public|open|exclude|skip|ignore|bypass|allow|unprotected|guest|auth_?(page|route|path)/i.test(label))
      kinds.add("open");
    else if (/protect|private|secure|admin|requires/i.test(label)) kinds.add("only");
    else if (
      /!\s*[\w.]*(path|url|startsWith|is[A-Z])/i.test(text) ||
      (list && text.replace(/\s+/g, "").includes(`!${list}`))
    )
      kinds.add("open");
    else if (n.name === "IfStatement") {
      const then = part.nextSibling ? textOf({ file, node: part.nextSibling }) : "";
      kinds.add(/^\{?\s*(return\s*;?|return\s+(await\s+)?(NextResponse\.next|next)\()/.test(then) ? "open" : "only");
    }
    return undefined;
  });
  if (!patterns.length) return { kind: "none", patterns };
  return { kind: kinds.size === 1 ? ([...kinds][0] ?? "unknown") : "unknown", patterns };
}
const callAround = (file: Code, node: SyntaxNode) => {
  for (let up = node.parent, i = 0; up && i < 4; up = up.parent, i++)
    if (up.name === "CallExpression" || up.name === "NewExpression") return textOf({ file, node: up }).slice(0, 60);
  return "";
};
function exempt(rule: Exemptions, path: string, outside: Outside, hint: string): Outside {
  if (rule.kind === "none") return outside;
  const hit = rule.patterns.some(({ text, whole }) =>
    text === "/" ? sample(path) === "/" : covers(text, path, !whole && !/[*(]/.test(text)) !== false,
  );
  if (rule.kind === "open") return hit ? { check: "maybe", hint } : outside;
  if (rule.kind === "only") return hit ? outside : NONE;
  return { check: "maybe", hint };
}

// --- Express and Hono ---

type AppKey = string;
type Event =
  | { kind: "guard"; at: number; file: Code; path: string; guard: Place }
  | { kind: "mount"; at: number; file: Code; path: string; child: AppKey; guards: Place[] };
type App = {
  framework: Framework;
  events: Event[];
  base: string;
  parents: { key: AppKey; event: Event & { kind: "mount" } }[];
};
type Found = { app: AppKey; file: Code; node: SyntaxNode; at: number; verb: string; path: string; args: SyntaxNode[] };

function appRoutes(files: Code[], names: Names, judge: JudgeJs): Route[] {
  const apps = new Map<AppKey, App>();
  const found: Found[] = [];
  const made = (file: Code, node: SyntaxNode): Framework | null => {
    const text = textOf({ file, node }).slice(0, 80);
    if (node.name === "NewExpression" && /^new\s+(Hono|OpenAPIHono)\b/.test(text)) return "hono";
    if (
      node.name === "CallExpression" &&
      /^(express|Router|express\.Router|\w+\.Router|PromiseRouter)\s*\(/.test(text)
    ) {
      if (/^Router/.test(text)) return names.packageOf({ file, node }) === "express" ? "express" : null;
      return "express";
    }
    return null;
  };
  const app = (key: AppKey, framework: Framework) => {
    const old = apps.get(key);
    if (old) return old;
    const fresh: App = { framework, events: [], base: "", parents: [] };
    apps.set(key, fresh);
    return fresh;
  };
  /** Which app or router an expression is, through chains such as router.route("/x").get(...). */
  const appOf = (file: Code, start: SyntaxNode, steps = 0): { key: AppKey; route: string } | null => {
    if (steps > 12) return null;
    let node = bare(start);
    let route = "";
    for (let i = 0; i < 2_000; i++) {
      const framework = made(file, node);
      if (framework) {
        const key = `${file.path}:${node.from}`;
        app(key, framework);
        return { key, route };
      }
      const callee = node.name === "CallExpression" ? node.firstChild : null;
      if (callee?.name !== "MemberExpression" || !callee.firstChild) break;
      const verb = textOf({ file, node: callee }).split(".").at(-1) ?? "";
      const args = itemsOf(node.getChild("ArgList"));
      const first = args[0] && stringOf({ file, node: args[0] });
      if (verb === "route" && args.length === 1 && first) route = first;
      if (verb === "basePath" && first) {
        const inner = appOf(file, callee.firstChild, steps + 1);
        const on = inner && apps.get(inner.key);
        if (on) on.base = first;
        return inner;
      }
      node = bare(callee.firstChild);
    }
    if (node.name !== "VariableName" && node.name !== "MemberExpression") return null;
    if (node.name === "VariableName") {
      const known = lookUp(file, textOf({ file, node }), node.from);
      if (known?.param) {
        const { fn, index, type } = known.param;
        const name = textOf({ file, node });
        if (!/Express|Router|Application|Hono/.test(type) && (type || !/^(app|router|server|api)$/i.test(name)))
          return null;
        const key = `${file.path}:${fn.from}#${index}`;
        app(key, /Hono/.test(type) ? "hono" : "express");
        return { key, route };
      }
    }
    const value = names.value({ file, node });
    if (!value || value.part || (value.file === file && value.node.from === node.from)) return null;
    // A function that makes a router and gives it back.
    const inner = appOf(value.file, value.node, steps + 1);
    return inner && { ...inner, route };
  };

  for (const file of files) {
    if (!/\b(express|hono|Router|Express|Hono)\b/i.test(file.text)) continue;
    walk(file.tree.topNode, (n) => {
      if (n.name !== "CallExpression" || !n.firstChild) return undefined;
      const callee = n.firstChild;
      const args = itemsOf(n.getChild("ArgList"));
      if (callee.name === "MemberExpression" && callee.firstChild) {
        const property = callee.getChild("PropertyName");
        const verb = property ? textOf({ file, node: property }) : "";
        if (![...VERBS, "use", "route"].includes(verb) || !property) return undefined;
        const on = appOf(file, callee.firstChild);
        if (!on) return undefined;
        const first = args[0] ? stringOf({ file, node: args[0] }) : null;
        const many =
          args[0]?.name === "ArrayExpression" ? itemsOf(args[0]).map((node) => stringOf({ file, node })) : [];
        const at = property.from;
        if (verb === "use" || (verb === "route" && args.length > 1)) {
          const rest = first !== null || many.some((m) => m !== null) ? args.slice(1) : args;
          const own = app(on.key, "express");
          const guards: Place[] = [];
          for (const a of rest) {
            const child = appOf(file, a) ?? madeBy(file, a);
            const paths = first !== null ? [first] : many.length ? many.flatMap((m) => m ?? []) : [on.route];
            for (const path of paths) {
              if (child) own.events.push({ kind: "mount", at, file, path, child: child.key, guards: [...guards] });
              else own.events.push({ kind: "guard", at, file, path, guard: { file, node: a } });
            }
            if (!child) guards.push({ file, node: a });
          }
          return undefined;
        }
        if (verb === "route") return undefined;
        // router.route("/x").get(handler) has its address further up. app.get("setting") reads a setting.
        const chained = on.route && first === null;
        const handlers = chained ? args : args.slice(1);
        if (!handlers.length || !args[0]) return undefined;
        // An address from somewhere else, such as api.orders.list.path, is shown the way it's written.
        const path = chained ? on.route : (first ?? textOf({ file, node: args[0] }).slice(0, 80));
        found.push({ app: on.key, file, node: n, at, verb, path: path || "/", args: handlers });
        return undefined;
      }
      // registerRoutes(app)
      for (const [index, a] of args.entries()) {
        if (bare(a).name !== "VariableName") continue;
        const target = names.value({ file, node: callee });
        const fn = target && bare(target.node);
        if (!target || !fn || !isFunction(fn)) break;
        const on = appOf(file, a);
        if (!on || !paramsOf(target.file, fn)[index]) continue;
        const child = `${target.file.path}:${fn.from}#${index}`;
        app(child, apps.get(on.key)?.framework ?? "express");
        app(on.key, "express").events.push({ kind: "mount", at: callee.from, file, path: "", child, guards: [] });
      }
      return undefined;
    });
  }
  /** app.use("/api", createRouter()): the router that a function gives back. */
  function madeBy(file: Code, node: SyntaxNode) {
    const call = bare(node);
    if (call.name !== "CallExpression" || !call.firstChild) return null;
    const target = names.value({ file, node: call.firstChild });
    const fn = target && bare(target.node);
    if (!target || !fn || !isFunction(fn)) return null;
    let out: ReturnType<typeof appOf> = null;
    walk(fn, (n) => {
      if (n.name === "ReturnStatement" && n.firstChild?.nextSibling)
        out ??= appOf(target.file, n.firstChild.nextSibling);
      return n === fn || !isFunction(n);
    });
    return out as ReturnType<typeof appOf>;
  }

  for (const [key, a] of apps)
    for (const event of a.events)
      if (event.kind === "mount" && event.child !== key) apps.get(event.child)?.parents.push({ key, event });

  const guards = new Map<string, Verdict>();
  const guardOf = (at: Place) => {
    const key = `${at.file.path}:${at.node.from}`;
    const verdict = guards.get(key) ?? judge.guard(at);
    guards.set(key, verdict);
    return verdict;
  };
  /** What stands in front of an address in an app: earlier middleware, and whatever the app is mounted behind. */
  const before = (
    key: AppKey,
    file: Code,
    at: number,
    path: string,
    seen: AppKey[] = [],
  ): { outside: Outside; full: string } => {
    const own = apps.get(key);
    if (!own || seen.length > 8 || seen.includes(key)) return { outside: NONE, full: path };
    let best: Outside = NONE;
    for (const e of own.events) {
      // Middleware only covers what comes after it. Across files, the order can't be told, so it counts.
      if (e.kind !== "guard" || (e.file === file && e.at > at)) continue;
      const seenBy = covers(e.path, path, own.framework === "express" || e.path === "");
      if (seenBy === false && e.path !== "/") continue;
      const verdict = guardOf(e.guard);
      if (verdict.check === "no") continue;
      const target = names.value(e.guard) ?? e.guard;
      const full = joinPath(own.base, path);
      const outside = exempt(exemptions(judge, names, target), full, verdict, verdict.hint ?? "middleware");
      best = better(best, seenBy === null ? { check: "maybe", hint: "middleware" } : outside);
    }
    // api.orders.list.path isn't an address, so nothing is put in front of it.
    let full = path.includes("/") ? joinPath(own.base, path) : path;
    if (own.parents.length) {
      let least: Outside | null = null;
      for (const { key: parent, event } of own.parents) {
        const mounted = path.includes("/") ? joinPath(event.path, own.base, path) : path;
        const above = before(parent, event.file, event.at, mounted, [...seen, key]);
        const here = event.guards.reduce<Outside>((b, g) => better<Outside>(b, guardOf(g)), above.outside);
        if (!least) full = above.full;
        least = least ? weaker(least, here) : here;
      }
      if (least) best = better(best, least);
    }
    return { outside: best, full };
  };

  return found.flatMap((f): Route[] => {
    const own = apps.get(f.app);
    if (!own) return [];
    const last = f.args.at(-1);
    if (!last) return [];
    const inside = judge.handler({ file: f.file, node: last });
    let best: Outside = inside ?? NONE;
    for (const a of f.args.slice(0, -1)) best = better<Outside>(best, guardOf({ file: f.file, node: a }));
    const { outside, full } = before(f.app, f.file, f.at, f.path);
    best = better(best, outside);
    // A handler from a package, such as toNodeHandler(auth) or express.static(...).
    if (!inside && best.check !== "yes") {
      const text = textOf({ file: f.file, node: last });
      if (/auth|static|swagger|inngest|redirect/i.test(text)) return [];
      best = { check: "maybe", hint: best.hint ?? "code we couldn't follow" };
    }
    return [
      {
        framework: own.framework,
        path: f.file.path,
        line: lineOf(f.file, f.at),
        name: `${f.verb === "all" ? "ANY" : f.verb.toUpperCase()} ${full}`,
        changes: f.verb === "all" ? null : f.verb !== "get",
        check: best.check,
        hint: best.hint,
        effect: inside?.effect ?? 0,
      },
    ];
  });
}
