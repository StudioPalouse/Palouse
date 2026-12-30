import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, itemsOf, lineOf, type Place, type Project, stringOf, textOf, walk } from "./code.ts";
import type { HostRule } from "./hosts.ts";
import { JudgeJs, nameOfCall } from "./judge-js.ts";
import { bare, isFunction, lookUp, Names } from "./names-js.ts";
import { Origins, patternTrust, type Trust, type Trusted, worst } from "./origins.ts";
import type { Hit } from "./routes.ts";
import { argsOf, callOf, Judge } from "./routes-python.ts";
import { covers, type Route } from "./signs.ts";

/** Finds where an app lets other sites read its answers, and says what each library really does with its settings. */
export const OPEN_CORS = "palouse-wildcard-cors";

type Kind = "cors" | "hono" | "fastapi" | "flask" | "next" | "config" | "supabase" | "code" | HostRule["host"];
const NAME_IT: Record<Kind, string> = {
  cors: 'Set origin to the sites that need this, such as cors({ origin: ["https://app.example.com"] }).',
  hono: 'Set origin to the sites that need this, such as cors({ origin: ["https://app.example.com"] }).',
  fastapi: 'List the sites that need this, such as allow_origins=["https://app.example.com"].',
  flask: 'List the sites that need this, such as CORS(app, origins=["https://app.example.com"]).',
  next: "Pages of the same app don't need this header, so take it out of this handler. If another site needs it, compare the caller with a list and send back only an address that's on it.",
  config:
    "Pages of the same app don't need this header, so take it out of headers() in the Next.js settings. If another site needs it, put that site's address in place of the value.",
  supabase:
    "An edge function has another address than your app, so it does need this header. Put your app's address in place of the value, such as https://app.example.com.",
  code: "If only the app's own pages use this, take the header out. If another site needs it, compare the caller with a list and send back only an address that's on it.",
  vercel:
    "Take this header out of vercel.json, or put the address of the one site that needs it in place of the value.",
  netlify:
    "Take this header out of netlify.toml, or put the address of the one site that needs it in place of the value.",
  headers:
    "Take this header out of the _headers file, or put the address of the one site that needs it in place of the value.",
};

type Found = Trusted & {
  kind: Kind;
  path: string;
  line: number;
  credentials: boolean;
  /** Whether what it answers with is something the app reads or keeps. */
  data: boolean;
  /** Something about the library that isn't obvious from the code. */
  note?: string;
};
const WITH_COOKIES: Record<Trust, string> = {
  any: "Any site can act as a signed-in user here. This allows whatever site is asking and lets the browser send cookies along, so a page that a signed-in person opens elsewhere can read and change what they can.",
  null: 'Any site can act as a signed-in user here. This trusts the origin "null", which any page can have by putting itself in a sandboxed frame, and lets the browser send cookies along.',
  loose:
    "Someone else's site can act as a signed-in user here. This looks at only part of the caller's address, or allows a host where anyone can get one, so somebody can set up an address that matches. It also lets the browser send cookies along.",
  star: 'This allows every site with "*" and asks for cookies too. Browsers refuse that combination, so it\'s a mistake more than a hole: signed-in requests from other sites fail.',
};
const WITHOUT: Record<Trust, string> = {
  any: "Any site can read what this answers, because it allows whatever site is asking.",
  star: 'Any site can read what this answers, because it allows every site with "*".',
  null: 'Any site can read what this answers, because it trusts the origin "null", which any page can have by putting itself in a sandboxed frame.',
  loose:
    "More sites than you meant can read what this answers. It looks at only part of the caller's address, or allows a host where anyone can get one.",
};

