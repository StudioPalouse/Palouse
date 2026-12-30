import type { Hit } from "./routes.ts";

export const OPEN_RULES = "palouse-firebase-open-rules";

/** Who a condition lets in. "until" is a date that test mode ends on, in milliseconds. */
type Who = "all" | "signed in" | { until: number } | null;
type Allow = {
  path: string;
  line: number;
  read: Who;
  write: Who;
  /** It only lets people add something new. */
  adds?: boolean;
};
const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 100);

/** A condition without spaces. `own` gives the condition inside a function of the rules' own, such as isSignedIn(). */
function letsIn(condition: string, own: (name: string) => string | null, depth = 0): Who {
  if (depth > 10) return null;
  let said = condition;
  while (said.startsWith("(") && closes(said, 0) === said.length - 1) said = said.slice(1, -1);
  const either = cut(said, "||");
  if (either.length > 1) {
    const each = either.map((e) => letsIn(e, own, depth + 1));
    return each.find((e) => e === "all") ?? each.find((e) => e === "signed in") ?? each.find((e) => e !== null) ?? null;
  }
  const both = cut(said, "&&");
  if (both.length > 1) {
    const each = both.map((e) => letsIn(e, own, depth + 1));
    if (each.includes(null)) return null;
    return each.find((e) => e === "signed in") ?? each.find((e) => e !== "all") ?? "all";
  }
  if (/^(true|1==1|true==true)$/.test(said)) return "all";
  if (/^(request\.)?auth(\.uid)?!==?null$|^null!==?(request\.)?auth(\.uid)?$/.test(said)) return "signed in";
  const date = /^request\.time<=?timestamp\.date\((\d{4}),(\d{1,2}),(\d{1,2})\)$/.exec(said);
  if (date) return { until: Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])) };
  const now = /^now<=?(\d{10,14})$/.exec(said);
  if (now) return { until: Number(now[1]) };
  const name = /^(\w+)\(\)$/.exec(said)?.[1];
  const inside = name && own(name);
  return inside ? letsIn(inside, own, depth + 1) : null;
}
/** Where the bracket that opens at `from` closes. */
function closes(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if ("([{".includes(text[i] ?? "")) depth++;
    else if (")]}".includes(text[i] ?? "") && --depth === 0) return i;
  }
  return -1;
}
function cut(text: string, at: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if ("([{".includes(text[i] ?? "")) depth++;
    else if (")]}".includes(text[i] ?? "")) depth--;
    else if (!depth && text.startsWith(at, i)) {
      parts.push(text.slice(start, i));
      i += at.length - 1;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
const lineAt = (text: string, at: number) => {
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) line++;
  return line;
};

/**
 * Rules for Firestore and Storage: "match /notes/{id} { allow read, write: if true; }".
 * Null when they can't be read to the end.
 */
export function readRules(text: string): Allow[] | null {
  // Words, strings and signs. A path is one piece, up to the bracket that opens its block.
  const TOKEN =
    /\s+|\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*\*\/|(?<string>"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(?<word>[\w$]+)|(?<sign>[=!<>]=|&&|\|\||[^\s\w])/y;
  const tokens: { text: string; at: number }[] = [];
  let i = 0;
  while (i < text.length) {
    if (tokens.at(-1)?.text === "match") {
      while (/\s/.test(text[i] ?? "")) i++;
      const path = /\/(?:[^\s{}]|\{[^{}\n]*\})*/y;
      path.lastIndex = i;
      const found = path.exec(text)?.[0];
      if (!found) return null;
      tokens.push({ text: found, at: i });
      i += found.length;
      continue;
    }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(text);
    if (!m) return null;
    const said = m.groups?.string ?? m.groups?.word ?? m.groups?.sign;
    if (said) tokens.push({ text: said, at: i });
    i += m[0].length;
  }

  type Block = { path: string; own: Map<string, string> };
  const blocks: Block[] = [{ path: "", own: new Map() }];
  const found: { allow: string[]; condition: string; path: string; at: number; blocks: Block[] }[] = [];
  const open = (path: string) => blocks.push({ path, own: new Map() });
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (!t) break;
    const last = blocks.at(-1);
    if (!last) return null;
    if (t.text === "match") {
      const path = tokens[++k]?.text ?? "";
      if (tokens[++k]?.text !== "{") return null;
      open(last.path + (path === "/" ? "" : path));
    } else if (t.text === "service") {
      while (tokens[k] && tokens[k]?.text !== "{") k++;
      open("");
    } else if (t.text === "function") {
      const name = tokens[k + 1]?.text ?? "";
      while (tokens[k] && tokens[k]?.text !== "{") k++;
      const start = ++k;
      for (let depth = 1; tokens[k]; k++) {
        if (tokens[k]?.text === "{") depth++;
        if (tokens[k]?.text === "}" && --depth === 0) break;
      }
      if (!tokens[k]) return null;
      const body = tokens.slice(start, k).map((x) => x.text);
      if (body.at(-1) === ";") body.pop();
      if (body[0] === "return") last.own.set(name, body.slice(1).join(""));
    } else if (t.text === "allow") {
      const allow: string[] = [];
      for (k++; /^(read|write|get|list|create|update|delete|,)$/.test(tokens[k]?.text ?? ""); k++)
        if (tokens[k]?.text !== ",") allow.push(tokens[k]?.text ?? "");
      let condition = "true";
      if (tokens[k]?.text === ":") {
        if (tokens[++k]?.text !== "if") return null;
        const start = ++k;
        while (tokens[k] && !/^(;|\}|allow|match|function)$/.test(tokens[k]?.text ?? "")) k++;
        condition = tokens
          .slice(start, k)
          .map((x) => x.text)
          .join("");
      }
      if (tokens[k]?.text !== ";") k--;
      found.push({ allow, condition, path: last.path, at: t.at, blocks: [...blocks] });
    } else if (t.text === "}") {
      blocks.pop();
      if (!blocks.length) return null;
    } else if (t.text === "rules_version") while (tokens[k] && tokens[k]?.text !== ";") k++;
    else if (t.text !== ";") return null;
  }
  if (blocks.length !== 1) return null;
  return found.map(({ allow, condition, path, at, blocks: around }) => {
    const own = (name: string) => around.findLast((b) => b.own.has(name))?.own.get(name) ?? null;
    const who = letsIn(condition, own);
    const has = (names: string[]) => (allow.some((a) => names.includes(a)) ? who : null);
    return {
      path: path.replace(/^\/databases\/\{\w+\}\/documents|^\/b\/\{\w+\}\/o/, "") || "/",
      line: lineAt(text, at),
      read: has(["read", "get", "list"]),
      write: has(["write", "create", "update", "delete"]),
      adds: !allow.some((a) => ["write", "update", "delete"].includes(a)),
    };
  });
}

