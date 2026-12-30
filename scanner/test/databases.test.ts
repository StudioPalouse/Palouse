import { describe, expect, it } from "vitest";
import { openRules, readRules, readTree } from "../src/checks/firebase.ts";
import { readSql } from "../src/checks/sql.ts";
import { openTables } from "../src/checks/supabase.ts";

/** What's found in these migrations, in order: "critical no-row-security 1". */
const check = (migrations: string[], more: Record<string, string> = {}) => {
  const files = migrations.map((sql, i) => [`supabase/migrations/000${i + 1}_x.sql`, sql] as const);
  const { hits, unread } = openTables(new Map([...files, ...Object.entries(more)]));
  return { said: hits.map((h) => `${h.severity} ${h.rule.replace("palouse-supabase-", "")} ${h.line}`), hits, unread };
};
const said = (...migrations: string[]) => check(migrations).said;
const TABLE = "create table notes (id uuid primary key, user_id uuid, body text);";
const ON = "alter table notes enable row level security;";
const OWNER = "(select auth.uid()) = user_id";

describe("tables without row-level security", () => {
  it("are critical when the public roles have access, and high when the code doesn't say", () => {
    expect(said(TABLE)).toEqual(["high no-row-security 1"]);
    for (const grant of [
      "grant select on notes to anon;",
      'GRANT ALL ON TABLE "public"."notes" TO "authenticated";',
      "grant all on all tables in schema public to anon, authenticated;",
    ])
      expect(said(TABLE, grant)).toEqual(["critical no-row-security 1"]);
    expect(said("alter default privileges in schema public grant all on tables to anon;", TABLE)).toEqual([
      "critical no-row-security 1",
    ]);
  });
  it("follow later migrations, on and off", () => {
    expect(said(TABLE, ON)).toEqual([]);
    expect(said(TABLE, ON, "alter table public.notes disable row level security;")).toEqual(["high no-row-security 1"]);
    expect(said(TABLE, "alter table notes rename to memos;", "alter table memos enable row level security;")).toEqual(
      [],
    );
    expect(said(TABLE, "drop table if exists notes cascade;")).toEqual([]);
    expect(said(TABLE, "alter table notes add column x int, enable row level security;")).toEqual([]);
    expect(said(TABLE, ON, "create table if not exists notes (id int);")).toEqual([]);
  });
  it("don't count where the API can't reach them", () => {
    expect(said(TABLE, "revoke all on notes from anon, authenticated;")).toEqual([]);
    expect(said(TABLE, "revoke all on notes from anon;")).toEqual(["high no-row-security 1"]);
    const reading = check([TABLE, "revoke insert, update, delete on notes from anon, authenticated;"]).hits;
    expect(reading).toMatchObject([{ severity: "medium", confidence: "medium" }]);
    expect(said("create table private.notes (id int);", "create temp table x (id int);")).toEqual([]);
    const config = '[db]\nport = 1\n[api]\nenabled = true\nschemas = ["public", "app"]\n[auth]\n';
    expect(check(["create table app.notes (id int);"], { "supabase/config.toml": config }).said).toHaveLength(1);
  });
  it("read blocks that go over a list of tables", () => {
    const loop = (list: string) =>
      `do $$ declare t text; begin foreach t in array array[${list}] loop execute format('alter table public.%I enable row level security', t); end loop; end $$;`;
    expect(said(TABLE, loop("'notes'"))).toEqual([]);
    expect(
      said(TABLE, "do $$ begin if true then alter table notes enable row level security; end if; end $$;"),
    ).toEqual([]);
    expect(said(TABLE, "do $$ begin execute 'alter table notes enable row level security'; end $$;")).toEqual([]);
    const every = `do $$ declare r record; begin for r in select tablename from pg_tables where schemaname = 'public' loop execute format('alter table %I enable row level security', r.tablename); end loop; end $$;`;
    expect(said(TABLE, every)).toEqual([]);
  });
  it("fill in the names that a block goes over, for policies and rights too", () => {
    const run = (command: string) =>
      `do $$ declare t text; begin foreach t in array array['notes'] loop execute format('${command}', t); end loop; end $$;`;
    expect(said(TABLE, ON, run('create policy "open" on public.%I for all using (true)'))).toEqual([
      "high open-policy 1",
    ]);
    const named = `do $$ begin foreach t in array array['notes'] loop execute format('create policy %I on %I using (true)', 'all ' || t, t); end loop; end $$;`;
    expect(said(TABLE, ON, named)).toEqual(["high open-policy 1"]);
    expect(said(TABLE, run("grant all on %1$I to anon"))).toEqual(["critical no-row-security 1"]);
    expect(said(TABLE, run("revoke all on %I from anon, authenticated"))).toEqual([]);
    expect(
      check([TABLE, ON, "do $$ begin execute format('alter table x drop constraint %I', c); end $$;"]).unread,
    ).toEqual([]);
  });
  it("say so when nobody can tell, and never pass", () => {
    const { said: found, unread } = check([
      TABLE,
      "do $$ begin for t in select name from my_list loop execute format('alter table %I enable row level security', t); end loop; end $$;",
    ]);
    expect(found).toEqual(["low no-row-security 1"]);
    expect(unread).toEqual(["supabase/migrations/0002_x.sql"]);
  });
  it("read migrations in the order of their names, without the ones that undo them", () => {
    const { hits } = openTables(
      new Map([
        ["supabase/migrations/0002_on.sql", ON],
        ["supabase/migrations/0001_make.sql", TABLE],
        ["supabase/migrations/0001_make.down.sql", "drop table notes;"],
        ["supabase/migrations/rollback_0002.sql", "alter table notes disable row level security;"],
      ]),
    );
    expect(hits).toEqual([]);
  });
});

