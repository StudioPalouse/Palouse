import type { Hit } from "./routes.ts";
import { cut, Reader, readSql, type Statement } from "./sql.ts";

export const NO_ROW_SECURITY = "palouse-supabase-no-row-security";
export const OPEN_POLICY = "palouse-supabase-open-policy";
export const GOES_AROUND = "palouse-supabase-skips-row-security";

type Spot = { path: string; line: number };
type Role = "anon" | "authenticated";
const ROLES: Role[] = ["anon", "authenticated"];
const RIGHTS = ["select", "insert", "update", "delete"] as const;
type Right = (typeof RIGHTS)[number];
/** What the migrations say about a right. Nothing said means it depends on the project's settings. */
type Access = Map<`${Role} ${Right}` | `${Role | "public"} execute`, boolean>;

type Policy = {
  name: string;
  command: Right | "all";
  roles: string[];
  restrictive: boolean;
  using: Statement | null;
  check: Statement | null;
  spot: Spot;
};
type Relation = {
  name: string;
  kind: "table" | "view" | "materialized view";
  spot: Spot;
  /** Row-level security. "maybe" when code that we can't follow turns it on. */
  security: boolean | "maybe" | null;
  /** For a view: whether it runs with the rights of the person asking. */
  invoker: boolean;
  policies: Map<string, Policy>;
  access: Access;
};
type Routine = {
  name: string;
  args: string[][];
  definer: boolean;
  harmless: boolean;
  code: string;
  spot: Spot;
  access: Access;
};

const PUBLIC = "public";
/** Supabase turns row-level security on for these itself. */
const BUILT_IN = new Set(["storage.objects", "storage.buckets", "realtime.messages"]);
const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 80);
/** A name the way it has to be written in SQL. */
const quote = (name: string) =>
  name
    .split(".")
    .map((p) => (/^[a-z_][a-z0-9_]*$/.test(p) ? p : `"${p.replaceAll('"', '""')}"`))
    .join(".")
    .slice(0, 120);

