import type { SyntaxNode } from "@lezer/common";
import { type Code, lineOf, type Project, stringOf, textOf, walk } from "./code.ts";

/**
 * What the code says about the systems it works with: packages it imports, names of settings and the hosts it calls.
 * Only names and places leave here, never a setting's value or a whole address, which could hold a key. Palouse
 * compares them with the systems it knows after the scan, because the scanner knows nothing about the customer.
 */
export type SignKind = "package" | "setting" | "host" | "file";
export type Sign = {
  kind: SignKind;
  name: string;
  path: string;
  line: number | null;
  /** For a host: whether the code seems to call it, and not only link to it. */
  called: boolean;
};
export type Signs = { list: Sign[]; complete: boolean };

const MAX_SIGNS = 2_000;
/** The first few places are enough to see what's going on. */
const MAX_PLACES = 3;
const NAME = /^@?[a-z0-9][\w./-]{0,99}$/i;

/** The host in an address. A part that's filled in later, as in `https://${account}.example.com`, becomes a star. */
export function hostIn(text: string): string | null {
  const filled = text.slice(0, 2_000).replace(/\$?\{[^{}]{0,200}\}/g, "*");
  const after = /^\s{0,5}[a-z][a-z0-9+.-]{1,20}:\/\/([^\s/?#"'`\\]{1,300})/i.exec(filled)?.[1];
  // Whatever comes before the @ is a login.
  const host = after
    ?.split("@")
    .at(-1)
    ?.replace(/:(\d{1,5}|\*)$/, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (!host || host.length > 200 || /^[\d.]+$/.test(host)) return null;
  // Only the first parts can be unknown: "*.example.com" says something, and "api.*" doesn't.
  if (!/^([a-z0-9*]([a-z0-9*_-]{0,62}[a-z0-9*])?\.)+[a-z][a-z0-9-]{1,30}$/.test(host)) return null;
  const parts = host.split(".").map((p) => (p.includes("*") ? "*" : p));
  const known = parts.slice(parts.lastIndexOf("*") + 1);
  return known.length < 2 ? null : [...(parts.length > known.length ? ["*"] : []), ...known].join(".");
}

/** Names in documentation and markup, and this computer. Nobody's system. */
const NOBODY =
  /(^|\.)(localhost|local\.test|w3\.org|schema\.org|json-schema\.org|example\.(com|org|net)|example|test|invalid|localdomain)$/;
const CALLS =
  /^(await\s+)?(new\s+)?((window|globalThis|self|axios|ky|got|http|https|requests|httpx|session|client|urllib\.request|aiohttp)\s*\.\s*)?(fetch|\$fetch|ofetch|axios|ky|got|request|requests|get|post|put|patch|delete|urlopen|create|extend|URL|WebSocket|EventSource|Request|Client|AsyncClient|createClient)$/;
/** A constant or a setting that holds where to call. */
const HOLDS = /(api|endpoint|base_?ur[li]|host|server|service|webhook|origin|gateway|url|uri)$/i;
/** Where addresses are for people to click on, or for a browser to show. */
const LINKS = /^(href|src|srcset|link|links|image|img|icon|logo|avatar|homepage|website|docs|xmlns.*|poster|action)$/i;

/** What a string is used for, from the code right around it. */
export function useOf(file: Code, node: SyntaxNode): "call" | "link" | "other" {
  let at: SyntaxNode | null = node;
  for (let up = 0; at?.parent && up < 6; up++) {
    const parent: SyntaxNode = at.parent;
    const name = (n: SyntaxNode | null | undefined) =>
      n ? file.text.slice(n.from, Math.min(n.to, n.from + 120)).replace(/^["'`]|["'`]$/g, "") : "";
    if (parent.name === "JSXAttribute") return "link";
    if (parent.name === "Property") {
      const key = name(parent.firstChild);
      if (LINKS.test(key)) return "link";
      return HOLDS.test(key) ? "call" : "other";
    }
    if (parent.name === "ArgList") {
      const asked = name(parent.parent?.firstChild);
      const maker = parent.parent?.name === "NewExpression" ? name(parent.parent.firstChild?.nextSibling) : asked;
      // A key in a call, as in Client(base_url="..."), says it too.
      const key = at.prevSibling?.name === "AssignOp" ? name(at.prevSibling.prevSibling) : "";
      return CALLS.test(maker) || HOLDS.test(key) ? "call" : "other";
    }
    if (parent.name === "VariableDeclaration" || parent.name === "AssignStatement") {
      return HOLDS.test(name(parent.getChild("VariableDefinition") ?? parent.getChild("VariableName")))
        ? "call"
        : "other";
    }
    if (parent.name === "AssignmentExpression" || parent.name === "PropertyDeclaration") {
      return HOLDS.test(name(parent.firstChild)) ? "call" : "other";
    }
    if (/Statement$|Function|Block|Script/.test(parent.name)) return "other";
    at = parent;
  }
  return "other";
}

/** "@scope/name/part" and "name/part" are both in the package before the last slash that counts. */
const packageOf = (from: string) => {
  if (/^(\.|\/|~|#|node:|https?:|@\/|\$)/.test(from)) return null;
  const parts = from.split("/");
  const name = from.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  return NAME.test(name) ? name.toLowerCase() : null;
};

const JS_SETTING =
  /\b(?:process\.env|import\.meta\.env|Bun\.env)(?:\.([A-Za-z_]\w{0,79})|\[\s{0,5}["'`]([A-Za-z_]\w{0,79})["'`]\s{0,5}\])/g;
const DENO_SETTING = /\bDeno\.env\.get\(\s{0,5}["'`]([A-Za-z_]\w{0,79})["'`]/g;
const PY_SETTING =
  /\bos\.(?:getenv\(|environ\.get\(|environ\[)\s{0,5}["']([A-Za-z_]\w{0,79})["']|\bgetenv\(\s{0,5}["']([A-Za-z_]\w{0,79})["']/g;

/** The same text with spaces in place of comments, so what someone wrote about the code doesn't count. */
export function withoutComments(file: Code) {
  let text = "";
  let at = 0;
  file.tree.iterate({
    enter: (n) => {
      if (!/^(LineComment|BlockComment|Comment)$/.test(n.name)) return true;
      text += file.text.slice(at, n.from) + " ".repeat(n.to - n.from);
      at = n.to;
      return false;
    },
  });
  return text + file.text.slice(at);
}

export function signsIn(project: Project): Signs {
  const found = new Map<string, Sign[]>();
  let count = 0;
  let complete = !project.unread.size;
  const add = (sign: Sign) => {
    const key = `${sign.kind} ${sign.name}`;
    const same = found.get(key) ?? [];
    if (sign.called) for (const s of same) s.called = true;
    if (same.length >= MAX_PLACES || same.some((s) => s.path === sign.path)) return;
    if (count >= MAX_SIGNS) {
      complete = false;
      return;
    }
    count++;
    found.set(key, [...same, { ...sign, called: sign.called || !!same[0]?.called }]);
  };
  const own = new Set(project.packages.keys());

  for (const file of [...project.files.values(), ...project.pages.values()]) {
    const { path, lang } = file;
    // A script that's sent as it is was never parsed. Those are other people's libraries more often than not.
    if (!file.tree.topNode.firstChild) continue;
    const at = (kind: SignKind, name: string, from: number, called = false) =>
      add({ kind, name, path, line: lineOf(file, from), called });
    walk(file.tree.topNode, (node) => {
      if (node.name === "ImportStatement" && lang === "py") {
        const text = textOf({ file, node }).replace(/\s+/g, " ").slice(0, 2_000);
        const from = /^from ([\w.]+) import/.exec(text)?.[1];
        const names = from
          ? [from]
          : text
              .replace(/^import /, "")
              .split(",")
              .map((n) => n.trim().split(" ")[0] ?? "");
        for (const n of names) {
          // "google.cloud.bigquery" and "snowflake.connector" are told apart by more than the first part.
          if (/^[a-z_]\w*(\.\w+)*$/i.test(n)) at("package", `py:${n.toLowerCase()}`.slice(0, 100), node.from);
        }
        return false;
      }
      if (!/^(String|TemplateString|FormatString)$/.test(node.name)) return true;
      const place = { file, node };
      const text = stringOf(place) ?? textOf(place).slice(1, -1);
      const before = node.parent;
      const imports =
        before?.name === "ImportDeclaration" ||
        before?.name === "ExportDeclaration" ||
        before?.name === "DynamicImport" ||
        (before?.name === "ArgList" &&
          /^(require|import)$/.test(file.text.slice(before.parent?.from, before.from).trim()));
      if (imports && lang === "js") {
        const name = packageOf(text);
        if (name && !own.has(name) && !project.script(file, text)) at("package", name, node.from);
        return false;
      }
      const raw = lang === "py" ? textOf(place).replace(/^[a-zA-Z]{0,2}["']{1,3}/, "") : text;
      const host = hostIn(raw);
      if (host && !NOBODY.test(host)) {
        const use = useOf(file, node);
        if (use !== "link") at("host", host, node.from, use === "call");
      }
      return true;
    });
    const code = withoutComments(file);
    for (const find of lang === "py" ? [PY_SETTING] : [JS_SETTING, DENO_SETTING]) {
      for (const m of code.matchAll(find)) at("setting", (m[1] ?? m[2] ?? "").toUpperCase(), m.index);
    }
  }
  // Something the app lists but never imports can still be used, such as a database driver.
  for (const [folder, names] of project.manifests) {
    for (const name of names) {
      if (NAME.test(name) && !own.has(name)) {
        add({ kind: "package", name: name.toLowerCase(), path: `${folder}package.json`, line: null, called: false });
      }
    }
  }
  for (const [path, text] of project.lists) {
    for (const name of pythonList(path, text)) add({ kind: "package", name, path, line: null, called: false });
  }
  for (const [path, text] of project.settings) {
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const name = line.length < 500 && /^\s{0,10}(?:export\s{1,5})?([A-Z][A-Z0-9_]{1,79})\s{0,5}=/.exec(line)?.[1];
      if (name) add({ kind: "setting", name, path, line: i + 1, called: false });
    }
  }
  for (const path of project.texts.keys()) {
    if (/(^|\/)(supabase\/config\.toml|firebase\.json|firestore\.rules)$/.test(path)) {
      add({
        kind: "file",
        name: /(supabase\/config\.toml|[^/]+)$/.exec(path)?.[1] ?? path,
        path,
        line: null,
        called: false,
      });
    }
  }
  return { list: [...found.values()].flat(), complete };
}

/** Names in a Python list of packages, spelled the way PyPI does. */
export function pythonList(path: string, text: string): string[] {
  const lines = text.split(/\r?\n/).filter((l) => l.length < 500);
  const names: string[] = [];
  if (path.endsWith(".txt")) names.push(...lines.map((l) => /^\s{0,10}([A-Za-z0-9][\w.-]{0,99})/.exec(l)?.[1] ?? ""));
  else {
    let section = "";
    for (const line of lines) {
      const header = /^\s{0,10}\[([^\]]{1,100})\]\s{0,10}$/.exec(line)?.[1];
      if (header) section = header;
      else if (/^tool\.poetry\..*dependencies$/.test(section)) {
        names.push(/^\s{0,10}"?([A-Za-z0-9][\w.-]{0,99})"?\s{0,10}=/.exec(line)?.[1] ?? "");
      } else if (/^(project|project\.optional-dependencies|dependency-groups)$/.test(section)) {
        if (/^\s*(name|description|version|readme|license|requires-python|keywords|authors|classifiers)\s*=/.test(line))
          continue;
        for (const m of line.matchAll(/["']([A-Za-z0-9][\w.-]{0,99})(?=[^"']{0,200}["'])/g)) names.push(m[1] ?? "");
      }
    }
  }
  return names.filter(Boolean).map((n) => n.toLowerCase().replace(/[._]+/g, "-"));
}