describe("policies", () => {
  const policy = (rest: string, ...more: string[]) => said(TABLE, ON, `create policy "p" on notes ${rest};`, ...more);
  it("are found when they let everyone change things", () => {
    expect(policy("using (true)")).toEqual(["high open-policy 1"]);
    expect(policy("for all to public using ((true)) with check (true)")).toEqual(["high open-policy 1"]);
    expect(policy("for insert with check (true)")).toEqual(["medium open-policy 1"]);
    expect(policy(`for update using (true) with check (${OWNER})`)).toEqual(["high open-policy 1"]);
    expect(policy(`for delete using (${OWNER} or 1 = 1)`)).toEqual(["high open-policy 1"]);
    expect(policy("for delete to authenticated using (true)")).toEqual(["high open-policy 1"]);
    expect(policy("for delete using (auth.role() = 'authenticated')")).toEqual(["high open-policy 1"]);
  });
  it("are less serious when they only let everyone read", () => {
    const { hits } = check([TABLE, ON, "create policy p on notes for select using (true);"]);
    expect(hits).toMatchObject([{ severity: "medium", confidence: "low" }]);
  });
  it("are fine when they look at who's asking, or don't open anything", () => {
    expect(policy(`using (${OWNER}) with check (${OWNER})`)).toEqual([]);
    expect(policy(`for select using (true and ${OWNER})`)).toEqual([]);
    expect(policy("to service_role using (true)")).toEqual([]);
    expect(policy("as restrictive using (true)")).toEqual([]);
    expect(policy("using (true)", `create policy "q" on notes as restrictive using (${OWNER});`)).toEqual([]);
    expect(policy("using (true)", "revoke all on notes from anon, authenticated;")).toEqual([]);
  });
  it("follow later changes", () => {
    expect(policy("using (true)", 'drop policy if exists "p" on public.notes;')).toEqual([]);
    expect(policy("using (true)", `alter policy "p" on notes using (${OWNER});`)).toEqual([]);
    expect(policy(`using (${OWNER})`, 'alter policy "p" on notes using (true);')).toEqual(["high open-policy 1"]);
  });
  it("count for file storage too", () => {
    expect(said("create policy up on storage.objects for insert with check (true);")).toEqual(["medium open-policy 1"]);
    expect(said("create policy up on storage.objects for insert with check (bucket_id = 'a');")).toEqual([]);
  });
});

