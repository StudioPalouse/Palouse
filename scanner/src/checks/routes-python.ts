import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, itemsOf, lineOf, type Place, type Project, stringOf, textOf, walk } from "./code.ts";
import {
  better,
  type Check,
  joinPath,
  most,
  NOTHING,
  type Route,
  soundsLikeCheck,
  type Verdict,
  weaker,
} from "./signs.ts";

/** Finds what answers requests in FastAPI and Flask, and whether anything checks who's asking. */
type Outside = Pick<Verdict, "check" | "hint">;
const NONE: Outside = { check: "no", hint: null };

const REFUSES =
  /(^|\.)(jwt\.decode|verify_id_token|verify_oauth2_token|verify_firebase_token|verify_session_cookie|construct_event|verify_jwt_in_request|validate_token|decode_token)$/;
const WHO =
  /(^|\.)(compare_digest|get_jwt_identity|get_jwt|verify_signature|check_password_hash|authenticate_request|is_authenticated)$|\.auth\.(get_user|get_claims)$/;
const WHO_TEXT =
  /\bcurrent_user\b|\b(flask_)?session\s*(\.get\(|\[)\s*["'](user|user_?id|uid|username|email|account|logged_?in|authenticated|is_?admin|admin|google_id|profile)["']|["'](user|user_?id|uid|username|email|account|logged_?in|authenticated|is_?admin|admin|google_id|profile)["']\s+(not\s+)?in\s+(flask_)?session\b|\bg\.(user|current_user|user_id)\b|\brequest\.(state\.)?(user|user_id|current_user)\b/i;
const GIVEN = /\b(request|websocket|ws)\.(headers|cookies|authorization)\b/;
const SECRET =
  /\bos\.(environ|getenv)\b|\b(settings|config|cfg|conf|Config|app\.config)\b[.[(]?.*(key|secret|token|password)/i;
const SAYS_NO =
  /\b(401|403|1008)\b|HTTP_40[13]|\bUnauthorized\b|\bForbidden\b|\bNotAuthenticated\b|\braise\s+\w*(Auth|Permission|Credential|AccessDenied)\w*/;
/** FastAPI's own. They read a key or token from the request, and leave checking it to someone else. */
const SECURITY =
  /^(HTTPBearer|HTTPBasic|HTTPDigest|OAuth2PasswordBearer|OAuth2AuthorizationCodeBearer|OAuth2|OpenIdConnect|APIKeyHeader|APIKeyCookie|APIKeyQuery|Security\w*)$/;
const DECORATORS =
  /^(login_required|jwt_required|fresh_jwt_required|auth_required|requires_auth|token_required|roles_required|roles_accepted|permission_required|admin_required|(\w*auth\w*)\.login_required|\w+\.require(_oauth)?|authenticated|requires)$/;
const QUERIES =
  /^(execute|executemany|executescript|query|add|add_all|commit|merge|delete|insert|insert_one|insert_many|update|update_one|update_many|delete_one|delete_many|find|find_one|fetch_all|fetch_one|fetchall|fetchone|scalars|scalar|save|create|upsert|rpc|system|popen|Popen|check_output|check_call|send_message|sendmail|filter|filter_by|bulk_create)$/;
const NOT_DATA =
  /^(json|re|os\.path|logging|logger|log|random|datetime|time|math|str|dict|set|list|params|headers|hashlib|response|request|app|router)\b/i;
const VERBS = ["get", "post", "put", "patch", "delete", "route", "api_route", "websocket"];

type Known = {
  from: number;
  to: number;
  value: SyntaxNode | null;
  import: { dots: number; module: string; name: string | null } | null;
};
type FileNames = Map<string, Known[]>;
const known = new WeakMap<Code, FileNames>();
function namesOf(file: Code): FileNames {
  const old = known.get(file);
  if (old) return old;
  const names: FileNames = new Map();
  known.set(file, names);
  const top = file.tree.topNode;
  const add = (name: string, scope: SyntaxNode, value: SyntaxNode | null, from: Known["import"] = null) =>
    names.set(name, [...(names.get(name) ?? []), { from: scope.from, to: scope.to, value, import: from }]);
  const scopeOf = (n: SyntaxNode) => {
    for (let up = n.parent; up; up = up.parent)
      if (up.name === "FunctionDefinition" || up.name === "ClassDefinition") return up;
    return top;
  };
  walk(top, (n) => {
    if (n.name === "ImportStatement") {
      const text = textOf({ file, node: n })
        .replace(/\\\n|[()]|#[^\n]*/g, " ")
        .replace(/\s+/g, " ");
      const from = /^from (\.*) ?([\w.]*) import (.+)$/.exec(text);
      for (const item of (from?.[3] ?? text.replace(/^import /, "")).split(",")) {
        const [, name = "", as] = /^\s*([\w.]+)(?: as (\w+))?\s*$/.exec(item) ?? [];
        if (!name) continue;
        if (from) add(as ?? name, scopeOf(n), null, { dots: from[1]?.length ?? 0, module: from[2] ?? "", name });
        else add(as ?? name, scopeOf(n), null, { dots: 0, module: name, name: null });
      }
      return false;
    }
    if (n.name === "FunctionDefinition" || n.name === "ClassDefinition") {
      const name = n.getChild("VariableName");
      if (name) add(textOf({ file, node: name }), scopeOf(n), n);
    }
    if (n.name === "AssignStatement" && n.firstChild?.name === "VariableName") {
      const value = n.getChild("AssignOp")?.nextSibling;
      if (value) add(textOf({ file, node: n.firstChild }), scopeOf(n), value);
    }
    return undefined;
  });
  return names;
}
export const lookUp = (file: Code, name: string, at: number) =>
  (namesOf(file).get(name) ?? [])
    .filter((d) => d.from <= at && at <= d.to)
    .reduce<Known | null>((best, d) => (!best || d.to - d.from <= best.to - best.from ? d : best), null);

type Call = { name: string; args: SyntaxNode[]; named: Map<string, SyntaxNode> };
/** The arguments of a call, with the ones that have a name apart. */
export function argsOf(file: Code, list: SyntaxNode | null): Omit<Call, "name"> {
  const [args, named]: [SyntaxNode[], Map<string, SyntaxNode>] = [[], new Map()];
  const all = childrenOf(list ?? file.tree.topNode).filter((c) => !["(", ")", "Comment"].includes(c.name));
  for (let i = 0; list && i < all.length; i++) {
    const [n, next, value] = [all[i], all[i + 1], all[i + 2]];
    if (!n || n.name === ",") continue;
    if (n.name === "VariableName" && next?.name === "AssignOp" && value) {
      named.set(textOf({ file, node: n }), value);
      i += 2;
    } else args.push(n);
  }
  return { args, named };
}
export const callOf = (file: Code, node: SyntaxNode): Call | null =>
  node.name === "CallExpression" && node.firstChild
    ? { name: textOf({ file, node: node.firstChild }).replace(/\s+/g, ""), ...argsOf(file, node.getChild("ArgList")) }
    : null;
type Param = { name: string; type: SyntaxNode | null; value: SyntaxNode | null };
function paramsOf(file: Code, fn: SyntaxNode): Param[] {
  const params: Param[] = [];
  const list = fn.getChild("ParamList");
  for (const c of list ? childrenOf(list) : []) {
    if (c.name === "VariableName" && c.prevSibling?.name !== "AssignOp")
      params.push({ name: textOf({ file, node: c }), type: null, value: null });
    const last = params.at(-1);
    if (!last) continue;
    if (c.name === "TypeDef") last.type = c;
    if (c.name === "AssignOp") last.value = c.nextSibling;
  }
  return params;
}

const MAX_DEPTH = 40;
export class Judge {
  readonly project: Project;
  private readonly done = new Map<string, Verdict>();
  constructor(project: Project) {
    this.project = project;
  }

  /** Where a name's value is written, in this file or another one of the app's. */
  value(at: Place, steps = 0): Place | null {
    if (steps > 12) return null;
    const { file, node } = at;
    if (node.name === "VariableName") {
      const found = lookUp(file, textOf(at), node.from);
      if (!found) return null;
      if (found.value) return this.value({ file, node: found.value }, steps + 1) ?? { file, node: found.value };
      if (!found.import?.name) return null;
      const { dots, module, name } = found.import;
      const next = this.project.module(file, dots, module);
      return next && this.named(next, name, steps + 1);
    }
    if (node.name === "MemberExpression" && node.firstChild) {
      const name = node.getChild("PropertyName");
      const module = this.moduleOf(file, node.firstChild);
      return name && module ? this.named(module, textOf({ file, node: name }), steps + 1) : null;
    }
    return { file, node };
  }
  private named(file: Code, name: string, steps: number): Place | null {
    const found = lookUp(file, name, file.tree.topNode.from);
    if (!found) return null;
    if (found.value) return this.value({ file, node: found.value }, steps + 1) ?? { file, node: found.value };
    if (!found.import?.name) return null;
    const next = this.project.module(file, found.import.dots, found.import.module);
    return next && next !== file ? this.named(next, found.import.name, steps + 1) : null;
  }
  private moduleOf(file: Code, node: SyntaxNode): Code | null {
    const text = textOf({ file, node });
    const found = lookUp(file, text, node.from)?.import;
    if (!found) return null;
    const { dots, module, name } = found;
    return this.project.module(file, dots, [module, name].filter(Boolean).join("."));
  }
  importedFrom(file: Code, name: string, at: number): string | null {
    const found = lookUp(file, name.split(".")[0] ?? "", at)?.import;
    return found && !this.project.module(file, found.dots, found.module) ? found.module : null;
  }

  judge(at: Place, depth = 0): Verdict {
    const key = `${at.file.path}:${at.node.from}`;
    const old = this.done.get(key);
    if (old) return old;
    if (depth > MAX_DEPTH) return NOTHING;
    this.done.set(key, NOTHING);
    const verdict = this.read(at, depth);
    this.done.set(key, verdict);
    return verdict;
  }

  private read({ file, node: fn }: Place, depth: number): Verdict {
    const text = (node: SyntaxNode) => textOf({ file, node });
    const kinds = new Map<string, "who" | "given" | "looked" | "secret">();
    const whole = text(fn);
    const saysNo = SAYS_NO.test(whole);
    let check: Check = "no";
    let hint: string | null = null;
    let effect: Verdict["effect"] = 0;
    let who = false;
    let refuses = saysNo;
    const maybe = (what: string) => {
      if (check === "no") check = "maybe";
      hint ??= what.replace(/\s+/g, " ").slice(0, 80);
    };
    // Also what a function inside asks for, as in require_role("admin").
    const params: Param[] = [];
    walk(fn, (n) => {
      if (n.name === "FunctionDefinition") params.push(...paramsOf(file, n));
      return undefined;
    });
    for (const p of params) {
      for (const dependency of this.dependencies(file, [p.type, p.value])) {
        const v = this.dependency(dependency, depth + 1);
        if (v.check === "yes") {
          check = "yes";
          refuses = true;
        } else if (v.who) kinds.set(p.name, "who");
        else if (v.check === "maybe") {
          kinds.set(p.name, "given");
          maybe(v.hint ?? text(dependency.node));
        }
      }
      if (/^(\w+_)?(token|api_?key|authorization|credentials)$/i.test(p.name) && !kinds.has(p.name))
        kinds.set(p.name, "given");
      if (p.value && /^(Header|Cookie)\(/.test(text(p.value))) kinds.set(p.name, "given");
      else if (p.type && /\b(Header|Cookie)\(/.test(text(p.type))) kinds.set(p.name, "given");
    }

    const kindsOf = (node: SyntaxNode) => {
      const all = new Set<string>();
      const givenAt: number[] = [];
      const lookups: SyntaxNode[] = [];
      const own = text(node);
      if (WHO_TEXT.test(own)) all.add("who");
      if (SECRET.test(own)) all.add("secret");
      walk(node, (n) => {
        if (n.name === "VariableName") {
          const kind = kinds.get(text(n));
          if (kind) all.add(kind);
          else if (/secret|token|password|key/i.test(text(n))) {
            const value = this.value({ file, node: n });
            if (value && SECRET.test(textOf(value).slice(0, 300))) all.add("secret");
          }
          if (kind === "given") givenAt.push(n.from);
        }
        if (n.name === "MemberExpression" && GIVEN.test(text(n).slice(0, 200))) {
          all.add("given");
          givenAt.push(n.from);
        }
        const call = callOf(file, n);
        if (call) {
          const called = this.called({ file, node: n }, depth);
          if (called ? called.who || called.check === "yes" : WHO.test(call.name) || REFUSES.test(call.name))
            all.add("who");
          const list = n.getChild("ArgList");
          if (
            list &&
            !/\.(get|replace|split|strip|startswith|lower|encode|removeprefix)$|^(str|len|bool)$/.test(call.name)
          )
            lookups.push(list);
        }
        return undefined;
      });
      if (lookups.slice(0, 200).some((l) => givenAt.some((at) => l.from <= at && at < l.to))) all.add("looked");
      return all;
    };
    const compares = (condition: SyntaxNode) => {
      let found = false;
      walk(condition, (n) => {
        if (n.name === "BinaryExpression" && n.getChild("CompareOp") && n.firstChild && n.lastChild) {
          const [a, b] = [n.firstChild, n.lastChild];
          const fixed = (x: SyntaxNode) => /^(String|Number|None|Boolean)$/.test(x.name);
          found ||= kindsOf(a).has("secret") ? !fixed(b) : kindsOf(b).has("secret") && !fixed(a);
        }
        return undefined;
      });
      return found;
    };
    const callsIn = (node: SyntaxNode) => {
      const names: string[] = [];
      walk(node, (n) => {
        const call = callOf(file, n);
        if (call) names.push(call.name);
        return undefined;
      });
      return names;
    };
    const decide = (condition: SyntaxNode) => {
      const k = kindsOf(condition);
      if (k.has("who")) check = "yes";
      else if (k.has("secret") && compares(condition)) check = "yes";
      else if (k.has("looked") && saysNo) check = "yes";
      else if (k.has("given") && saysNo) maybe(text(condition));
      else {
        const asked = callsIn(condition).find(soundsLikeCheck);
        if (asked) maybe(asked);
      }
    };

    walk(fn, (n) => {
      switch (n.name) {
        case "AssignStatement": {
          const value = n.getChild("AssignOp")?.nextSibling;
          if (!value) break;
          const k = kindsOf(value);
          const kind = (["who", "looked", "given", "secret"] as const).find((x) => k.has(x));
          if (!kind) break;
          for (let c = n.firstChild; c && c.name !== "AssignOp"; c = c.nextSibling)
            if (c.name === "VariableName") kinds.set(text(c), kind);
          break;
        }
        case "IfStatement":
        case "WhileStatement":
          for (const c of childrenOf(n)) {
            const condition = /^(if|elif|while)$/.test(c.name) ? c.nextSibling : null;
            if (!condition) continue;
            decide(condition);
            // Whatever it asks, the answer can be a 401 or 403.
            const then = condition.nextSibling;
            if (then && check === "no" && SAYS_NO.test(text(then).slice(0, 600))) maybe(text(condition));
          }
          break;
        case "AssertStatement":
        case "ConditionalExpression":
          decide(n);
          break;
        case "RaiseStatement":
          refuses = true;
          break;
        case "ReturnStatement": {
          const value = n.firstChild?.nextSibling;
          if (!value) break;
          const k = kindsOf(value);
          if (k.has("who") || k.has("looked") || (k.has("secret") && compares(value))) who = true;
          break;
        }
        case "CallExpression": {
          const call = callOf(file, n);
          if (!call) break;
          const last = call.name.split(".").at(-1) ?? "";
          if (/^(abort|redirect)$/.test(last)) refuses = true;
          const called = this.called({ file, node: n }, depth);
          if (called) {
            effect = most(effect, called.effect);
            if (called.check === "yes" && called.refuses) {
              check = "yes";
              refuses = true;
            } else if (called.check === "yes" || called.who) {
              who = true;
              maybe(call.name);
            } else if (called.check === "maybe") maybe(called.hint ?? call.name);
            break;
          }
          if (REFUSES.test(call.name)) {
            if (/verify_signature["']\s*:\s*False/.test(text(n))) maybe("a token that nobody verifies");
            else {
              check = "yes";
              refuses = true;
            }
            break;
          }
          if (WHO.test(call.name)) {
            who = true;
            maybe(call.name);
            break;
          }
          if (
            soundsLikeCheck(call.name) &&
            !/^(set|create|get_?session|session)/i.test(last) &&
            !/session\.|HTTP|Session/.test(call.name)
          )
            maybe(call.name);
          if (/^send_(file|static_file|from_directory)$/.test(last)) effect = most(effect, 1);
          else if (/^(open|urlopen)$|^(requests|httpx|urllib|aiohttp|boto3|\w*client)\./.test(call.name))
            effect = most(effect, 1);
          else if (
            /^(subprocess|openai|anthropic|\w*[dD][bB]|cursor|conn\w*|session|supabase|collection)\b/.test(call.name)
          )
            effect = 2;
          else if (QUERIES.test(last) && call.name.includes(".") && !NOT_DATA.test(call.name)) effect = 2;
          else if (
            /^(create|update|delete|remove|add|insert|save|store|send|upload|publish|generate|process|run)_/.test(last)
          )
            effect = 2;
          else if (/^(get|list|load|find|fetch|read|search)_/.test(last)) effect = most(effect, 1);
          break;
        }
      }
      return undefined;
    });
    if ((check as Check) === "yes") hint = null;
    return { check, hint, effect, who, refuses };
  }

  private called({ file, node }: Place, depth: number): Verdict | null {
    const target = node.firstChild && this.value({ file, node: node.firstChild });
    return target?.node.name === "FunctionDefinition" ? this.judge(target, depth + 1) : null;
  }

  /** Every Depends(x) and Security(x) in these, also through a shared type such as CurrentUser. */
  dependencies(file: Code, nodes: (SyntaxNode | null | undefined)[], steps = 0): Place[] {
    const found: Place[] = [];
    for (const node of nodes) {
      if (!node) continue;
      walk(node, (n) => {
        const call = callOf(file, n);
        if (call && /(^|\.)(Depends|Security)$/.test(call.name)) {
          const target = call.args[0] ?? call.named.get("dependency");
          if (target) found.push({ file, node: target });
          return false;
        }
        if (n.name === "VariableName" && steps < 3 && /TypeDef|Subscript|MemberExpression/.test(n.parent?.name ?? "")) {
          const alias = this.value({ file, node: n });
          if (alias && alias.node.name === "MemberExpression" && /^(\w+\.)?Annotated\b/.test(textOf(alias)))
            found.push(...this.dependencies(alias.file, [alias.node], steps + 1));
        }
        return undefined;
      });
    }
    return found;
  }

  /** What a dependency does. One that only reads a token, without checking it, is a maybe. */
  dependency(at: Place, depth = 0): Verdict {
    if (depth > MAX_DEPTH) return NOTHING;
    const target = this.value(at) ?? at;
    const { file, node } = target;
    const call = callOf(file, node);
    const name = (call?.name ?? textOf(target)).slice(0, 200);
    const last = name.split(".").at(-1) ?? "";
    if (SECURITY.test(last)) return { ...NOTHING, check: "maybe", hint: last };
    if (node.name === "FunctionDefinition") {
      const v = this.judge(target, depth);
      if (v.check === "yes") return v.refuses ? v : { ...v, check: "maybe", who: true, hint: textOf(at).slice(0, 80) };
      return v;
    }
    if (node.name === "ClassDefinition") return this.method(target, "__call__", depth) ?? NOTHING;
    if (call && node.firstChild) {
      // require_role("admin"), or an object of a class with __call__.
      if (/(^|\.)current_user$/.test(call.name)) return { ...NOTHING, check: "yes", refuses: true };
      const made = this.value({ file, node: node.firstChild });
      if (made?.node.name === "ClassDefinition") {
        const v = this.method(made, "__call__", depth);
        if (v) return v;
        const parents = made.node.getChild("ArgList");
        if (parents && itemsOf(parents).some((p) => SECURITY.test(textOf({ file: made.file, node: p }))))
          return { ...NOTHING, check: "maybe", hint: last };
      }
      if (made?.node.name === "FunctionDefinition") return this.judge(made, depth);
    }
    return soundsLikeCheck(name) ? { ...NOTHING, check: "maybe", hint: name.slice(0, 80) } : NOTHING;
  }
  private method(at: Place, name: string, depth: number): Verdict | null {
    let found: SyntaxNode | null = null;
    walk(at.node, (n) => {
      if (n.name === "FunctionDefinition" && textOf({ file: at.file, node: n.getChild("VariableName") ?? n }) === name)
        found ??= n;
      return undefined;
    });
    return found && this.judge({ file: at.file, node: found }, depth);
  }

  /** A decorator on a Flask or FastAPI handler. */
  decorator(file: Code, node: SyntaxNode): Outside {
    const parts = node.getChildren("VariableName");
    const [first, second] = parts;
    if (!first) return NONE;
    const module = second && parts.length === 2 ? this.moduleOf(file, first) : null;
    const target = second
      ? module && this.named(module, textOf({ file, node: second }), 0)
      : this.value({ file, node: first });
    if (target?.node.name === "FunctionDefinition") {
      const v = this.judge(target);
      return v.check === "yes" && !v.refuses ? NONE : v;
    }
    const name = parts.map((p) => textOf({ file, node: p })).join(".");
    if (DECORATORS.test(name)) return { check: "yes", hint: null };
    return soundsLikeCheck(name) ? { check: "maybe", hint: name.slice(0, 80) } : NONE;
  }
}

type AppKey = string;
type App = {
  kind: "fastapi" | "flask";
  prefix: string;
  guards: (() => Outside)[];
  parents: { key: AppKey; prefix: string; guards: (() => Outside)[] }[];
};

export function routesInPython(project: Project): Route[] {
  const files = [...project.files.values()].filter(
    (f) => f.lang === "py" && /\b(fastapi|flask|FastAPI|APIRouter|Flask|Blueprint)\b/.test(f.text),
  );
  const judge = new Judge(project);
  const apps = new Map<AppKey, App>();
  const KIND = /(^|\.)(FastAPI|APIRouter|Flask|Blueprint|APIBlueprint)$/;
  /** Also through a class of the app's own that builds on one of them. */
  const kindOf = (file: Code, name: string, call: SyntaxNode, steps = 0): string | undefined => {
    const direct = KIND.exec(name)?.[2];
    if (direct || steps > 3 || !call.firstChild) return direct;
    const made = judge.value({ file, node: steps ? call : call.firstChild });
    if (made?.node.name !== "ClassDefinition") return undefined;
    for (const base of itemsOf(made.node.getChild("ArgList"))) {
      const found = kindOf(made.file, textOf({ file: made.file, node: base }), base, steps + 1);
      if (found) return found;
    }
    return undefined;
  };
  /** The app, router or blueprint that a name stands for. */
  const appOf = (file: Code, node: SyntaxNode): { key: AppKey; app: App } | null => {
    const at = judge.value({ file, node });
    const call = at && callOf(at.file, at.node);
    const kind = call && at && kindOf(at.file, call.name, at.node);
    if (!at || !call || !kind) return null;
    const key = `${at.file.path}:${at.node.from}`;
    const old = apps.get(key);
    if (old) return { key, app: old };
    const prefix = call.named.get("prefix") ?? call.named.get("url_prefix");
    const app: App = {
      kind: /Flask|Blueprint/.test(kind) ? "flask" : "fastapi",
      prefix: (prefix && stringOf({ file: at.file, node: prefix })) ?? "",
      guards: [depends(at.file, call.named.get("dependencies"))],
      parents: [],
    };
    apps.set(key, app);
    return { key, app };
  };
  const depends = (file: Code, list: SyntaxNode | undefined) => () =>
    judge.dependencies(file, [list]).reduce<Outside>((best, d) => better<Outside>(best, judge.dependency(d)), NONE);
  /** A function that runs before every request has to turn people away itself. */
  const runsBefore = (file: Code, fn: SyntaxNode) => (): Outside => {
    // Its own decorators run before it does: @bp.before_request, then @login_required.
    const own = fn.parent?.name === "DecoratedStatement" ? fn.parent.getChildren("Decorator") : [];
    const around = own.reduce<Outside>((best, d) => better<Outside>(best, judge.decorator(file, d)), NONE);
    if (around.check !== "no") return around;
    // These answer 401 or 429 for reasons of their own.
    const name = textOf({ file, node: fn.getChild("VariableName") ?? fn });
    if (/rate|limit|throttl|cors|csrf|log(?!in)|metric/i.test(name)) return NONE;
    const v = judge.judge({ file, node: fn });
    if (v.check === "no" || !v.refuses) return NONE;
    // It names pages, so some of them are let through or are the only ones checked.
    return /\.(path|endpoint)\b|\burl_rule\b/.test(textOf({ file, node: fn })) && v.check === "yes"
      ? { check: "maybe", hint: name.slice(0, 80) }
      : v;
  };

  type Found = {
    app: AppKey;
    file: Code;
    fn: SyntaxNode;
    at: SyntaxNode;
    verb: string;
    path: string;
    own: () => Outside;
  };
  const found: Found[] = [];
  for (const file of files) {
    walk(file.tree.topNode, (n) => {
      const call = callOf(file, n);
      const callee = n.firstChild;
      if (call && callee?.name === "MemberExpression" && callee.firstChild) {
        const verb = call.name.split(".").at(-1) ?? "";
        if (["include_router", "register_blueprint", "before_request", "add_middleware"].includes(verb)) {
          const on = appOf(file, callee.firstChild);
          const first = call.args[0] ?? call.named.get("router");
          if (!on || !first) return undefined;
          if (verb === "before_request") {
            const fn = judge.value({ file, node: first });
            if (fn?.node.name === "FunctionDefinition") on.app.guards.push(runsBefore(fn.file, fn.node));
          } else if (verb === "add_middleware") {
            const made = judge.value({ file, node: first });
            if (made?.node.name === "ClassDefinition") on.app.guards.push(runsBefore(made.file, made.node));
            else if (/auth/i.test(textOf({ file, node: first })))
              on.app.guards.push(() => ({ check: "maybe", hint: textOf({ file, node: first }).slice(0, 80) }));
          } else {
            const child = appOf(file, first);
            const prefix = call.named.get("prefix") ?? call.named.get("url_prefix");
            child?.app.parents.push({
              key: on.key,
              prefix: (prefix && stringOf({ file, node: prefix })) ?? "",
              guards: [depends(file, call.named.get("dependencies"))],
            });
          }
        }
        return undefined;
      }
      if (n.name !== "DecoratedStatement") return undefined;
      const fn = n.getChild("FunctionDefinition");
      if (!fn) return undefined;
      const decorators = n.getChildren("Decorator");
      for (const [i, d] of decorators.entries()) {
        const parts = d.getChildren("VariableName");
        const [object, property] = [parts[0], parts[1]];
        if (!object || !property || parts.length !== 2) continue;
        const verb = textOf({ file, node: property });
        const on =
          VERBS.includes(verb) || /^(before_request|before_app_request|middleware)$/.test(verb)
            ? appOf(file, object)
            : null;
        if (!on) continue;
        if (!VERBS.includes(verb)) {
          on.app.guards.push(runsBefore(file, fn));
          continue;
        }
        const { args, named } = argsOf(file, d.getChild("ArgList"));
        const path = args[0] ?? named.get("path") ?? named.get("rule");
        const methods = named.get("methods");
        const listed = methods
          ? textOf({ file, node: methods })
              .toUpperCase()
              .match(/[A-Z]+/g)
          : null;
        found.push({
          app: on.key,
          file,
          fn,
          at: d,
          verb:
            verb === "websocket"
              ? "WEBSOCKET"
              : /route/.test(verb)
                ? (listed ?? ["GET"]).join(" and ")
                : verb.toUpperCase(),
          path: (path && stringOf({ file, node: path })) ?? "",
          own: () => {
            // Python applies the lowest one first, so only what's below the route line guards the route.
            const below = decorators
              .slice(i + 1)
              .reduce<Outside>((best, x) => better<Outside>(best, judge.decorator(file, x)), NONE);
            return better<Outside>(below, depends(file, named.get("dependencies"))());
          },
        });
      }
      return undefined;
    });
  }

  const before = (key: AppKey, path: string, seen: AppKey[] = []): { outside: Outside; full: string } => {
    const app = apps.get(key);
    if (!app || seen.includes(key) || seen.length > 8) return { outside: NONE, full: path };
    let best = app.guards.reduce<Outside>((b, g) => better<Outside>(b, g()), NONE);
    let full = joinPath(app.prefix, path);
    let least: Outside | null = null;
    for (const p of app.parents) {
      const above = before(p.key, joinPath(p.prefix, full), [...seen, key]);
      const here = p.guards.reduce<Outside>((b, g) => better<Outside>(b, g()), above.outside);
      if (!least) full = above.full;
      least = least ? weaker<Outside>(least, here) : here;
    }
    if (least) best = better<Outside>(best, least);
    return { outside: best, full };
  };
  return found.map((f): Route => {
    const inside = judge.judge({ file: f.file, node: f.fn });
    const { outside, full } = before(f.app, f.path);
    const best = [f.own(), outside].reduce<Outside>((b, o) => better<Outside>(b, o), inside);
    return {
      framework: apps.get(f.app)?.kind ?? "fastapi",
      path: f.file.path,
      line: lineOf(f.file, f.at.from),
      name: `${f.verb} ${full}`,
      changes: !/^(GET|HEAD|WEBSOCKET)$/.test(f.verb),
      check: best.check,
      hint: best.hint,
      effect: inside.effect,
    };
  });
}
