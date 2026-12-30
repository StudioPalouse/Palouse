import type { SyntaxNode } from "@lezer/common";
import { type Code, childrenOf, itemsOf, type Place, stringOf, textOf, walk } from "./code.ts";
import { bare, isFunction, lookUp, type Names, paramsOf } from "./names-js.ts";
import { callOf, type Judge, lookUp as lookUpPython } from "./routes-python.ts";

/** Works out which other sites a piece of code trusts: the value of Access-Control-Allow-Origin, or a list of origins. */
export type Trust =
  /** Whatever site is asking gets its own address sent back. */
  | "any"
  /** "*" */
  | "star"
  /** "null", which a page in a sandboxed frame has. */
  | "null"
  /** Only part of the address is looked at. */
  | "loose";
export type Trusted = { trust: Trust /** False when it depends on something we can't see. */; sure: boolean };

const RANK: Trust[] = ["star", "loose", "null", "any"];
export const worst = (all: (Trusted | null)[]): Trusted | null =>
  all.reduce((a, b) => (!a || (b && RANK.indexOf(b.trust) > RANK.indexOf(a.trust)) ? b : a), null);

/** Hosts where anyone can get an address of their own. */
const SHARED =
  /\.(vercel\.app|netlify\.app|lovable\.app|lovableproject\.com|lovable\.dev|github\.io|gitlab\.io|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|onrender\.com|fly\.dev|up\.railway\.app|replit\.(app|dev)|repl\.co|bolt\.host|surge\.sh|ngrok\.io|ngrok-free\.app|azurewebsites\.net|azurestaticapps\.net|cloudfront\.net|amazonaws\.com)\b/i;