function toHit(f: Found, also: number[]): Hit {
  const severity = f.credentials ? (f.trust === "star" ? "low" : "high") : f.data ? "medium" : "low";
  const lines = [...new Set(also)].filter((l) => l !== f.line).slice(0, 5);
  return {
    rule: OPEN_CORS,
    path: f.path,
    line: f.line,
    severity,
    confidence: f.sure ? "high" : "low",
    message: [
      (f.credentials ? WITH_COOKIES : WITHOUT)[f.trust],
      f.note,
      !f.sure && "This depends on a setting or on code that Palouse couldn't follow, so check what the live app does.",
      lines.length && `The same goes for line ${lines.join(", ")}.`,
      NAME_IT[f.kind],
      !f.credentials && "If every site is meant to read this, nothing has to change.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

const ORIGIN = "access-control-allow-origin";
/** The other header, set to true: in an object, a call, or a list of { key, value }. */
const CREDENTIALS =
  /access-control-allow-credentials["'`]\s{0,9}\]?\s{0,9}[:,=]\s{0,9}(["'`]?value["'`]?\s{0,9}:\s{0,9})?["'`]?true\b/i;
const uncommented = (text: string) => text.replace(/^\s{0,200}(\/\/|#|\*).*$/gm, "");
const allows = (text: string) => CREDENTIALS.test(uncommented(text));

/** Files for fonts and pictures are often meant for every site. */
const STATIC =
  /\.\(?(\w+\|)*(woff2?|ttf|otf|eot|css|js|mjs|svg|png|jpe?g|gif|webp|avif|ico|json|xml|txt|map)\b|\/(fonts?|_next\/static|static|assets|images?|img|media|\.well-known)(\/|$)/i;
/** Something only the developer's own computer runs. */
const TOOLS = /(^|\/)((vite|vitest|webpack|rspack|rollup|craco|playwright)\.config|setupProxy)\.[cm]?[jt]s$/;
/** Code that answers requests, and not a page that puts this header on a question by mistake. */
const SERVER =
  /\bnew (Next)?Response\b|\bNextResponse\b|\bResponse\.json\b|\bDeno\.serve\b|\bserve\(|["'](express|hono|fastify|koa|h3|node:https?|https?)["']|\bexport\s+(default\s+)?(async\s+)?(function|const)\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|handler|middleware|proxy|loader|action|onRequest)\b|\bexports\.handler\b|\b(res|reply|response|ctx|c)\.(setHeader|set|header|headers|writeHead|status)\b|\bstatusCode\b/;
const ASKING = /^(window\.)?(fetch|\$fetch|ofetch|axios|ky|got|superagent)\b|createClient$|\.ajax$/;

const isFn = (n: SyntaxNode) => isFunction(n) || n.name === "FunctionDefinition";
function outermost(node: SyntaxNode): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (let up = node.parent; up; up = up.parent) if (isFn(up)) found = up;
  return found;
}

class Finder {
  readonly found: Found[] = [];
  private readonly project: Project;
  private readonly routes: Route[];
  private readonly names: Names;
  private readonly js: JudgeJs;
  private readonly py: Judge;
  private readonly origins: Origins;
  constructor(project: Project, routes: Route[]) {
    this.project = project;
    this.routes = routes;
    this.names = new Names(project);
    this.js = new JudgeJs(this.names);
    this.py = new Judge(project);
    this.origins = new Origins(this.names, this.py);
  }

  private add(at: Place, trusted: Trusted | null, rest: Pick<Found, "kind" | "credentials" | "data" | "note">) {
    if (trusted) this.found.push({ ...trusted, ...rest, path: at.file.path, line: lineOf(at.file, at.node.from) });
  }

  /** Whether any route in the same language works with data. Middleware covers all of them, as far as we can tell. */
  private anyRoute(lang: Code["lang"], source: string | null = null) {
    return this.routes.some(
      (r) =>
        r.effect > 0 &&
        r.path.endsWith(".py") === (lang === "py") &&
        (!source || covers(source, r.name.split(" ").at(-1) ?? "", false) !== false),
    );
  }
  private effect({ file, node }: Place) {
    return file.lang === "py" ? this.py.judge({ file, node }).effect : this.js.judge({ file, node }).effect;
  }
  /** Whether the answer that gets this header holds data. */
  private hasData({ file, node }: Place): boolean {
    const fn = outermost(node);
    if (fn) {
      const text = textOf({ file, node: fn });
      const passes =
        /\bnext\(\s*\)|\bNextResponse\.next\b|\bcall_next\b|^\w[\w ]*def \w+\(\s*(response|resp|r|res)\s*(:[^)]*)?\)/;
      return passes.test(text) ? this.anyRoute(file.lang) : this.effect({ file, node: fn }) > 0;
    }
    // const corsHeaders = {...}, which handlers here and in other files use.
    let named: string | null = null;
    for (let up: SyntaxNode | null = node; up && !named; up = up.parent) {
      if (up.name === "VariableDeclaration") {
        const name = up.getChild("VariableDefinition");
        named = name && textOf({ file, node: name });
      } else if (up.name === "AssignStatement" && up.firstChild?.name === "VariableName")
        named = textOf({ file, node: up.firstChild });
    }
    return named ? this.usedWithData(file, named) : this.anyRoute(file.lang);
  }
  private usedWithData(from: Code, name: string): boolean {
    for (const file of this.project.files.values()) {
      if (file.lang !== from.lang || !file.text.includes(name)) continue;
      let data = false;
      walk(file.tree.topNode, (n) => {
        if (data) return false;
        if (n.name !== "VariableName" || textOf({ file, node: n }) !== name) return undefined;
        if (file !== from && file.lang === "js") {
          const module = lookUp(file, name, n.from)?.import?.module;
          if (!module || this.project.script(file, module) !== from) return undefined;
        }
        const fn = outermost(n);
        if (fn) data = this.effect({ file, node: fn }) > 0;
        return undefined;
      });
      if (data) return true;
    }
    return false;
  }

  /** The value beside the name of the header, however it was written. */
  private beside(file: Code, name: SyntaxNode): { value: SyntaxNode; source: string | null } | null {
    const parent = name.parent;
    const items = parent ? itemsOf(parent) : [];
    const after = items[items.findIndex((i) => i.from === name.from) + 1] ?? null;
    const plain = (value: SyntaxNode | null) => (value ? { value, source: null } : null);
    switch (parent?.name) {
      case "ArgList": {
        const callee = parent.parent?.firstChild;
        const does = callee ? textOf({ file, node: callee }) : "";
        return /(^|\.)(set|setHeader|header|append|add|setdefault)$/.test(does) ? plain(after) : null;
      }
      case "DictionaryExpression":
      case "ArrayExpression":
      case "TupleExpression":
        return plain(after);
      case "Subscript":
      case "MemberExpression": {
        const target = parent.name === "Subscript" ? parent.parent : parent;
        const set = target?.parent;
        const isSet =
          set?.firstChild?.from === target?.from && /^Assign(mentExpression|Statement)$/.test(set?.name ?? "");
        return isSet && set?.lastChild ? plain(set.lastChild) : null;
      }
      case "Property": {
        if (parent.firstChild?.from === name.from) return plain(parent.lastChild);
        // { key: "Access-Control-Allow-Origin", value: "*" }
        const own = property(file, parent.parent, "value");
        if (!own) return null;
        for (let up = parent.parent?.parent; up; up = up.parent) {
          const source = up.name === "ObjectExpression" ? property(file, up, "source") : null;
          if (source) return { value: own, source: stringOf({ file, node: source }) };
        }
        return plain(own);
      }
      default:
        return null;
    }
  }

  byHand(file: Code) {
    if (!/access-control-allow-origin/i.test(file.text) || TOOLS.test(file.path)) return;
    const isConfig = /(^|\/)next\.config\.[cm]?[jt]s$/.test(file.path);
    const isEdge = /(^|\/)supabase\/functions\//.test(file.path);
    const inServer =
      file.lang === "py" || isConfig || isEdge || SERVER.test(file.text) || /cors[^/]*$/i.test(file.path);
    if (!inServer) return;
    walk(file.tree.topNode, (n) => {
      if (n.name !== "String" && n.name !== "TemplateString") return undefined;
      if (stringOf({ file, node: n })?.toLowerCase() !== ORIGIN) return undefined;
      const beside = this.beside(file, n);
      if (!beside || (beside.source && STATIC.test(beside.source))) return undefined;
      let scope: SyntaxNode | null = null;
      for (let up = n.parent; up; up = up.parent) {
        // A page asking for something. The header does nothing there.
        if (up.name === "CallExpression" && file.lang === "js" && ASKING.test(nameOfCall(file, up))) return undefined;
        if (up.name === "ObjectExpression" || up.name === "DictionaryExpression" || up.name === "ArrayExpression")
          scope = up;
        if (isFn(up)) {
          scope = up;
          break;
        }
      }
      const at = { file, node: n };
      this.add(at, this.origins.header({ file, node: beside.value }), {
        kind: isConfig
          ? "config"
          : isEdge
            ? "supabase"
            : /(^|\/)(route|middleware|proxy)\.[cm]?[jt]sx?$|(^|\/)pages\/api\//.test(file.path)
              ? "next"
              : "code",
        credentials: allows(textOf({ file, node: scope ?? file.tree.topNode })),
        data: isConfig ? this.anyRoute("js", beside.source) || this.anyRoute("py", beside.source) : this.hasData(at),
      });
      return undefined;
    });
  }

  /** cors() from the Express package, and Hono's own. */
  scripts(file: Code) {
    if (!/["'](cors|(npm:|jsr:)?@?hono[/@][^"']*cors|npm:cors[^"']*)["']/.test(file.text)) return;
    walk(file.tree.topNode, (n) => {
      if (n.name !== "CallExpression" || !n.firstChild) return undefined;
      if (bare(n.firstChild).name !== "VariableName") return undefined;
      const module = this.names.packageOf({ file, node: n.firstChild });
      const library = /hono.*cors/.test(module ?? "") ? "hono" : /^(npm:)?cors(@|$)/.test(module ?? "") ? "cors" : null;
      if (!library) return undefined;
      // app.options("*", cors()) only repeats what app.use(cors()) says.
      const around = n.parent?.parent;
      if (around?.name === "CallExpression" && /\.options$/.test(nameOfCall(file, around))) return undefined;
      const [given] = itemsOf(n.getChild("ArgList"));
      const settings = given ? (this.names.value({ file, node: given }) ?? null) : null;
      if (given && settings?.node.name !== "ObjectExpression") return undefined;
      const origin = settings && this.setting(settings, "origin");
      const spread =
        settings && childrenOf(settings.node).some((c) => /^\.\.\./.test(textOf({ file: settings.file, node: c })));
      if (!origin && spread) return undefined;
      const trusted: Trusted | null = origin ? this.origins.option(origin, library) : { trust: "star", sure: true };
      const credentials = settings && this.setting(settings, "credentials");
      this.add({ file, node: n }, trusted, {
        kind: library,
        credentials: !!credentials && textOf(this.names.value(credentials) ?? credentials) === "true",
        data: this.anyRoute("js"),
        note: origin || !trusted ? undefined : "Without an origin setting, cors() allows every site.",
      });
      return undefined;
    });
  }
  /** One setting in an object, also when it's written in short: cors({ origin }). */
  private setting({ file, node }: Place, name: string): Place | null {
    for (const p of node.getChildren("Property")) {
      const key = p.firstChild;
      if (!key || textOf({ file, node: key }).replace(/^["']|["']$/g, "") !== name) continue;
      if (p.getChild("ParamList")) return { file, node: p };
      const known = p.lastChild?.from === key.from ? lookUp(file, name, key.from)?.value : null;
      return { file, node: known ?? p.lastChild ?? key };
    }
    return null;
  }

  python(file: Code) {
    if (!/CORSMiddleware|flask_cors/.test(file.text)) return;
    const isTrue = (n: SyntaxNode | undefined) =>
      !!n && textOf(this.py.value({ file, node: n }) ?? { file, node: n }) === "True";
    walk(file.tree.topNode, (n) => {
      const parts = n.name === "Decorator" ? n.getChildren("VariableName").map((p) => textOf({ file, node: p })) : [];
      const list = parts.length ? n.getChild("ArgList") : null;
      const call = list ? { name: parts.join("."), ...argsOf(file, list) } : callOf(file, n);
      if (!call) return undefined;
      const { args, named } = call;
      const spread = args.some((a) => a.name === "**" || a.prevSibling?.name === "**");
      const isStarlette = [call.name, ...args.slice(0, 1).map((a) => textOf({ file, node: a }))].some((t) =>
        /(^|\.)CORSMiddleware$/.test(t),
      );
      if (isStarlette) {
        const origins = this.list(file, named.get("allow_origins"), false);
        const pattern = named.get("allow_origin_regex");
        const source = pattern && stringOf(this.py.value({ file, node: pattern }) ?? { file, node: pattern });
        // Starlette compares the whole address with the pattern.
        const matches = source ? patternTrust(source, true) : null;
        const found = worst([origins, matches && { trust: matches, sure: true }]);
        const credentials = isTrue(named.get("allow_credentials"));
        const sendsBack = found?.trust === "star" && credentials;
        this.add({ file, node: n }, sendsBack ? { ...found, trust: "any" } : found, {
          kind: "fastapi",
          credentials,
          data: this.anyRoute("py"),
          note: sendsBack
            ? 'With allow_credentials on, FastAPI doesn\'t send "*". It sends back the address of whoever is asking, which browsers accept.'
            : undefined,
        });
        return undefined;
      }
      const isFlask =
        /(^|\.)(CORS|cross_origin|init_app)$/.test(call.name) &&
        (this.py.importedFrom(file, call.name, n.from) === "flask_cors" ||
          (/\.init_app$/.test(call.name) && /flask_cors/.test(this.madeBy(file, n) ?? "")));
      if (!isFlask) return undefined;
      // cors = CORS() is set up later, by cors.init_app(app).
      if (/CORS$/.test(call.name) && !args.length && !named.size) return undefined;
      const inConfig = (name: string) =>
        [...this.project.files.values()].some((f) => f.lang === "py" && uncommented(f.text).includes(name));
      const sets: Map<string, SyntaxNode>[] = [];
      const resources = named.get("resources");
      const byAddress = resources && (this.py.value({ file, node: resources }) ?? { file, node: resources });
      if (byAddress?.file === file && byAddress.node.name === "DictionaryExpression")
        for (const own of pairs(file, byAddress.node).values())
          if (own.name === "DictionaryExpression") sets.push(pairs(file, own));
      for (const own of sets.length ? sets : [new Map<string, SyntaxNode>()]) {
        const origins = own.get("origins") ?? named.get("origins");
        if (!origins && (spread || inConfig("CORS_ORIGINS") || (!sets.length && inConfig("CORS_RESOURCES")))) continue;
        const found: Trusted | null = origins ? this.list(file, origins, true) : { trust: "star", sure: true };
        const credentials =
          isTrue(own.get("supports_credentials") ?? named.get("supports_credentials")) ||
          [...this.project.files.values()].some(
            (f) => f.lang === "py" && /CORS_SUPPORTS_CREDENTIALS["'\]\s]{0,9}=\s{0,9}True/.test(uncommented(f.text)),
          );
        const sendsBack = found?.trust === "star" && credentials;
        this.add({ file, node: n }, sendsBack ? { ...found, trust: "any" } : found, {
          kind: "flask",
          credentials,
          data: n.name === "Decorator" && n.parent ? this.decorated(file, n.parent) : this.anyRoute("py"),
          note: sendsBack
            ? 'With supports_credentials on, Flask-CORS doesn\'t send "*". It sends back the address of whoever is asking, which browsers accept.'
            : origins || !found
              ? undefined
              : "Without an origins setting, Flask-CORS allows every site.",
        });
      }
      return undefined;
    });
  }
  private madeBy(file: Code, call: SyntaxNode): string | null {
    const object = call.firstChild?.firstChild;
    const made = object && this.py.value({ file, node: object });
    const how = made && callOf(made.file, made.node);
    return how ? this.py.importedFrom(made.file, how.name, made.node.from) : null;
  }
  private decorated(file: Code, node: SyntaxNode) {
    const fn = node.getChild("FunctionDefinition");
    return !!fn && this.effect({ file, node: fn }) > 0;
  }
  /** A list of origins in Python, where "*" anywhere in it stands for every site. */
  private list(file: Code, node: SyntaxNode | undefined, patterns: boolean): Trusted | null {
    if (!node) return null;
    const at = this.py.value({ file, node }) ?? { file, node };
    if (!/^(Array|Tuple|Set)Expression$/.test(at.node.name)) {
      const text = stringOf(at);
      if (text !== null) return one(text, patterns);
      const setting = /(getenv|environ\.get)\(\s*["']\w+["']\s*,\s*["']\*["']\s*\)/.test(textOf(at).slice(0, 500));
      return setting ? { trust: "star", sure: false } : this.origins.header(at);
    }
    return worst(
      itemsOf(at.node).map((i) => {
        const text = stringOf(this.py.value({ file: at.file, node: i }) ?? { file: at.file, node: i });
        return text === null ? null : one(text, patterns);
      }),
    );
  }

  hosts(rules: HostRule[]) {
    for (const r of rules) {
      const origin = r.headers.find((h) => h.name === ORIGIN);
      if (!origin || (r.source && STATIC.test(r.source))) continue;
      const value = origin.value.trim();
      if (value !== "*" && value !== "null") continue;
      const source = r.host === "vercel" ? r.source : (r.source?.replace(/\*$/, "(.*)") ?? null);
      this.found.push({
        trust: value === "*" ? "star" : "null",
        sure: true,
        kind: r.host,
        path: r.path,
        line: origin.line,
        credentials: r.headers.some(
          (h) => h.name === "access-control-allow-credentials" && /^\s*true\s*$/i.test(h.value),
        ),
        data: this.anyRoute("js", source) || this.anyRoute("py", source),
      });
    }
  }
}
function one(text: string, patterns: boolean): Trusted | null {
  if (text === "*" || (patterns && text === ".*")) return { trust: "star", sure: true };
  if (text === "null") return { trust: "null", sure: true };
  // Flask-CORS reads anything with these signs in it as a pattern, for the whole address.
  const found = patterns && /[*\\\]?$^[()]/.test(text) ? patternTrust(text, true) : null;
  return found && { trust: found, sure: true };
}
function property(file: Code, node: SyntaxNode | null | undefined, name: string): SyntaxNode | null {
  for (const p of node?.getChildren("Property") ?? [])
    if (p.firstChild && textOf({ file, node: p.firstChild }).replace(/^["']|["']$/g, "") === name) return p.lastChild;
  return null;
}
function pairs(file: Code, dictionary: SyntaxNode): Map<string, SyntaxNode> {
  const found = new Map<string, SyntaxNode>();
  const items = itemsOf(dictionary);
  for (let i = 0; i + 1 < items.length; i += 2) {
    const [key, value] = [items[i], items[i + 1]];
    if (key && value) found.set(stringOf({ file, node: key }) ?? `#${i}`, value);
  }
  return found;
}

export function openCors(project: Project, routes: Route[], rules: HostRule[]): Hit[] {
  const finder = new Finder(project, routes);
  for (const file of project.files.values()) {
    finder.byHand(file);
    if (file.lang === "js") finder.scripts(file);
    else finder.python(file);
  }
  finder.hosts(rules);
  // The same mistake in one file is one thing to fix.
  const groups = new Map<string, Found[]>();
  for (const f of finder.found) {
    const key = JSON.stringify([f.path, f.kind, f.trust, f.credentials]);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.values()].flatMap((all) => {
    const [first] = all.toSorted(
      (a, b) => Number(b.data) - Number(a.data) || Number(b.sure) - Number(a.sure) || a.line - b.line,
    );
    return first
      ? [
          toHit(
            first,
            all.map((f) => f.line),
          ),
        ]
      : [];
  });
}