/** Rules for the Realtime Database, which are JSON with comments. A rule higher up wins over the ones below it. */
export function readTree(text: string): Allow[] | null {
  const TOKEN =
    /\s+|\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*\*\/|(?<string>"(?:[^"\\]|\\.)*")|(?<word>[\w.+-]+)|(?<sign>[{}[\]:,])/y;
  const out: Allow[] = [];
  /** Whether each level, and everything below it, is already open. */
  const levels: { key: string; read: boolean; write: boolean }[] = [];
  const pathOf = () =>
    `/${levels
      .slice(2)
      .map((l) => l.key)
      .join("/")}`;
  let key: string | null = null;
  let value = false;
  let i = 0;
  let ended = false;
  while (i < text.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(text);
    if (!m) return null;
    const at = i;
    i += m[0].length;
    const { string, word, sign } = m.groups ?? {};
    if (!string && !word && !sign) continue;
    if (ended) return null;
    if (sign === "{") {
      const up = levels.at(-1);
      levels.push({ key: key ?? "", read: up?.read ?? false, write: up?.write ?? false });
      value = false;
      key = null;
    } else if (sign === "}") {
      levels.pop();
      ended = !levels.length;
      value = false;
      key = null;
    } else if (sign === ":") value = true;
    else if (sign === ",") {
      value = false;
      key = null;
    } else if (sign) continue;
    else {
      const said = string ? string.slice(1, -1) : (word ?? "");
      if (!value) {
        key = said;
        continue;
      }
      const level = levels.at(-1);
      if (!level || (key !== ".read" && key !== ".write")) continue;
      const who = letsIn(said.replace(/\\"/g, '"').replace(/\s+/g, ""), () => null);
      const kind = key === ".read" ? "read" : "write";
      if (!who || level[kind]) continue;
      if (who === "all") level[kind] = true;
      out.push({ path: pathOf(), line: lineAt(text, at), read: null, write: null, [kind]: who });
    }
  }
  if (!ended) return null;
  // A rule below one that's open to everyone changes nothing, wherever it stands in the file.
  const under = (a: Allow, b: Allow, kind: "read" | "write") =>
    a !== b &&
    b[kind] === "all" &&
    (b.path === "/" || a.path.startsWith(`${b.path}/`)) &&
    a[kind] !== null &&
    a.path !== b.path;
  return out.filter((a) => !out.some((b) => under(a, b, "read") || under(a, b, "write")));
}

type Kind = "firestore" | "storage" | "database";
const NAMES: Record<Kind, string> = {
  firestore: "Firestore rules",
  storage: "Storage rules",
  database: "Realtime Database rules",
};
const FIX: Record<Kind, string> = {
  firestore: "allow read, write: if request.auth != null && request.auth.uid == resource.data.ownerId;",
  storage:
    "allow read, write: if request.auth != null && request.auth.uid == userId; under match /users/{userId}/{file=**}",
  database: '".read": "auth != null && auth.uid === $uid" under a "$uid" key, and the same for ".write"',
};

/** The rule files that firebase.json names, or the usual ones when there's no firebase.json. */
export function ruleFiles(texts: ReadonlyMap<string, string>): { files: Map<string, Kind>; unread: string[] } {
  const files = new Map<string, Kind>();
  const unread: string[] = [];
  const settings = [...texts].filter(([p]) => /(^|\/)firebase\.json$/.test(p));
  for (const [path, text] of settings) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      unread.push(path);
      continue;
    }
    for (const kind of ["firestore", "storage", "database"] as const) {
      const said = parsed?.[kind];
      for (const entry of Array.isArray(said) ? said : [said]) {
        const rules: unknown = entry?.rules;
        if (typeof rules !== "string") continue;
        const parts = [...path.split("/").slice(0, -1), ...rules.split("/")].filter((p) => p && p !== ".");
        files.set(parts.join("/"), kind);
      }
    }
  }
  if (!settings.length)
    for (const path of texts.keys()) {
      const kind = /(?:^|\/)(firestore|storage)\.rules$|(?:^|\/)(database)\.rules\.json$/.exec(path);
      if (kind) files.set(path, (kind[1] ?? kind[2]) as Kind);
    }
  return { files, unread };
}