/** What a pattern lets in, from reading it. It's never run, because it could be made to take forever. */
export function patternTrust(source: string, whole = false): "any" | "loose" | null {
  const s = source.replaceAll("\\/", "/").slice(0, 2_000);
  if (/^\^?\(?(https?\??:\/\/|\(https?\??\):\/\/|\(https\?:\/\/\)\??)?\(?\.[*+]\??\)*\$?$/.test(s)) return "any";
  const starts = whole || s.startsWith("^") || s.startsWith("\\.");
  const ends = whole || /(^|[^\\])\$\)*$/.test(s);
  if (!starts || !ends) return "loose";
  // ".*example.com" also matches "badexample.com".
  if (/\.[*+]\??\)?[A-Za-z0-9]/.test(s)) return "loose";
  return SHARED.test(s.replaceAll("\\", "")) && /[*+]|^\\\./.test(s) ? "loose" : null;
}
/** What a comparison with part of an address lets in. Null when nobody else can have an address like that. */
function partTrust(how: "start" | "end" | "in", value: string | null): Trusted | null {
  if (value === null) return { trust: "loose", sure: false };
  const safe =
    how === "end"
      ? /^(\.|:\/\/|https?:\/\/)/.test(value) && !SHARED.test(value)
      : how === "start" && /[:/]$/.test(value);
  return safe && !/^https?:\/*$/.test(value) ? null : { trust: "loose", sure: true };
}

/** The caller's own address, as each framework hands it over. */
const ASKED =
  /(^|\.)headers?(\(\))?\)?\??\.?(\[["']origin["']\]|\.?get\(["']origin["'](,[^()]*)?\)|\.?origin|\(["']origin["']\))$|(^|\.)(req|request)\.(get|header)\(["']origin["']\)$|HTTP_ORIGIN["']|(^|\.)request\.origin$/i;
const NOT_ONE = /origins\b|allow|list\b|trusted|valid|permitted|access-control/i;
const squash = (s: string) => s.replace(/\s+/g, "").replaceAll("?.", ".");
/** An argument that is the address, and not an answer that has it somewhere inside. */
const SIMPLE = new Set(["VariableName", "MemberExpression", "CallExpression", "NewExpression"]);
const MAX_STEPS = 8;
/** Which side of `isProduction ? a : b` the live app takes. Null when the question is about something else. */
function liveSide(test: string): "yes" | "no" | null {
  const not = /!==?\s{0,5}["']|["']\s{0,5}!=|(^|\W)!\s{0,5}\w|^\s{0,5}not /.test(test);
  if (/production|is_?prod\b/i.test(test)) return not ? "no" : "yes";
  if (/development|is_?dev\b|\bDEBUG\b/i.test(test)) return not ? "yes" : "no";
  return null;
}

/** Where a comparison was made, and whether it holds up. */
type Checked = { loose: Trusted | null; exact: boolean };

export class Origins {
  private readonly names: Names;
  private readonly python: Judge;
  constructor(names: Names, python: Judge) {
    this.names = names;
    this.python = python;
  }

  /** Where a value is written. A step at a time, so that what a name stands for is still seen as code. */
  resolve(at: Place): Place | null {
    const { file } = at;
    if (file.lang === "py") return at.node.name === "VariableName" ? this.python.value(at) : null;
    const node = bare(at.node);
    if (node.name === "VariableName") {
      const known = lookUp(file, textOf({ file, node }), node.from);
      if (known?.value && !known.part && !known.import) return { file, node: known.value };
    }
    const found = this.names.value({ file, node });
    return found && !found.part && (found.file !== file || found.node.from !== node.from) ? found : null;
  }

  /** Whether an expression is the address of the site that's asking. "maybe" when only its name says so. */
  private asks(at: Place, own: Set<string>): "yes" | "maybe" | null {
    const text = squash(textOf(at));
    if (text.length > 300) return null;
    if (ASKED.test(text)) return "yes";
    const node = at.file.lang === "js" ? bare(at.node) : at.node;
    if (node.name !== "VariableName") return null;
    const { file } = at;
    if (file.lang === "py") {
      const value = lookUpPython(file, text, node.from)?.value;
      if (value) return ASKED.test(squash(textOf({ file, node: value })).replace(/or(""|''|None)$/, "")) ? "yes" : null;
    } else {
      const known = lookUp(file, text, node.from);
      // const { origin } = req.headers
      if (known?.value && known.part)
        return known.part === "origin" && /headers?(\(\))?\)?$/.test(squash(textOf({ file, node: known.value })))
          ? "yes"
          : null;
      if (known?.value) {
        const value = squash(textOf({ file, node: known.value })).replace(/(\|\||\?\?)(""|''|null|undefined)$/, "");
        return ASKED.test(value.replace(/(asstring|!)$/, "")) ? "yes" : null;
      }
      if (known && !known.param) return null;
    }
    if (own.has(text)) return "yes";
    return /origin/i.test(text) && !NOT_ONE.test(text) ? "maybe" : null;
  }

  /** What a function does to find out whether it knows the site. */
  private checks(file: Code, scope: SyntaxNode, own: Set<string>, steps = 0): Checked {
    const result: Checked = { loose: null, exact: false };
    const names = new Set(own);
    const text = (n: SyntaxNode) => textOf({ file, node: n });
    // new URL(origin).hostname is still about the site that's asking.
    walk(scope, (n) => {
      if (n.name !== "VariableDefinition" && n.name !== "AssignStatement") return undefined;
      const [name, value] =
        n.name === "VariableDefinition"
          ? [text(n), n.nextSibling?.name === "Equals" ? n.nextSibling.nextSibling : null]
          : [n.firstChild ? text(n.firstChild) : "", n.lastChild];
      if (value && !isFunction(value) && value.to - value.from < 300 && about(text(value))) names.add(name);
      return undefined;
    });
    function about(s: string) {
      const short = squash(s);
      if (ASKED.test(short)) return true;
      const words = short.match(/[A-Za-z_$][\w$]*/g) ?? [];
      return words.some((w) => names.has(w)) || (/origin/i.test(short) && !NOT_ONE.test(short));
    }
    const literal = (n: SyntaxNode | undefined) => (n ? stringOf({ file, node: n }) : null);
    const loosely = (found: Trusted | null): undefined => {
      if (found) result.loose = worst([result.loose, found]);
      else result.exact = true;
    };
    const pattern = (source: string | null, whole = false): undefined => {
      const found = source === null ? null : patternTrust(source, whole);
      loosely(found && { trust: found, sure: true });
    };
    walk(scope, (n) => {
      if (n.name === "CallExpression" && n.firstChild) {
        const callee = n.firstChild;
        const args = itemsOf(n.getChild("ArgList"));
        const [first, second] = args;
        const name = squash(text(callee)).split(".").at(-1)?.toLowerCase() ?? "";
        const on = callee.name === "MemberExpression" && callee.firstChild ? callee.firstChild : null;
        const onAsked = !!on && about(text(on)) && on.to - on.from < 300;
        const given = args.some((a) => a.to - a.from < 200 && SIMPLE.has(a.name) && about(text(a)));
        if (onAsked && first) {
          if (name === "startswith") return loosely(partTrust("start", literal(first)));
          if (name === "endswith") return loosely(partTrust("end", literal(first)));
          if (name === "includes" || name === "indexof") return loosely(partTrust("in", literal(first)));
          if (name === "match") return pattern(regExp(file, first));
        }
        if (!given) return undefined;
        if (name === "test" && on) return pattern(regExp(file, on));
        if (/^re\.(match|search|fullmatch)$/.test(squash(text(callee))) && second && first) {
          const source = literal(first);
          return pattern(name === "match" && source !== null ? `^${source}` : source, name === "fullmatch");
        }
        if (
          /^(set|setheader|header|append|add|log|warn|info|error|debug|print|url|urlparse|string|str|next|push|get|cb|callback|done)$/.test(
            name,
          ) ||
          own.has(name)
        )
          return undefined;
        // One of the app's own functions, such as isAllowed(origin).
        const fn = steps < 2 ? this.resolveFunction({ file, node: callee }) : null;
        if (fn) {
          const params =
            fn.file.lang === "js"
              ? paramsOf(fn.file, fn.node).map((p) => textOf({ file: fn.file, node: p.node }))
              : childrenOf(fn.node.getChild("ParamList") ?? fn.node).map((p) => textOf({ file: fn.file, node: p }));
          const at = args.findIndex((a) => about(text(a)));
          const inner = this.checks(fn.file, fn.node, new Set(params.slice(at, at + 1)), steps + 1);
          if (inner.loose) result.loose = worst([result.loose, inner.loose]);
          result.exact ||= inner.exact;
        } else result.exact = true;
      }
      if (n.name === "BinaryExpression" && n.firstChild && n.lastChild) {
        const [left, right] = [n.firstChild, n.lastChild];
        const between = childrenOf(n).slice(1, -1).map(text).join(" ");
        const nothing = /^(undefined|null|None|""|''|"undefined"|"string"|"\*"|'\*')$/;
        if (/^[=!]==?$/.test(between)) {
          const [a, b] = [text(left), text(right)];
          if (!nothing.test(a) && !nothing.test(b) && about(a) !== about(b) && !/^typeof\b/.test(a))
            result.exact = true;
        }
        if (/^(not )?in$/.test(between)) {
          if (left.name === "String" && about(text(right))) loosely(partTrust("in", literal(left)));
          else if (about(text(left))) result.exact = true;
        }
      }
      // ALLOWED[origin]
      if (
        n.name === "MemberExpression" &&
        n.getChild("[") &&
        n.lastChild?.prevSibling?.name === "VariableName" &&
        about(text(n.lastChild.prevSibling))
      )
        result.exact = true;
      return undefined;
    });
    return result;
  }
  private resolveFunction(at: Place): Place | null {
    const found = at.file.lang === "js" ? this.names.value(at) : this.python.value(at);
    return found && (isFunction(found.node) || found.node.name === "FunctionDefinition") ? found : null;
  }

  /** What's left of trust in the caller after the checks around it. */
  private guarded(at: Place, own: Set<string>, sure: boolean): Trusted | null {
    for (let up = at.node.parent; up; up = up.parent) {
      if (!isFunction(up) && up.name !== "FunctionDefinition") continue;
      const { loose, exact } = this.checks(at.file, up, own);
      if (loose) return loose;
      if (exact) return null;
    }
    return { trust: "any", sure };
  }

  /** The value a header is set to. */
  header(at: Place, own = new Set<string>(), steps = 0): Trusted | null {
    if (steps > MAX_STEPS) return null;
    const { file } = at;
    const node = file.lang === "js" ? bare(at.node) : at.node;
    const next = (n: SyntaxNode | null) => (n ? this.header({ file, node: n }, own, steps + 1) : null);
    const value = stringOf({ file, node })?.trim();
    if (value !== undefined)
      return value === "*" ? { trust: "star", sure: true } : value === "null" ? { trust: "null", sure: true } : null;
    if (node.name === "ParenthesizedExpression") return next(itemsOf(node)[0] ?? null);
    if (node.name === "TemplateString") {
      const only = node.getChildren("Interpolation");
      const inside =
        only.length === 1 && only[0]?.from === node.from + 1 && only[0].to === node.to - 1 ? only[0] : null;
      return next(inside?.firstChild?.nextSibling ?? null);
    }
    const asks = this.asks({ file, node }, own);
    if (asks) return this.guarded({ file, node }, own, asks === "yes");
    if (node.name === "ConditionalExpression") {
      const parts = childrenOf(node).filter((c) => !["LogicOp", "if", "else"].includes(c.name));
      const [test, yes, no] = file.lang === "js" ? parts : [parts[1], parts[0], parts[2]];
      if (!test || !yes || !no) return null;
      const why = textOf({ file, node: test });
      // What counts is what the live app does.
      const live = liveSide(why);
      if (live) return next(live === "yes" ? yes : no);
      return worst([next(yes), next(no)]);
    }
    const or =
      node.name === "BinaryExpression"
        ? childrenOf(node).find((c) => /^(\|\||\?\?|or)$/.test(textOf({ file, node: c })))
        : null;
    if (or && node.firstChild && node.lastChild) {
      const first = next(node.firstChild);
      const second = next(node.lastChild);
      // process.env.ORIGIN || "*" is only "*" when nobody set it.
      return first ? worst([first, second]) : second && { ...second, sure: false };
    }
    if (node.name === "CallExpression") {
      const call = file.lang === "py" ? callOf(file, node) : null;
      const fallback = call && /(^|\.)(getenv|environ\.get)$/.test(call.name) ? call.args[1] : null;
      if (fallback) {
        const found = next(fallback);
        return found && { ...found, sure: false };
      }
      const fn = node.firstChild && this.resolveFunction({ file, node: node.firstChild });
      return fn ? this.returned(fn, new Set(), steps + 1) : null;
    }
    const found = this.resolve({ file, node });
    return found ? this.header(found, own, steps + 1) : null;
  }
  /** What a function can give back. */
  private returned({ file, node }: Place, own: Set<string>, steps: number): Trusted | null {
    const all: SyntaxNode[] = [];
    const last = node.lastChild;
    if (node.name === "ArrowFunction" && last && last.name !== "Block") all.push(last);
    else
      walk(node, (n) => {
        if (n !== node && n.from !== node.from && isFunction(n)) return false;
        if (n.name === "ReturnStatement")
          all.push(
            ...childrenOf(n)
              .filter((c) => !["return", ";"].includes(c.name))
              .slice(0, 1),
          );
        return undefined;
      });
    return worst(all.map((n) => this.header({ file, node: n }, own, steps + 1)));
  }

  /** The `origin` setting of the cors package or of Hono's own. */
  option(at: Place, library: "cors" | "hono", steps = 0): Trusted | null {
    if (steps > MAX_STEPS) return null;
    const { file } = at;
    const node = bare(at.node);
    const next = (n: SyntaxNode) => this.option({ file, node: n }, library, steps + 1);
    if (node.name === "BooleanLiteral")
      return library === "cors" && textOf({ file, node }) === "true" ? { trust: "any", sure: true } : null;
    if (node.name === "RegExp") {
      const found = library === "cors" ? patternTrust(regExp(file, node) ?? "") : null;
      return found && { trust: found, sure: true };
    }
    if (node.name === "ArrayExpression") {
      // In a list, "*" is compared as it's written, so it lets nobody in.
      const all = itemsOf(node).map((n) => (stringOf({ file, node: n }) === "*" ? null : next(n)));
      return worst(all.map((t) => (t?.trust === "star" ? null : t)));
    }
    if (isFunction(node) || (node.name === "Property" && node.getChild("ParamList"))) {
      const params = paramsOf(file, node).map((p) => textOf({ file, node: p.node }));
      const own = new Set(params.slice(0, 1));
      return library === "hono"
        ? this.returned({ file, node }, own, steps + 1)
        : this.answered({ file, node }, own, params[1] ?? "");
    }
    if (["VariableName", "MemberExpression"].includes(node.name)) {
      const found = this.resolve({ file, node });
      return found ? this.option(found, library, steps + 1) : null;
    }
    if (node.name === "ConditionalExpression" || node.name === "BinaryExpression") {
      const parts = childrenOf(node).filter((c) => c.name !== "LogicOp");
      const test = node.name === "ConditionalExpression" ? textOf({ file, node: parts[0] ?? node }) : "";
      const side = liveSide(test);
      const live = side && parts[side === "yes" ? 1 : 2];
      if (live) return next(live);
      const found = worst(parts.slice(node.name === "ConditionalExpression" ? 1 : 0).map(next));
      return found && { ...found, sure: false };
    }
    return this.header({ file, node }, new Set(), steps + 1);
  }
  /** origin: (origin, callback) => callback(null, true) */
  private answered({ file, node }: Place, own: Set<string>, callback: string): Trusted | null {
    let [allows, turnsAway] = [0, 0];
    walk(node, (n) => {
      if (n.name !== "CallExpression" || !n.firstChild || textOf({ file, node: n.firstChild }) !== callback)
        return undefined;
      const [error, value] = itemsOf(n.getChild("ArgList"));
      const says = value ? textOf({ file, node: value }) : "";
      if (error && textOf({ file, node: error }) === "null" && (says === "true" || own.has(says))) allows++;
      else turnsAway++;
      return undefined;
    });
    // Every way through says yes, whatever it looked at first.
    if (allows && !turnsAway) return { trust: "any", sure: true };
    return allows || turnsAway ? this.checks(file, node, own).loose : null;
  }
}

/** The pattern inside /.../, or in new RegExp("..."). */
function regExp(file: Code, node: SyntaxNode): string | null {
  const text = textOf({ file, node: bare(node) });
  const written = /^\/(.+)\/[a-z]*$/s.exec(text)?.[1];
  if (written) return written;
  const known = node.name === "VariableName" ? lookUp(file, text, node.from)?.value : null;
  return known?.name === "RegExp" ? regExp(file, known) : null;
}
