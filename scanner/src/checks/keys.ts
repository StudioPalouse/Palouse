import type { SyntaxNode } from "@lezer/common";
import { type Kind, keysIn } from "@palouse/keys";
import { Browser, type Sent } from "./browser.ts";
import { type Code, childrenOf, lineOf, type Project, stringOf, textOf, walk } from "./code.ts";
import type { Hit } from "./routes.ts";

/**
 * Finds keys with full access in code that browsers get. Each key's value goes only to the job that runs this,
 * which needs it to take it out of everything. It's never part of what's said about it.
 */
export const KEY_SENT = "palouse-service-key-in-client";
export const KEY_MAYBE = "palouse-service-key-maybe-in-client";
export const SETTING = "palouse-secret-setting-in-client";
export type Value = {
  path: string;
  value: string;
  /** Whether one of the hits is about it, so it doesn't have to be listed again as a leaked secret. */
  said: boolean;
};

export const PREFIXES = [
  "NEXT_PUBLIC_",
  "VITE_",
  "REACT_APP_",
  "EXPO_PUBLIC_",
  "NUXT_PUBLIC_",
  "GATSBY_",
  "VUE_APP_",
  "PUBLIC_",
];
/** What a name has to say, after its prefix. */
const FULL =
  /(^|_)(SERVICE_?ROLE(_(KEY|TOKEN|JWT|SECRET))?|SERVICE_ACCOUNT(_(KEY|JSON|BASE64))?|SERVICE_KEY|SUPABASE_SECRET(_KEY)?|STRIPE_(LIVE_)?SECRET(_KEY)?|ADMIN_(KEY|TOKEN|SECRET))$/;
const SECRET =
  /(^|_)(SECRET(_(KEY|TOKEN|ACCESS_KEY))?|PRIVATE_KEY|(OPENAI|ANTHROPIC|CLAUDE|GEMINI)_(API_)?(KEY|TOKEN))$/;
const isSecret = (name: string) => FULL.test(name) || SECRET.test(name);

const inComment = (file: Code, at: number) => {
  for (let n: SyntaxNode | null = file.tree.resolveInner(at, 1); n; n = n.parent)
    if (/Comment$/.test(n.name)) return true;
  return false;
};
/** Whether the code uses this name. In text that people read, and in a check that it isn't set, it's only mentioned. */
function isUsed(file: Code, at: number, name: string) {
  const inner = file.tree.resolveInner(at, 1);
  if (inner.name === "JSXText" || inner.name === "TemplateString") return false;
  if (inner.name === "String" && stringOf({ file, node: inner }) !== name) return false;
  for (let n: SyntaxNode | null = inner; n; n = n.parent) {
    if (/Comment$/.test(n.name)) return false;
    if (n.name !== "ParenthesizedExpression" || n.parent?.name !== "IfStatement") continue;
    const then = n.nextSibling;
    const first = then?.name === "Block" ? childrenOf(then).find((c) => c.name !== "{") : then;
    // if (env.SECRET) throw. With "!" in it, it asks for the setting instead.
    if (first?.name === "ThrowStatement" && !textOf({ file, node: n }).includes("!")) return false;
  }
  return true;
}
const SURE: Sent[] = ["no", "unsure", "yes"];
const sure = (a: Sent, b: Sent) => (SURE.indexOf(b) > SURE.indexOf(a) ? b : a);