export function openRules(texts: ReadonlyMap<string, string>, now = Date.now()): { hits: Hit[]; unread: string[] } {
  const { files, unread } = ruleFiles(texts);
  const hits: Hit[] = [];
  for (const [path, kind] of files) {
    const text = texts.get(path);
    // It may be somewhere we don't look, or made by a build.
    const rules = text === undefined ? null : kind === "database" ? readTree(text) : readRules(text);
    if (!rules) {
      unread.push(path);
      continue;
    }
    for (const r of rules) {
      // Test mode that has ended lets nobody in.
      const live = (who: Who) => (typeof who === "object" && who && who.until < now ? null : who);
      const [read, write] = [live(r.read), live(r.write)];
      const who = write ?? read;
      if (!who) continue;
      const what = `${read ? "read" : ""}${read && write ? " and " : ""}${write ? (r.adds ? "add to" : "change") : ""}`;
      const everything = r.path === "/" || /^\/\{\w+=\*\*\}$/.test(r.path);
      const place = everything ? "everything" : `what's under ${short(r.path)}`;
      const start = `Your ${NAMES[kind]} let`;
      const fix = `Let in only the person each part belongs to, such as: ${FIX[kind]}`;
      const below = kind === "database" && who === "all" ? " Stricter rules further down don't change that." : "";
      const [severity, confidence, message]: [Hit["severity"], Hit["confidence"], string] =
        who === "all"
          ? write
            ? [
                everything ? "critical" : r.adds ? "medium" : "high",
                "high",
                `${start} anyone ${what} ${place}, without signing in.${below} ${fix}`,
              ]
            : everything
              ? ["high", "medium", `${start} anyone read everything, without signing in.${below} ${fix}`]
              : [
                  "medium",
                  "low",
                  `${start} anyone read ${place}, without signing in. That's fine for data that's meant to be public.${below} If this isn't: ${fix}`,
                ]
          : who === "signed in"
            ? write
              ? [
                  r.adds ? "low" : "medium",
                  r.adds ? "low" : "medium",
                  `${start} anyone with an account ${what} ${place}, whoever it belongs to. ${fix}`,
                ]
              : [
                  "low",
                  "low",
                  `${start} anyone with an account read ${place}, whoever it belongs to. If that's not on purpose: ${fix}`,
                ]
            : [
                "medium",
                "high",
                `${start} anyone ${what} ${place} until ${new Date(who.until).toISOString().slice(0, 10)}, without signing in. After that, nobody gets in, and the app stops working. ${fix}`,
              ];
      hits.push({ rule: OPEN_RULES, path, line: r.line, severity, confidence, message });
    }
  }
  return { hits, unread };
}