/** Takes brackets off the outside. */
function bare(words: Statement): Statement {
  let now = words;
  for (;;) {
    const r = new Reader(now);
    const inside = r.brackets();
    if (!inside || !r.done) return now;
    now = inside;
  }
}
/** Who a condition lets in: "all", "signed in" for anyone with an account, or null when it looks at more than that. */
export function letsIn(condition: Statement, depth = 0): "all" | "signed in" | null {
  if (depth > 20) return null;
  const words = bare(condition);
  const either = cut(words, "or");
  if (either.length > 1) {
    const each = either.map((e) => letsIn(e, depth + 1));
    return each.includes("all") ? "all" : each.includes("signed in") ? "signed in" : null;
  }
  const both = cut(words, "and");
  if (both.length > 1) {
    const each = both.map((e) => letsIn(e, depth + 1));
    return each.includes(null) ? null : each.includes("signed in") ? "signed in" : "all";
  }
  const said = words
    .filter((w) => !["(", ")", "select"].includes(w.text) || w.kind === "string")
    .map((w) => (w.kind === "string" ? `'${w.text}'` : w.text))
    .join(" ")
    .replace(/ : : \w+/g, "");
  if (said === "true" || said === "'t'" || said === "not false" || /^('[^']*'|\d+|true|false) = \1$/.test(said))
    return "all";
  if (/^auth \. (uid|jwt) (as \w+ )?is not null$/.test(said)) return "signed in";
  if (/^(auth \. role = 'authenticated'|'authenticated' = auth \. role)$/.test(said)) return "signed in";
  if (/^(auth \. role|current_user) = 'anon'$/.test(said)) return "all";
  return null;
}

/** What a set of migrations leaves behind, worked out one statement at a time. */
export class Database {
  relations = new Map<string, Relation>();
  routines = new Map<string, Routine[]>();
  /** Files with something in them that we couldn't make sense of. */
  readonly unread = new Set<string>();
  /** The schemas that Supabase's API serves. */
  readonly exposed: Set<string>;
  private path = "";
  private lines: number[] = [];
  private schema = PUBLIC;
  /** Rights that new tables and functions get. */
  private defaults: { schema: string; kind: string; access: Access }[] = [];
  private closed = new Set<string>();
  /** A trigger turns row-level security on for new tables. */
  private automatic = false;

  constructor(exposed: Iterable<string> = [PUBLIC]) {
    this.exposed = new Set(exposed);
  }

  run(path: string, text: string) {
    this.path = path;
    this.lines = [0];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) this.lines.push(i + 1);
    this.schema = PUBLIC;
    this.all(text, 0, 0);
  }
  private all(text: string, from: number, depth: number) {
    const { statements, broken } = readSql(text, from);
    if (broken) this.unread.add(this.path);
    for (const s of statements) if (!this.statement(s, depth)) this.unread.add(this.path);
  }
  private spot(from: number): Spot {
    const at = this.fixed ?? from;
    let [low, high] = [0, this.lines.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((this.lines[middle] ?? 0) <= at) low = middle;
      else high = middle - 1;
    }
    return { path: this.path, line: low + 1 };
  }
  private full = (parts: string[]) => (parts.length > 1 ? parts.slice(-2).join(".") : `${this.schema}.${parts[0]}`);
  private names(r: Reader): string[] {
    const all: string[] = [];
    do {
      r.eat("only");
      const n = r.name();
      if (!n) break;
      all.push(this.full(n));
      r.eat("*");
      r.brackets();
    } while (r.eat(","));
    return all;
  }
  /** The table, or a stand-in for one that was made outside the migrations. */
  private table(name: string, at: number): Relation {
    const known = this.relations.get(name);
    if (known) return known;
    const made: Relation = {
      name,
      kind: "table",
      spot: this.spot(at),
      security: BUILT_IN.has(name) ? true : null,
      invoker: false,
      policies: new Map(),
      access: new Map(),
    };
    this.relations.set(name, made);
    return made;
  }
  private starting(name: string, kind: string): Access {
    const schema = name.split(".")[0] ?? "";
    return new Map(this.defaults.filter((d) => d.schema === schema && d.kind === kind).flatMap((d) => [...d.access]));
  }

  /** Whether it was understood, or has nothing to do with who gets in. */
  private statement(words: Statement, depth: number): boolean {
    const r = new Reader(words);
    const at = words[0]?.at ?? 0;
    if (r.eat("create")) return this.create(r, at);
    if (r.eat("alter")) return this.alter(r, at);
    if (r.eat("drop")) return this.drop(r);
    if (r.eat("grant")) return this.rights(r, true);
    if (r.eat("revoke")) return this.rights(r, false);
    if (r.eat("set")) {
      if (!r.eat("local")) r.eat("session");
      if (r.eat("search_path")) {
        r.at++;
        const w = r.words[r.at];
        this.schema = w?.kind === "string" && !w.text ? "" : (w?.text.split(",")[0]?.trim() ?? PUBLIC);
      }
      return true;
    }
    if (r.eat("do")) return this.block(words, depth);
    return true;
  }

  private create(r: Reader, at: number): boolean {
    r.eat("or replace");
    if (["temp", "temporary", "global temporary", "local temporary", "foreign"].some((w) => r.eat(w))) return true;
    r.eat("unlogged");
    if (r.eat("table")) {
      const maybe = r.eat("if not exists");
      const n = r.name();
      if (!n) return false;
      const name = this.full(n);
      const known = this.relations.get(name);
      if (known && (maybe || known.security !== null)) return true;
      this.relations.set(name, {
        name,
        kind: "table",
        spot: this.spot(at),
        security: BUILT_IN.has(name) ? true : this.automatic ? "maybe" : false,
        invoker: false,
        policies: known?.policies ?? new Map(),
        access: this.starting(name, "tables"),
      });
      return true;
    }
    const materialized = r.eat("materialized");
    r.eat("recursive");
    if (r.eat("view")) {
      r.eat("if not exists");
      const n = r.name();
      if (!n) return false;
      const name = this.full(n);
      r.brackets();
      const options = r.eat("with") ? r.brackets() : null;
      this.relations.set(name, {
        name,
        kind: materialized ? "materialized view" : "view",
        spot: this.spot(at),
        security: null,
        invoker: options ? invokerIn(options) === true : false,
        policies: new Map(),
        access: this.relations.get(name)?.access ?? this.starting(name, "tables"),
      });
      return true;
    }
    if (r.eat("policy")) return this.policy(r, at);
    if (r.eat("event trigger")) {
      const runs = r.find("execute");
      if (runs < 0) return true;
      r.at = runs;
      if (!r.eat("function")) r.eat("procedure");
      const n = r.name();
      if (n && this.enabling.has(this.full(n))) this.automatic = true;
      return true;
    }
    if (r.eat("function")) return this.routine(r, at);
    return true;
  }
  /** Functions that turn row-level security on. */
  private enabling = new Set<string>();

  private routine(r: Reader, at: number): boolean {
    const n = r.name();
    if (!n) return false;
    const name = this.full(n);
    const args = r.brackets();
    if (!args) return false;
    const types = argumentsIn(args);
    const rest = r.words.slice(r.at);
    const body = rest.filter((w) => w.kind === "string").reduce((a, b) => (b.text.length > a.length ? b.text : a), "");
    const code = body || rest.map((w) => w.text).join(" ");
    if (/enable\s+row\s+level\s+security/i.test(code)) this.enabling.add(name);
    const all = this.routines.get(name) ?? [];
    const before = all.find((f) => JSON.stringify(f.args) === JSON.stringify(types));
    const made: Routine = {
      name,
      args: types,
      definer: r.find("security definer") >= 0,
      // Nobody can call a trigger's function, and one that's immutable can't read a table.
      harmless:
        ["returns trigger", "returns event_trigger", "immutable"].some((w) => r.find(w) >= 0) ||
        // It gives yes or no, the way policies ask for it.
        (/^returns (boolean|bool)$/.test(textAfter(rest, "returns")) &&
          !/\b(insert|update|delete|truncate)\b/i.test(code)) ||
        // It never gets to a table.
        !/\b(from|join|into|update|truncate|execute|perform|call)\b/i.test(code) ||
        // A link with a token in it is how someone without an account gets in.
        args.some((w) => /token|secret/.test(w.text)),
      code,
      spot: this.spot(at),
      access: before?.access ?? this.starting(name, "functions"),
    };
    this.routines.set(name, [...all.filter((f) => f !== before), made]);
    return true;
  }

  /** Whether a function finds out who's asking, itself or in another function that it calls. */
  private asks(code: string, seen = new Set<string>()): boolean {
    if (/\bauth\s*\.\s*(uid|jwt|role|email)\s*\(|request\.jwt/i.test(code)) return true;
    for (const [, schema, name] of code.matchAll(/(?:\b(\w{1,63})\s?\.\s?)?\b(\w{1,63})\s?\(/g)) {
      const full = `${schema ?? PUBLIC}.${name}`.toLowerCase();
      if (seen.has(full)) continue;
      seen.add(full);
      const known = this.routines.get(full);
      if (known?.some((f) => this.asks(f.code, seen))) return true;
      // Made outside the migrations, so its name is all there is to go by.
      if (
        !known &&
        /^(is|has|check|require|assert)_\w*(admin|member|owner|role|permission|access|staff|user)/i.test(name ?? "")
      )
        return true;
    }
    return false;
  }

  private policy(r: Reader, at: number): boolean {
    r.eat("if not exists");
    const title = r.one();
    if (title === null || !r.eat("on")) return false;
    const n = r.name();
    if (!n) return false;
    const table = this.table(this.full(n), at);
    let restrictive = false;
    if (r.eat("as")) restrictive = r.one() === "restrictive";
    let command: Policy["command"] = "all";
    if (r.eat("for")) {
      const said = r.one();
      if (said !== "all" && !RIGHTS.includes(said as Right)) return false;
      command = said as Policy["command"];
    }
    const policy: Policy = {
      name: title,
      command,
      roles: ["public"],
      restrictive,
      using: null,
      check: null,
      spot: this.spot(at),
    };
    if (!conditions(r, policy)) return false;
    table.policies.set(title, policy);
    return true;
  }

  private alter(r: Reader, at: number): boolean {
    if (r.eat("table")) {
      r.eat("if exists");
      r.eat("only");
      if (r.eat("all")) return true;
      const n = r.name();
      if (!n) return false;
      const name = this.full(n);
      r.eat("*");
      const relation = this.relations.get(name);
      for (const action of cut(r.words.slice(r.at), ",")) {
        const a = new Reader(action);
        if (a.eat("enable row level security")) this.table(name, at).security = true;
        else if (a.eat("disable row level security")) {
          const table = this.table(name, at);
          table.security = false;
          table.spot = this.spot(at);
        } else if (a.eat("rename to")) this.move(name, `${name.split(".")[0]}.${a.one()}`);
        else if (a.eat("set schema")) this.move(name, `${a.one()}.${name.split(".")[1]}`);
        else if (relation && relation.kind !== "table" && (a.eat("set") || a.eat("reset"))) this.options(relation, a);
      }
      return true;
    }
    r.eat("materialized");
    if (r.eat("view")) {
      r.eat("if exists");
      const n = r.name();
      const relation = n && this.relations.get(this.full(n));
      if (!relation) return !!n;
      const reset = r.eat("reset");
      if (reset || r.eat("set")) {
        if (r.eat("schema")) this.move(relation.name, `${r.one()}.${relation.name.split(".")[1]}`);
        else if (reset) relation.invoker = false;
        else this.options(relation, r);
      } else if (r.eat("rename to")) this.move(relation.name, `${relation.name.split(".")[0]}.${r.one()}`);
      return true;
    }
    if (r.eat("policy")) {
      const title = r.one();
      if (title === null || !r.eat("on")) return false;
      const n = r.name();
      if (!n) return false;
      const table = this.table(this.full(n), at);
      const known = table.policies.get(title);
      if (r.eat("rename to")) {
        const next = r.one();
        if (next === null) return false;
        table.policies.delete(title);
        if (known) table.policies.set(next, { ...known, name: next });
        return true;
      }
      const policy: Policy = known ?? {
        name: title,
        command: "all",
        roles: ["public"],
        restrictive: false,
        using: null,
        check: null,
        spot: this.spot(at),
      };
      policy.spot = this.spot(at);
      if (!conditions(r, policy)) return false;
      table.policies.set(title, policy);
      return true;
    }
    if (r.eat("function")) {
      const n = r.name();
      if (!n) return false;
      const args = r.brackets();
      for (const f of this.named(this.full(n), args)) {
        if (r.find("security definer") >= 0) {
          f.definer = true;
          f.spot = this.spot(at);
        }
        if (r.find("security invoker") >= 0) f.definer = false;
      }
      return true;
    }
    if (r.eat("default privileges")) {
      const inSchema = r.find("in schema");
      const schemas: string[] = [];
      if (inSchema >= 0) {
        const s = new Reader(r.words, inSchema);
        do schemas.push(s.one() ?? "");
        while (s.eat(","));
      }
      const [grant, revoke] = [r.find("grant"), r.find("revoke")];
      if (grant < 0 && revoke < 0) return false;
      const given = grant >= 0;
      const right = new Reader(r.words, given ? grant : revoke);
      const said = this.said(right);
      if (!said) return false;
      const kind = right.one() ?? "";
      for (const schema of schemas.length ? schemas : this.exposed) {
        const access: Access = new Map();
        this.set(access, said, rolesIn(right.words, right.at), given, kind === "functions" || kind === "routines");
        this.defaults.push({ schema, kind: kind === "routines" ? "functions" : kind, access });
      }
      return true;
    }
    return true;
  }
  private options(relation: Relation, r: Reader) {
    const list = r.brackets();
    const said = list && invokerIn(list);
    if (said !== null) relation.invoker = said;
  }
  private move(from: string, to: string) {
    const relation = this.relations.get(from);
    if (!relation) return;
    this.relations.delete(from);
    this.relations.set(to, { ...relation, name: to });
  }
  private named(name: string, args: Statement | null): Routine[] {
    const all = this.routines.get(name) ?? [];
    if (!args || all.length < 2) return all;
    const asked = argumentsIn(args);
    const fits = all.filter(
      (f) => f.args.length === asked.length && f.args.every((a, i) => a.some((type) => asked[i]?.includes(type))),
    );
    return fits.length ? fits : all.filter((f) => f.args.length === asked.length);
  }

  private drop(r: Reader): boolean {
    if (r.eat("policy")) {
      r.eat("if exists");
      const title = r.one();
      if (title === null || !r.eat("on")) return false;
      const n = r.name();
      if (!n) return false;
      this.relations.get(this.full(n))?.policies.delete(title);
      return true;
    }
    r.eat("materialized");
    if (r.eat("table") || r.eat("view")) {
      r.eat("if exists");
      for (const n of this.names(r)) this.relations.delete(n);
      return true;
    }
    if (r.eat("function")) {
      r.eat("if exists");
      do {
        const n = r.name();
        if (!n) return false;
        const name = this.full(n);
        const gone = new Set(this.named(name, r.brackets()));
        this.routines.set(
          name,
          (this.routines.get(name) ?? []).filter((f) => !gone.has(f)),
        );
      } while (r.eat(","));
      return true;
    }
    if (r.eat("schema")) {
      r.eat("if exists");
      const name = r.one();
      for (const n of [...this.relations.keys()]) if (n.startsWith(`${name}.`)) this.relations.delete(n);
      for (const n of [...this.routines.keys()]) if (n.startsWith(`${name}.`)) this.routines.delete(n);
      return true;
    }
    if (r.eat("event trigger")) this.automatic = false;
    return true;
  }

  /** The rights in "grant select, insert (name) on", and moves past "on". Null when it's about something else. */
  private said(r: Reader): string[] | null {
    r.eat("grant option for");
    const said: string[] = [];
    while (!r.eat("on")) {
      const w = r.one();
      if (w === null) return null;
      if (w !== "privileges") said.push(w);
      r.brackets();
      r.eat(",");
    }
    return said;
  }
  private set(access: Access, said: string[], roles: string[], given: boolean, routine: boolean) {
    if (routine) {
      if (said.includes("all") || said.includes("execute"))
        for (const role of [...ROLES, "public"] as const)
          if (roles.includes(role)) access.set(`${role} execute`, given);
      return;
    }
    // Taking a right from "public" leaves what a role was given by name.
    for (const role of ROLES.filter((x) => roles.includes(x) || (given && roles.includes("public"))))
      for (const right of RIGHTS)
        if (said.includes("all") || said.includes(right)) access.set(`${role} ${right}`, given);
  }
  private rights(r: Reader, given: boolean): boolean {
    const said = this.said(r);
    // "grant admin to someone" hands over a role, which has nothing to do with tables.
    if (!said) return r.find("on") < 0;
    const roles = rolesIn(r.words, r.at);
    if (r.eat("schema")) {
      const schemas: string[] = [];
      do schemas.push(r.one() ?? "");
      while (r.eat(","));
      for (const schema of schemas)
        for (const role of ROLES)
          if (roles.includes(role) && (said.includes("usage") || said.includes("all"))) {
            if (given) this.closed.delete(`${role} ${schema}`);
            else this.closed.add(`${role} ${schema}`);
          }
      return true;
    }
    if (r.eat("all")) {
      const kind = r.one() ?? "";
      if (!r.eat("in schema")) return false;
      const schemas: string[] = [];
      do schemas.push(r.one() ?? "");
      while (r.eat(","));
      const inside = (name: string) => schemas.includes(name.split(".")[0] ?? "");
      if (kind === "tables")
        for (const t of this.relations.values()) if (inside(t.name)) this.set(t.access, said, roles, given, false);
      if (kind === "functions" || kind === "routines")
        for (const f of [...this.routines.values()].flat())
          if (inside(f.name)) this.set(f.access, said, roles, given, true);
      return true;
    }
    if (r.eat("function") || r.eat("routine") || r.eat("procedure")) {
      do {
        const n = r.name();
        if (!n) return false;
        for (const f of this.named(this.full(n), r.brackets())) this.set(f.access, said, roles, given, true);
      } while (r.eat(","));
      return true;
    }
    if (
      ["sequence", "type", "database", "language", "foreign", "domain", "parameter", "large", "tablespace"].some((w) =>
        r.eat(w),
      )
    )
      return true;
    r.eat("table");
    const names = this.names(r);
    if (!names.length) return false;
    for (const n of names) {
      const relation = this.relations.get(n);
      if (relation) this.set(relation.access, said, roles, given, false);
    }
    return true;
  }

  /** "do $$ … $$": the statements inside, and the common ways to go over a list of tables. */
  private block(words: Statement, depth: number): boolean {
    const body = words.find((w) => w.kind === "string");
    if (!body || depth > 3) return false;
    const { statements, broken } = readSql(body.text, body.at);
    const all = statements.flat();
    let understood = !broken;
    // "foreach t in array array['notes', 'carriers'] loop"
    const lists = new Map<string, string[]>();
    for (const [i, w] of all.entries()) {
      if (w.kind !== "word" || w.text !== "foreach") continue;
      const start = all.findIndex((x, k) => k > i && k < i + 8 && x.kind === "sign" && x.text === "[");
      const end = all.findIndex((x, k) => k > start && x.kind === "sign" && x.text === "]");
      if (start < 0 || end < 0) continue;
      const items = all.slice(start + 1, end).filter((x) => x.kind === "string");
      lists.set(
        all[i + 1]?.text ?? "",
        items.slice(0, 1_000).map((x) => x.text),
      );
    }
    for (const s of statements) {
      // A statement starts after "begin", "then", "else" or "loop".
      let start = 0;
      let inside = 0;
      for (const [i, w] of s.entries()) {
        if (w.kind === "sign" && w.text === "(") inside++;
        if (w.kind === "sign" && w.text === ")") inside--;
        if (!inside && w.kind === "word" && /^(begin|then|else|loop)$/.test(w.text)) start = i + 1;
      }
      const inner = s.slice(start);
      if (inner[0]?.kind !== "word" || inner[0].text !== "execute") {
        if (inner.length) understood = this.statement(inner, depth + 1) && understood;
        continue;
      }
      const command = inner.find((w) => w.kind === "string");
      const made = command && this.filledIn(inner, command.text, lists);
      if (command && made) {
        const before = this.fixed;
        this.fixed ??= command.at;
        for (const sql of made) this.all(sql, 0, depth + 1);
        this.fixed = before;
      } else if (!this.looped(command?.text ?? body.text, body.text, all)) understood = false;
    }
    return understood;
  }
  /** Where SQL that was put together counts as being. */
  private fixed: number | null = null;

  /** The SQL that "execute format('… %I …', t)" runs, once for each name in the list. Null when a name isn't known. */
  private filledIn(words: Statement, template: string, lists: Map<string, string[]>): string[] | null {
    const r = new Reader(words, 1);
    if (r.words.length === 2) return [template];
    if (!r.eat("format") && !r.eat("pg_catalog . format")) return null;
    const [, ...given] = cut(r.brackets() ?? [], ",");
    if (!r.done) return null;
    // A name can be put together, such as 'read ' || t.
    const values = given.map((g) =>
      cut(g, "|")
        .filter((part) => part.length)
        .reduce<string[] | null>(
          (before, part) => {
            const [only] = part;
            const now = part.length !== 1 || !only ? null : only.kind === "string" ? [only.text] : lists.get(only.text);
            if (!before || !now) return null;
            return Array.from({ length: Math.max(before.length, now.length) }, (_, k) =>
              [before, now].map((list) => list[list.length > 1 ? k : 0] ?? "").join(""),
            );
          },
          [""],
        ),
    );
    const parts = [...template.matchAll(/%(?:(\d+)\$)?([IsL])/g)];
    const used = parts.map((m, i) => values[m[1] ? Number(m[1]) - 1 : i]);
    if (used.some((u) => !u)) return null;
    // One list goes round at a time. Everything else is a single value.
    const times = Math.max(1, ...used.map((u) => u?.length ?? 0));
    return Array.from({ length: times }, (_, k) => {
      let i = 0;
      return template.replace(/%(?:\d+\$)?([IsL])/g, (_all, kind: string) => {
        const list = used[i++] ?? [];
        const value = list[list.length > 1 ? k : 0] ?? "";
        if (kind === "s") return value;
        return kind === "I" ? `"${value.replaceAll('"', '""')}"` : `'${value.replaceAll("'", "''")}'`;
      });
    });
  }
  /** SQL with names that aren't in the code. False when it may change who gets in and nobody can say how. */
  private looped(command: string, block: string, words: Statement): boolean {
    if (!/enable\s+row\s+level\s+security/i.test(command))
      return !/disable\s+row\s+level\s+security|\b(create|alter)\s+policy\b(?![\s\S]*\brename\s+to\b)|\bgrant\b[\s\S]*\b(anon|authenticated|public)\b|\bsecurity\s+definer\b|\bcreate\s+(or\s+replace\s+)?view\b/i.test(
        command,
      );
    // Every table there is, from Postgres's own list.
    const said = block.toLowerCase();
    const every =
      /\b(pg_tables|information_schema\.tables)\b/.test(said) &&
      !/\bnot\s+(in|like)\b|<>|!=|\blike\b|\bin\s*\(/.test(said);
    const schemas = words.filter((w) => w.kind === "string").map((w) => w.text);
    for (const t of this.relations.values())
      if (t.kind === "table" && !t.security) {
        if (every && schemas.includes(t.name.split(".")[0] ?? "")) t.security = true;
        else if (!every) t.security = "maybe";
      }
    return every;
  }

  /** What anyone can get to once all the migrations have run. */
  hits(): Hit[] {
    const out: Hit[] = [];
    const add = (spot: Spot, rule: string, severity: Hit["severity"], confidence: Hit["confidence"], message: string) =>
      out.push({ rule, ...spot, severity, confidence, message });
    for (const t of this.relations.values()) {
      const schema = t.name.split(".")[0] ?? "";
      const can = (role: Role, right: Right) =>
        this.closed.has(`${role} ${schema}`) ? false : (t.access.get(`${role} ${right}`) ?? null);
      const rights = ROLES.flatMap((role) => RIGHTS.map((right) => can(role, right)));
      const name = quote(t.name);
      const say = short(t.name.replace(/^public\./, ""));
      if (this.exposed.has(schema) && rights.some((x) => x !== false)) {
        if (t.kind === "table" && (t.security === false || t.security === "maybe")) {
          const given = rights.includes(true);
          const policies = t.policies.size
            ? " It has policies, but they do nothing until row-level security is on."
            : "";
          const fix = `Turn it on in a new migration: alter table ${name} enable row level security; Then add a policy for each group of people who need it, such as: create policy "Owners only" on ${name} for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);`;
          if (t.security === "maybe")
            add(
              t.spot,
              NO_ROW_SECURITY,
              "low",
              "low",
              `Palouse can't tell whether row-level security is on for the table ${say}. Your migrations turn it on with code that has to run first. Check it in the Supabase dashboard. If it's off, anyone with your app's public key may read and change every row. ${fix}`,
            );
          else if (given)
            add(
              t.spot,
              NO_ROW_SECURITY,
              "critical",
              "high",
              `In your migrations, the table ${say} has no row-level security, and they give the app's public roles access to it. Anyone with your app's public key, which is in its web page, can reach every row.${policies} ${fix}`,
            );
          else if (rights.every((x, i) => x === false || RIGHTS[i % RIGHTS.length] === "select"))
            add(
              t.spot,
              NO_ROW_SECURITY,
              "medium",
              "medium",
              `In your migrations, the table ${say} has no row-level security. Nobody can change it through the API, but unless a setting in your Supabase project protects it, anyone with your app's public key can read every row. That's fine for data that's meant to be public. If this isn't: ${fix}`,
            );
          else
            add(
              t.spot,
              NO_ROW_SECURITY,
              "high",
              "medium",
              `In your migrations, the table ${say} has no row-level security. Unless a setting in your Supabase project protects it, anyone with your app's public key, which is in its web page, can read and change every row.${policies} ${fix}`,
            );
        }
        if (t.kind !== "table" && !t.invoker && ROLES.some((role) => can(role, "select") !== false)) {
          const why = `In your migrations, the ${t.kind} ${say} shows its data to anyone who can reach it, because it skips the row-level security of the tables behind it.`;
          add(
            t.spot,
            GOES_AROUND,
            "medium",
            "medium",
            t.kind === "view"
              ? `${why} Unless that's on purpose, add this in a new migration: alter view ${name} set (security_invoker = true);`
              : `${why} Unless that's on purpose, add this in a new migration: revoke all on ${name} from anon, authenticated;`,
          );
        }
      }
      if (t.kind !== "table" || t.security === false) continue;
      if (!this.exposed.has(schema) && !BUILT_IN.has(t.name)) continue;
      for (const p of t.policies.values()) {
        const found = this.open(t, p, can);
        if (!found) continue;
        const who = found.who === "all" ? "anyone, signed in or not," : "anyone with an account";
        const what = found.changes ? "change" : "read";
        const where = `the policy "${short(p.name)}" on ${say}`;
        const limit = `Change its condition so it looks at who's asking, such as: alter policy ${quote(p.name.replaceAll(".", " "))} on ${name} ${p.command === "insert" ? "with check" : "using"} ((select auth.uid()) = user_id);`;
        if (found.changes && found.adds)
          add(
            p.spot,
            OPEN_POLICY,
            "medium",
            "medium",
            `In your migrations, ${where} lets ${who} add rows, with anything in them. That can be fine for a contact form, if something limits how many. If this isn't one: ${limit}`,
          );
        else if (found.changes)
          add(
            p.spot,
            OPEN_POLICY,
            "high",
            found.who === "all" ? "high" : "medium",
            `In your migrations, ${where} lets ${who} change every row. ${limit}`,
          );
        else
          add(
            p.spot,
            OPEN_POLICY,
            "medium",
            "low",
            `In your migrations, ${where} lets ${who} ${what} every row. That's fine for data that's meant to be public. If this isn't: ${limit}`,
          );
      }
    }
    for (const f of [...this.routines.values()].flat()) {
      const name = f.name;
      const schema = name.split(".")[0] ?? "";
      if (!f.definer || f.harmless || !this.exposed.has(schema) || this.asks(f.code)) continue;
      const says = (role: Role | "public") => f.access.get(`${role} execute`);
      const left = ROLES.filter(
        (role) => !this.closed.has(`${role} ${schema}`) && (says(role) !== false || says("public") !== false),
      );
      if (!left.length) continue;
      // Supabase used to let these roles call every function by name. In newer projects, taking it from "public" is enough.
      const unsure = says("public") === false && left.every((role) => says(role) === undefined);
      // Someone opened it to everyone by name, so it's likely meant to be public.
      const meant = says("anon") || unsure ? "low" : "medium";
      add(
        f.spot,
        GOES_AROUND,
        meant,
        meant,
        `In your migrations, the function ${short(name.replace(/^public\./, ""))} runs with its owner's rights, so it skips row-level security, and it doesn't check who's asking. Anyone can call it through Supabase's API. Check auth.uid() inside it, change security definer to security invoker, or add this in a new migration: revoke execute on function ${quote(name)} from public, anon, authenticated;`,
      );
    }
    return out;
  }

  /** What a policy opens up, and to whom. */
  private open(t: Relation, p: Policy, can: (role: Role, right: Right) => boolean | null) {
    if (p.restrictive) return null;
    const everyone = p.roles.includes("public") || p.roles.includes("anon");
    if (!everyone && !p.roles.includes("authenticated")) return null;
    const using = p.using && letsIn(p.using);
    const check = p.check ? letsIn(p.check) : p.command === "insert" ? null : using;
    const by: Record<Right, ReturnType<typeof letsIn>> = { select: using, delete: using, update: using, insert: check };
    // A stricter policy that has to be met as well.
    const alsoNeeds = (right: Right) =>
      [...t.policies.values()].some((o) => {
        const condition = right === "insert" ? (o.check ?? o.using) : o.using;
        return o.restrictive && (o.command === "all" || o.command === right) && condition && !letsIn(condition);
      });
    const roles: Role[] = everyone ? (p.roles.includes("public") ? ROLES : ["anon"]) : ["authenticated"];
    const reach = RIGHTS.filter((right) => p.command === "all" || p.command === right)
      .filter((right) => by[right] && !alsoNeeds(right))
      .flatMap((right) => {
        const left = roles.filter((role) => can(role, right) !== false && (role !== "anon" || by[right] === "all"));
        return left.length ? [{ right, who: left.includes("anon") ? ("all" as const) : ("signed in" as const) }] : [];
      });
    if (!reach.length) return null;
    const changes = reach.filter((x) => x.right !== "select");
    const counted = changes.length ? changes : reach;
    return {
      changes: changes.length > 0,
      adds: changes.every((x) => x.right === "insert"),
      who: counted.some((x) => x.who === "all") ? ("all" as const) : ("signed in" as const),
    };
  }
}

const SAME: Record<string, string> = {
  int: "integer",
  int4: "integer",
  int8: "bigint",
  bool: "boolean",
  varchar: "character varying",
  timestamptz: "timestamp with time zone",
};
function argumentsIn(list: Statement): string[][] {
  if (!list.length) return [];
  return cut(list, ",").map((words) => {
    const end = words.findIndex(
      (w) => (w.kind === "word" && w.text === "default") || (w.kind === "sign" && w.text === "="),
    );
    const said = (end < 0 ? words : words.slice(0, end)).filter((w, i) => i || !/^(in|inout|variadic)$/.test(w.text));
    const type = (part: Statement) => {
      const text = part
        .map((w) => w.text)
        .join(" ")
        .replace(/^(public|pg_catalog) \. /, "");
      return SAME[text] ?? text;
    };
    return said.length > 1 ? [type(said), type(said.slice(1))] : [type(said)];
  });
}
/** The word after another one, with it: "returns boolean". */
function textAfter(words: Statement, word: string) {
  const i = words.findIndex((w) => w.kind === "word" && w.text === word);
  return i < 0 ? "" : `${word} ${words[i + 1]?.text}`;
}
function invokerIn(options: Statement): boolean | null {
  for (const o of cut(options, ",")) {
    const [key, sign, value] = o;
    if (key?.text !== "security_invoker") continue;
    return !sign || /^(true|on|1|yes)$/i.test(value?.text ?? "");
  }
  return null;
}
/** The roles after the last "to" or "from". */
function rolesIn(words: Statement, from: number): string[] {
  const at = words.findLastIndex((w, i) => i >= from && w.kind === "word" && (w.text === "to" || w.text === "from"));
  return at < 0
    ? []
    : words
        .slice(at + 1)
        .filter((w) => w.kind !== "sign")
        .map((w) => w.text);
}
/** "to authenticated using (…) with check (…)". False when it doesn't fit. */
function conditions(r: Reader, policy: Policy): boolean {
  if (r.eat("to")) {
    policy.roles = [];
    do {
      const role = r.one();
      if (role === null) return false;
      policy.roles.push(role);
    } while (r.eat(","));
  }
  if (r.eat("using")) {
    policy.using = r.brackets();
    if (!policy.using) return false;
  }
  if (r.eat("with check")) {
    policy.check = r.brackets();
    if (!policy.check) return false;
  }
  return r.done;
}

/** The schemas in config.toml that the API serves. */
function served(config: string): string[] {
  const at = config.search(/^\[api\]/m);
  if (at < 0) return [PUBLIC];
  const api = config.slice(at + 5).split(/^\[/m)[0] ?? "";
  const listed = /^schemas *= *\[([^\]]*)\]/m.exec(api)?.[1];
  return listed ? [...listed.matchAll(/"([^"\n]+)"/g)].map((m) => m[1] ?? "") : [PUBLIC];
}

/** Files that hold a database's migrations, by the folder that "supabase" is in. */
export function openTables(texts: ReadonlyMap<string, string>): { hits: Hit[]; unread: string[] } {
  const projects = new Map<string, { migrations: string[]; others: string[] }>();
  for (const path of texts.keys()) {
    const [, root, rest] = /^(.*?(?:^|\/)supabase\/)(.+\.sql)$/.exec(path) ?? [];
    if (root === undefined || !rest) continue;
    const project = projects.get(root) ?? { migrations: [], others: [] };
    if (/^migrations\/[^/]+$/.test(rest) && !/\.down\.sql$/.test(rest)) project.migrations.push(path);
    else if (/^(schema\.sql|schemas\/.+)$/.test(rest)) project.others.push(path);
    projects.set(root, project);
  }
  const hits: Hit[] = [];
  const unread: string[] = [];
  for (const [root, { migrations, others }] of projects) {
    const files = migrations.length ? migrations : others;
    if (!files.length) continue;
    // Supabase only runs files that start with a number, so a rollback kept beside them never runs.
    const numbered = files.filter((f) => /\/\d+_[^/]*$/.test(f));
    const run = migrations.length && numbered.length ? numbered : files;
    const config = texts.get(`${root}config.toml`) ?? "";
    const schemas = served(config);
    const database = new Database(schemas.filter((s) => s !== "graphql_public"));
    // By name, which is how Supabase orders them.
    for (const path of run.sort((a, b) => (a < b ? -1 : 1))) database.run(path, texts.get(path) ?? "");
    hits.push(...database.hits());
    unread.push(...database.unread);
  }
  return { hits, unread };
}