/** Settings that the build is told to put in the app: "define" and "envPrefix" for Vite, "env" for Next.js. */
function builtIn(file: Code): { prefixes: string[]; names: { name: string; as: string; at: number }[] } {
  const found = { prefixes: [] as string[], names: [] as { name: string; as: string; at: number }[] };
  const kind = /(^|\/)(vite|next)\.config\.[cm]?[jt]s$/.exec(file.path)?.[2];
  if (!kind) return found;
  walk(file.tree.topNode, (n) => {
    if (n.name !== "Property") return undefined;
    const [key, , value] = childrenOf(n);
    if (!key || !value) return undefined;
    const name = textOf({ file, node: key });
    if (kind === "vite" && name === "envPrefix")
      for (const node of value.name === "ArrayExpression" ? value.getChildren("String") : [value]) {
        const prefix = stringOf({ file, node });
        if (prefix) found.prefixes.push(prefix);
      }
    if (name !== (kind === "vite" ? "define" : "env") || value.name !== "ObjectExpression") return undefined;
    for (const p of value.getChildren("Property")) {
      const [as, , set] = childrenOf(p);
      const from = set && /\benv(?:\.|\[["'])([A-Z][A-Z0-9_]{2,100})/.exec(textOf({ file, node: set }))?.[1];
      if (as && from)
        found.names.push({ name: from, as: textOf({ file, node: as }).replace(/["'`]/g, ""), at: p.from });
    }
    return false;
  });
  return found;
}

/** SvelteKit lists its settings in src/env.ts and marks the ones that browsers get. */
function svelteSettings(file: Code): { name: string; at: number }[] {
  if (!/(^|\/)src\/env\.[jt]s$/.test(file.path) || !file.text.includes("defineEnvVars")) return [];
  const found: { name: string; at: number }[] = [];
  walk(file.tree.topNode, (n) => {
    if (n.name !== "Property") return undefined;
    const [key, , value] = childrenOf(n);
    if (value?.name !== "ObjectExpression" || !key) return undefined;
    const open = value.getChildren("Property").some((p) => /^public\s*:\s*true$/.test(textOf({ file, node: p })));
    if (open) found.push({ name: textOf({ file, node: key }), at: n.from });
    return false;
  });
  return found;
}

type Place = { path: string; line: number; sent: Sent };
export function openKeys(project: Project): { hits: Hit[]; values: Value[] } {
  const browser = new Browser(project);
  const hits: Hit[] = [];
  const values: Value[] = [];
  const code = [...project.files.values(), ...project.pages.values()].filter((f) => f.lang === "js");

  const say = (path: string, line: number, kind: Kind, sent: Sent) => {
    const first = "First make a new key and turn this one off, because old copies of the code still have it.";
    if (sent === "yes")
      hits.push({
        rule: KEY_SENT,
        path,
        line,
        severity: "critical",
        confidence: "high",
        message: `This ${kind.name} is in code that's sent to the browser, so any visitor can copy it and use it to ${kind.can}. ${first} ${kind.instead}`,
      });
    if (sent === "unsure")
      hits.push({
        rule: KEY_MAYBE,
        path,
        line,
        severity: "high",
        confidence: "medium",
        message: `This ${kind.name} is in the code, and Palouse can't tell whether the browser gets this file. If it does, any visitor can use the key to ${kind.can}. Anyone who can see the code already can. ${first} ${kind.instead}`,
      });
  };

  // Where each setting with a public name is used.
  const extra = code.flatMap((f) => builtIn(f).prefixes);
  const prefixes = [...new Set([...PREFIXES, ...extra])].filter((p) => /^[A-Z][A-Z0-9_]{1,50}$/.test(p));
  const named = new RegExp(
    `(?<![\\w$])(${prefixes.sort((a, b) => b.length - a.length).join("|")})([A-Z0-9_]{1,100})(?![\\w$])`,
    "g",
  );
  const settings = new Map<string, { full: boolean; best: Place; built: boolean }>();
  /** `built` is for a setting that the build's own settings send, whatever its name is. */
  const used = (name: string, rest: string, place: Place, built = false) => {
    const known = settings.get(name);
    if (!known) settings.set(name, { full: FULL.test(rest), best: place, built });
    else if (sure(known.best.sent, place.sent) !== known.best.sent) known.best = place;
  };
  /** How far each public setting gets, secret or not. */
  const reach = new Map<string, Sent>();

  for (const file of code) {
    const done = new Set<string>();
    for (const { kind, at, value } of keysIn(file.text)) {
      const sent = inComment(file, at) ? "no" : browser.at(file.path, at);
      const line = lineOf(file, at);
      values.push({ path: file.path, value, said: sent !== "no" });
      if (!done.has(`${line} ${value}`)) say(file.path, line, kind, sent);
      done.add(`${line} ${value}`);
    }
    for (const m of file.text.matchAll(named)) {
      const [name, prefix = "", rest = ""] = m;
      // Only Astro and SvelteKit send these. Anywhere else, it's a name like any other.
      if (prefix === "PUBLIC_" && !/\$env\/(static|dynamic)\/public|import\.meta\.env/.test(file.text)) continue;
      // A prefix of the app's own only counts where Vite fills it in.
      if (
        !PREFIXES.includes(prefix) &&
        !/import\.meta\.env(\.|\[["'])$/.test(file.text.slice(Math.max(0, m.index - 20), m.index))
      )
        continue;
      if (!isUsed(file, m.index, name)) continue;
      const sent = browser.at(file.path, m.index);
      reach.set(name, sure(reach.get(name) ?? "no", sent));
      const whole = PREFIXES.includes(prefix) ? rest : name;
      if (isSecret(whole)) used(name, whole, { path: file.path, line: lineOf(file, m.index), sent });
    }
    for (const { name, as, at } of builtIn(file).names) {
      if (!isSecret(name)) continue;
      const uses = code.filter(
        (f) => f !== file && f.text.includes(kindOf(file) === "next" ? `process.env.${as}` : as),
      );
      const sent = uses.reduce<Sent>((best, f) => sure(best, browser.at(f.path, f.text.indexOf(as))), "no");
      used(name, name, { path: file.path, line: lineOf(file, at), sent }, true);
    }
    for (const { name, at } of svelteSettings(file))
      if (isSecret(name)) used(name, name, { path: file.path, line: lineOf(file, at), sent: "yes" }, true);
  }

  for (const [path, text] of project.data)
    for (const { kind, at, value } of keysIn(text)) {
      const sent = browser.at(path);
      values.push({ path, value, said: sent !== "no" });
      say(path, text.slice(0, at).split("\n").length, kind, sent);
    }

  for (const [path, text] of project.settings)
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const [, name = "", set = ""] =
        /^\s{0,20}(?:export\s{1,5})?([A-Z][A-Z0-9_]{1,150})\s{0,20}=(.*)$/.exec(line) ?? [];
      const prefix = prefixes.find((p) => name.startsWith(p));
      const [key] = keysIn(set);
      if (key) {
        const sent = prefix ? sure(reach.get(name) ?? "no", "unsure") : "no";
        values.push({ path, value: key.value, said: sent !== "no" });
        say(path, i + 1, key.kind, sent);
        if (sent !== "no") settings.delete(name);
      } else if (
        prefix &&
        prefix !== "PUBLIC_" &&
        isSecret(PREFIXES.includes(prefix) ? name.slice(prefix.length) : name)
      )
        used(name, name.slice(prefix.length), { path, line: i + 1, sent: "no" });
    }

  for (const [name, { full, best, built }] of settings) {
    const { path, line, sent } = best;
    const stop = built
      ? "take it out of these settings, and use it only on your server"
      : "give the setting a name without the public prefix, and use it only on your server";
    const fix = `First make a new key and turn the old one off. Then ${stop}.`;
    const add = (severity: Hit["severity"], confidence: Hit["confidence"], message: string) =>
      hits.push({ rule: SETTING, path, line, severity, confidence, message: `${name} sounds like a secret${message}` });
    if (sent === "yes")
      add(
        full ? "critical" : "high",
        full ? "high" : "medium",
        `, and ${built ? "the build puts its value in the code that's sent to the browser" : "code that's sent to the browser uses it, so the build puts its value there"}. Any visitor can copy it. ${fix}`,
      );
    else if (sent === "unsure")
      add(
        "medium",
        "low",
        `. The build puts its value in the code that uses it, and Palouse can't tell whether the browser gets that code. If it does, any visitor can copy the value. ${fix}`,
      );
    // Named in the build's settings and used nowhere, so nothing is sent.
    else
      add(
        built ? "low" : "medium",
        "medium",
        `, but ${built ? "the build is set up to send" : "its name lets the build send"} it to the browser. Palouse didn't find browser code that uses it, so it may not have leaked yet. To keep it that way, ${stop}.`,
      );
  }
  return { hits, values };
}
const kindOf = (file: Code) => (/(^|\/)next\.config\./.test(file.path) ? "next" : "vite");