describe("views and functions", () => {
  const find = (sql: string) => said(TABLE, ON, sql);
  it("are found when they go around row-level security", () => {
    expect(find("create view all_notes as select * from notes;")).toEqual(["medium skips-row-security 1"]);
    expect(find("create view v with (security_invoker = true) as select * from notes;")).toEqual([]);
    expect(find("create view v as select 1; alter view v set (security_invoker = on);")).toEqual([]);
    const make = (body: string, returns = "void") =>
      `create or replace function clear(x int) returns ${returns} language plpgsql security definer as $f$ begin ${body} end; $f$;`;
    expect(find(make("delete from notes;"))).toEqual(["medium skips-row-security 1"]);
    expect(find(make("delete from notes;").replace("security definer", ""))).toEqual([]);
    expect(find(make("delete from notes where user_id = auth.uid();"))).toEqual([]);
    expect(find(make("return new;", "trigger"))).toEqual([]);
    // Everyone may call a function until that's taken from "public". Roles can also have it by name.
    const revoke = (from: string) =>
      find(`${make("delete from notes;")} revoke execute on function clear(integer) from ${from};`);
    expect(revoke("anon, authenticated")).toEqual(["medium skips-row-security 1"]);
    expect(revoke("public")).toEqual(["low skips-row-security 1"]);
    const two = `${make("delete from notes;")} ${make("delete from notes;").replace("x int", "x bigint")}`;
    expect(find(`${two} revoke all on function public.clear(int) from public, anon, authenticated;`)).toEqual([
      "medium skips-row-security 1",
    ]);
    expect(find(make("if not is_admin() then raise exception 'no'; end if; delete from notes;"))).toEqual([]);
    expect(find(make("raise notice 'x';"))).toEqual([]);
    expect(find(`${make("delete from notes;")} grant execute on function clear to anon;`)).toEqual([
      "low skips-row-security 1",
    ]);
    expect(find(make("return exists (select 1 from notes);", "boolean"))).toEqual([]);
    const me = "create function me() returns uuid language sql as $$ select auth.uid() $$;";
    expect(find(`${me} ${make("if me() is null then raise exception 'no'; end if;")}`)).toEqual([]);
    expect(
      find(`${make("delete from notes;")} revoke execute on function clear(int) from public, anon, authenticated;`),
    ).toEqual([]);
  });
});

describe("the message", () => {
  it("says where Palouse looked, and gives the SQL that fixes it", () => {
    const [table] = check([TABLE]).hits;
    expect(table?.message).toContain("In your migrations, the table notes has no row-level security");
    expect(table?.message).toContain("alter table public.notes enable row level security;");
    const [policy] = check([TABLE, ON, 'create policy "Any one" on notes using (true);']).hits;
    expect(policy?.message).toContain('alter policy "Any one" on public.notes using');
  });
});

describe("odd SQL", () => {
  it("isn't mistaken for a statement", () => {
    const quiet = `-- alter table notes disable row level security;
/* create table a (id int); /* nested */ create table b (id int); */
insert into notes (body) values ('it''s; create table c (id int);'), (E'\\'; create table d (id int);'), ($x$ ; create table e (); $x$);
copy notes (id) from stdin;
create table f;
\\.
create function g() returns int begin atomic select case when true then 1 end; select 2; end;`;
    expect(said(TABLE, ON, quiet)).toEqual([]);
    expect(said('CREATE TABLE "My Notes" (id int);')).toEqual(["high no-row-security 1"]);
  });
  it("is noted on the scan when it can't be read", () => {
    for (const broken of ["create table a (id int;", "select 'open", "select $$ open", "/* open", "create policy on;"])
      expect(check([broken]).unread).toEqual(["supabase/migrations/0001_x.sql"]);
  });
  it("can't hang the scan", () => {
    const started = performance.now();
    const n = 200_000;
    for (const text of [
      "(".repeat(n),
      "/*".repeat(n),
      "$a$ $b$".repeat(n),
      "'".repeat(n + 1),
      "a.".repeat(n),
      "$".repeat(n),
    ])
      readSql(text);
    check([
      TABLE,
      `create policy p on notes using (${"(".repeat(3_000)}true${")".repeat(3_000)});`,
      `create policy q on notes using (${Array(20_000).fill("a").join(" or ")});`,
      Array.from(
        { length: 5_000 },
        (_, i) => `create table t${i} (id int); create policy p on t${i} using (true);`,
      ).join("\n"),
    ]);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe("Firebase", () => {
  const firestore = (body: string) => `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    ${body}
  }
}`;
  const NOW = Date.UTC(2027, 0, 1);
  const rules = (text: string, settings = '{ "firestore": { "rules": "firestore.rules" } }') => {
    const { hits, unread } = openRules(
      new Map([
        ["firebase.json", settings],
        ["firestore.rules", text],
      ]),
      NOW,
    );
    return unread.length ? unread : hits.map((h) => `${h.severity} ${h.confidence} ${h.line}`);
  };
  it("finds rules that let everyone in", () => {
    expect(rules(firestore("match /{document=**} { allow read, write: if true; }"))).toEqual(["critical high 4"]);
    expect(rules(firestore("match /notes/{id} { allow write; }"))).toEqual(["high high 4"]);
    expect(rules(firestore("match /notes/{id} { allow create: if true; }"))).toEqual(["medium high 4"]);
    expect(rules(firestore("match /posts/{id} { allow read: if true; allow write: if false; }"))).toEqual([
      "medium low 4",
    ]);
  });
  it("is less serious for test mode, and for anyone with an account", () => {
    const until = (year: number) =>
      firestore(`match /{d=**} { allow read, write: if request.time < timestamp.date(${year}, 2, 1); }`);
    expect(rules(until(2027))).toEqual(["medium high 4"]);
    expect(rules(until(2026))).toEqual([]);
    expect(rules(firestore("match /a/{id} { allow write: if request.auth != null; }"))).toEqual(["medium medium 4"]);
    expect(
      rules(
        firestore("function signedIn() { return request.auth != null; } match /a/{id} { allow write: if signedIn(); }"),
      ),
    ).toEqual(["medium medium 4"]);
  });
  it("is quiet when a rule looks at whose data it is", () => {
    expect(
      rules(firestore("match /users/{uid} { allow read, write: if request.auth != null && request.auth.uid == uid; }")),
    ).toEqual([]);
    expect(rules(firestore("// allow read: if true;\nmatch /a/{id} { allow read: if false; }"))).toEqual([]);
  });
  it("finds the files through firebase.json, also when it holds a list", () => {
    const list = '{ "firestore": [{ "database": "a", "rules": "firestore.rules" }, { "rules": "missing.rules" }] }';
    const { hits, unread } = openRules(
      new Map([
        ["app/firebase.json", list],
        ["app/firestore.rules", firestore("match /a/{b} { allow write; }")],
      ]),
    );
    expect([hits.length, unread]).toEqual([1, ["app/missing.rules"]]);
  });
  it("knows that a rule higher up wins in the Realtime Database", () => {
    const tree = (json: string) =>
      openRules(new Map([["database.rules.json", json]]), NOW).hits.map((h) => `${h.severity} ${h.line}`);
    expect(tree('{ "rules": { ".read": true, ".write": true } }')).toEqual(["high 1", "critical 1"]);
    expect(
      tree('{\n"rules": {\n// comment\n"a": { ".write": "true", "b": { ".write": true, ".write2": false } } } }'),
    ).toEqual(["high 4"]);
    expect(
      tree('{ "rules": { "users": { "$uid": { ".read": "$uid === auth.uid" } }, ".write": "auth !== null" } }'),
    ).toEqual(["medium 1"]);
    expect(tree('{ "rules": { ".read": "now < 1900000000000" } }')).toEqual(["medium 1"]);
  });
  it("notes rules that it can't read, and can't be held up by them", () => {
    expect(rules("service cloud.firestore { match /a {")).toEqual(["firestore.rules"]);
    expect(rules(firestore("match /a { allow read: when true; }"))).toEqual(["firestore.rules"]);
    expect(openRules(new Map([["firebase.json", "{"]])).unread).toEqual(["firebase.json"]);
    const started = performance.now();
    for (const text of [
      "{".repeat(200_000),
      "/*".repeat(100_000),
      '"'.repeat(200_001),
      "match /".repeat(50_000),
      firestore(`match /a { allow read: if ${"(".repeat(5_000)}true${")".repeat(5_000)}; }`),
    ]) {
      readRules(text);
      readTree(text);
    }
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
