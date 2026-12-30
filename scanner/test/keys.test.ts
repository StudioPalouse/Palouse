import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Project } from "../src/checks/code.ts";
import { openKeys } from "../src/checks/keys.ts";
import { toSarif } from "../src/checks/main.ts";
import { dropSaid, dropWebKeys, redactAll, type Sarif, secretsIn } from "../src/excerpts.ts";

const jwt = (role: string, iss = "supabase") => {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ iss, role })}.bm90LWEtcmVhbC1zaWduYXR1cmU`;
};
// Made up, and put together here so that nothing in this file looks like a real key.
const SERVICE = jwt("service_role");
const NEW_SERVICE = ["sb", "secret", "aB3dE5fG7hJ9kL1mN2pQ4r_8sT6uV0w"].join("_");
const STRIPE = ["sk", "live", "4eC39HqLyjWDarjtT1zdp7dcXyZ"].join("_");
const ACCOUNT = JSON.stringify({
  type: "service_account",
  private_key: `-----BEGIN PRIVATE KEY-----\n${"MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n".repeat(20)}-----END PRIVATE KEY-----\n`,
  client_email: "x@fake.iam.gserviceaccount.com",
});

function check(files: Record<string, string>) {
  const project = new Project();
  for (const [path, text] of Object.entries(files)) project.add(path, text);
  return openKeys(project);
}
const find = (files: Record<string, string>) =>
  check(files).hits.map((h) => `${h.severity} ${h.rule.replace(/^palouse-/, "")} ${h.path}:${h.line}`);

const vite = (files: Record<string, string>) => ({
  "package.json": JSON.stringify({
    dependencies: { react: "19", "@supabase/supabase-js": "2" },
    devDependencies: { vite: "8" },
  }),
  "index.html": `<div id="root"></div><script type="module" src="/src/main.tsx"></script>`,
  "src/main.tsx": `import App from "./App"; import "./index.css"; render(<App />);`,
  "src/App.tsx": `import { supabase } from "@/lib/supabase"; export default function App() { return <p>{supabase.x}</p>; }`,
  ...files,
});
const next = (files: Record<string, string>) => ({
  "package.json": JSON.stringify({ dependencies: { next: "16", react: "19" } }),
  "app/form.tsx": `"use client";\nimport { db } from "../lib/db";\nexport default function Form() { return <p>{db.x}</p>; }`,
  ...files,
});
const client = (key: string) => `// a client\nexport const supabase = createClient("https://x.supabase.co", "${key}");`;

describe("a key with full access", () => {
  it.each([
    ["an older Supabase key", SERVICE],
    ["a newer Supabase key", NEW_SERVICE],
    ["a Stripe key", STRIPE],
  ])("is critical when a page leads to it: %s", (_, key) => {
    const { hits } = check(vite({ "src/lib/supabase.ts": client(key) }));
    expect(hits).toMatchObject([
      { rule: "palouse-service-key-in-client", severity: "critical", path: "src/lib/supabase.ts", line: 2 },
    ]);
    expect(hits[0]?.message).toMatch(/any visitor.* First make a new key and turn this one off.* Then move/);
  });

  it("isn't reported when it's made for browsers, or only an example", () => {
    for (const key of [
      jwt("anon"),
      jwt("service_role", "supabase-demo"),
      "sb_publishable_aB3dE5fG7hJ9kL1mN2pQ4r_8sT6uV0w",
      ["pk", "live", "4eC39HqLyjWDarjtT1zdp7dcXyZ"].join("_"),
      ["sk", "live", "x".repeat(24)].join("_"),
      "sb_secret_your_key_goes_right_here",
      `AIza${"SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"}`,
    ])
      expect(check(vite({ "src/lib/supabase.ts": client(key) }))).toEqual({ hits: [], values: [] });
  });

  it("stays an ordinary leaked secret when only the server has it", () => {
    const ordinary = (files: Record<string, string>) => {
      const { hits, values } = check(files);
      expect(hits).toEqual([]);
      expect(values).toMatchObject([{ value: SERVICE, said: false }]);
    };
    ordinary(vite({ "src/lib/supabase.ts": client(jwt("anon")), "supabase/functions/pay/index.ts": client(SERVICE) }));
    // Everything on the way to the browser was read, and nothing leads here.
    ordinary(vite({ "src/lib/supabase.ts": client(jwt("anon")), "src/lib/unused.ts": client(SERVICE) }));
    ordinary(next({ "lib/db.ts": "export const db = {};", "app/page.tsx": client(SERVICE) }));
    ordinary(next({ "lib/db.ts": `"use server";\n${client(SERVICE)}` }));
    ordinary({ "package.json": `{"dependencies":{"express":"5"}}`, "lib/db.js": client(SERVICE) });
    // Comments are taken out when the app is built.
    ordinary(vite({ "src/lib/supabase.ts": `// ${SERVICE}\nexport const supabase = 1;` }));
  });

  it("says so when it can't tell whether the browser gets it", () => {
    const unsure = "high service-key-maybe-in-client src/admin.ts:2";
    // Nothing shows where the app starts.
    const lost = check({ "package.json": `{"dependencies":{"react":"19"}}`, "src/admin.ts": client(SERVICE) });
    expect(lost.hits[0]).toMatchObject({ rule: "palouse-service-key-maybe-in-client", severity: "high" });
    expect(lost.hits[0]?.message).toContain("can't tell whether the browser gets this file");
    // Another app in the same repo starts somewhere we know. This one doesn't.
    const two = {
      "b/package.json": `{"dependencies":{"react":"19"}}`,
      "b/public/index.html": "<p></p>",
      "b/src/db.ts": client(SERVICE),
    };
    expect(find(vite({ "src/lib/supabase.ts": "", ...two }))).toEqual([
      "high service-key-maybe-in-client b/src/db.ts:2",
    ]);
    // One of the app's own files couldn't be found.
    expect(find(vite({ "src/admin.ts": client(SERVICE) }))).toEqual([unsure]);
    // The build is their own, but the file that puts the app on the page shows where it starts.
    const own = { "src/start.js": `import { supabase } from "./admin"; ReactDOM.render(supabase, root);` };
    expect(
      find({ "package.json": `{"dependencies":{"react":"16"}}`, "src/admin.ts": client(SERVICE), ...own }),
    ).toEqual(["critical service-key-in-client src/admin.ts:2"]);
    // It's asked for by the browser, but needs a server to work.
    expect(find(next({ "lib/db.ts": `import fs from "node:fs";\n${client(SERVICE)}` }))).toEqual([
      "high service-key-maybe-in-client lib/db.ts:3",
    ]);
  });

  it("is followed through every way to import a file", () => {
    const sent = ["critical service-key-in-client src/lib/supabase.ts:2"];
    const app = (code: string, more = {}) =>
      find(vite({ "src/App.tsx": code, "src/lib/supabase.ts": client(SERVICE), ...more }));
    expect(app(`const Admin = lazy(() => import("./lib/supabase"));`)).toEqual(sent);
    expect(app(`export * from "./lib/supabase";`)).toEqual(sent);
    expect(app(`const x = require("./lib/supabase.js");`)).toEqual(sent);
    expect(
      app(`import A from "./A.vue";`, {
        "src/A.vue": `<script setup lang="ts">\nimport { supabase } from "./lib/supabase";\n</script>`,
      }),
    ).toEqual(sent);
    const short = { "src/lib/supabase.ts": `export * from "api/keys";`, "src/api/keys.ts": client(SERVICE) };
    expect(app(`import { supabase } from "lib/supabase";`, short)).toEqual([
      "critical service-key-in-client src/api/keys.ts:2",
    ]);
    // Types are gone once it's built.
    expect(app(`import type { Row } from "./lib/supabase";`)).toEqual([]);
    expect(app(`import { type Row } from "./lib/supabase";`)).toEqual([]);
    const typed = { "src/lib/supabase.ts": `${client(SERVICE)}\nexport interface Row { id: string }` };
    expect(app(`import { Row } from "./lib/supabase";`, typed)).toEqual([]);
  });

  it("knows which parts of a page stay on the server", () => {
    const react = { "@tanstack/react-start": "1", next: "16", "@remix-run/react": "2" };
    const page = (path: string, code: string) =>
      find({ "package.json": JSON.stringify({ dependencies: react }), [path]: code, "lib/db.ts": client(SERVICE) });
    const sent = ["critical service-key-in-client lib/db.ts:2"];
    const top = `import { supabase } from "../lib/db";\n`;
    const props = `${top}export async function getServerSideProps() { return supabase.all(); }\n`;
    expect(page("pages/a.tsx", `${props}export default function A() { return <p />; }`)).toEqual([]);
    expect(page("pages/a.tsx", `${props}export default function A() { return <p>{supabase.x}</p>; }`)).toEqual(sent);
    const start = `import { supabase } from "../../lib/db";\nconst get = createServerFn({ method: "GET" }).handler(async () => supabase.all());\n`;
    expect(page("src/routes/a.tsx", `${start}export const Route = createFileRoute("/a")({ component: A });`)).toEqual(
      [],
    );
    expect(
      page("src/routes/a.tsx", `${start}export const Route = createFileRoute("/a")({ component: () => supabase.x });`),
    ).toEqual(sent);
    // The app's list of routes leads to this one too, but it only answers on the server.
    const api = `import { supabase } from "../../lib/db";\nexport const ServerRoute = createServerFileRoute("/a").methods({ GET: () => supabase.all() });`;
    expect(
      find({
        "package.json": `{"dependencies":{"@tanstack/react-start":"1","react":"19"}}`,
        "src/router.tsx": `import "./routes/a";`,
        "src/routes/a.ts": api,
        "lib/db.ts": client(SERVICE),
      }),
    ).toEqual([]);
    const astro = `---\nimport { supabase } from "../lib/db";\nconst rows = await supabase.all();\n---\n<p>{rows}</p>`;
    expect(page("src2/a.astro", astro)).toEqual([]);
    expect(page("src2/a.astro", `<p />\n<script>\nimport { supabase } from "../lib/db";\n</script>`)).toEqual(sent);
  });

  it("is found in files that are sent as they are, and in Google's key files", () => {
    expect(find({ "public/app.js": `var a = 1;\nvar key = "${STRIPE}";` })).toEqual([
      "critical service-key-in-client public/app.js:2",
    ]);
    expect(find({ "index.html": `<p>\n<script>\nconst key = "${NEW_SERVICE}";\n</script>` })).toEqual([
      "critical service-key-in-client index.html:3",
    ]);
    const app = `import key from "./key.json"; export const supabase = key;`;
    expect(find(vite({ "src/lib/supabase.ts": app, "src/lib/key.json": ACCOUNT }))).toEqual([
      "critical service-key-in-client src/lib/key.json:1",
    ]);
    expect(find({ "package.json": `{"dependencies":{"firebase-admin":"13"}}`, "key.json": ACCOUNT })).toEqual([]);
  });
});

describe("a setting with a public name", () => {
  const uses = (name: string, code = `createClient(url, import.meta.env.${name});`) =>
    find(vite({ "src/lib/supabase.ts": `export const supabase = ${code}` }));
  it("is reported when it sounds like a secret, without its value", () => {
    expect(uses("VITE_SUPABASE_SERVICE_ROLE_KEY")).toEqual(["critical secret-setting-in-client src/lib/supabase.ts:1"]);
    expect(uses("VITE_CLIENT_SECRET")).toEqual(["high secret-setting-in-client src/lib/supabase.ts:1"]);
    expect(uses("VITE_OPENAI_API_KEY")).toEqual(["high secret-setting-in-client src/lib/supabase.ts:1"]);
    for (const name of [
      "VITE_SUPABASE_PUBLISHABLE_KEY",
      "VITE_SUPABASE_ANON_KEY",
      "VITE_FIREBASE_API_KEY",
      "VITE_STRIPE_PUBLIC_KEY",
      "VITE_SECRET_SANTA_DATE",
      "VITE_SERVICE_ACCOUNT_EMAIL",
      "SUPABASE_SERVICE_ROLE_KEY",
    ])
      expect(uses(name)).toEqual([]);
  });

  it("has to be used, and not only mentioned", () => {
    const quiet = (code: string) => expect(uses("VITE_CLIENT_SECRET", code)).toEqual([]);
    quiet("`Put VITE_CLIENT_SECRET=... in your settings`;");
    const help = `import "./lib/supabase"; export default () => <p>Set VITE_CLIENT_SECRET first</p>;`;
    expect(find(vite({ "src/App.tsx": help, "src/lib/supabase.ts": "" }))).toEqual([]);
    quiet(`"Set VITE_CLIENT_SECRET first";`);
    quiet(`1; if (import.meta.env.VITE_CLIENT_SECRET) { throw new Error("never set this"); }`);
    expect(
      uses("VITE_CLIENT_SECRET", `1; if (!import.meta.env.VITE_CLIENT_SECRET) throw new Error("set this");`),
    ).toHaveLength(1);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it's code in a string
    expect(uses("VITE_CLIENT_SECRET", "`Bearer ${import.meta.env.VITE_CLIENT_SECRET}`;")).toHaveLength(1);
    expect(uses("VITE_CLIENT_SECRET", `read("VITE_CLIENT_SECRET");`)).toHaveLength(1);
  });

  it("says when only the server uses it, and counts each name once", () => {
    const route = `const key = process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY;`;
    const server = { "lib/db.ts": "export const db = 1;", "app/api/a/route.ts": route };
    expect(check(next(server)).hits).toMatchObject([{ severity: "medium", path: "app/api/a/route.ts" }]);
    expect(find(next({ ...server, "lib/db.ts": `export const db = 1;\n${route}` }))).toEqual([
      "critical secret-setting-in-client lib/db.ts:2",
    ]);
    // "PUBLIC_" only means something to Astro and SvelteKit.
    expect(find(next({ ...server, "lib/db.ts": "export const db = process.env.PUBLIC_CLIENT_SECRET;" }))).toHaveLength(
      1,
    );
  });

  it("counts what the build is told to send", () => {
    const config = (body: string) => ({ "vite.config.ts": `export default defineConfig({ ${body} });` });
    const app = (code: string, body: string) =>
      find(vite({ "src/lib/supabase.ts": `export const supabase = ${code};`, ...config(body) }));
    expect(app("process.env.API_KEY", `define: { "process.env.API_KEY": JSON.stringify(env.GEMINI_API_KEY) }`)).toEqual(
      ["high secret-setting-in-client vite.config.ts:1"],
    );
    expect(app("1", `define: { "process.env.API_KEY": JSON.stringify(env.GEMINI_API_KEY) }`)).toEqual([
      "low secret-setting-in-client vite.config.ts:1",
    ]);
    expect(app("import.meta.env.SUPABASE_SERVICE_ROLE_KEY", `envPrefix: ["VITE_", "SUPABASE_"]`)).toEqual([
      "critical secret-setting-in-client src/lib/supabase.ts:1",
    ]);
    const svelte = (open: string) => ({
      "src/env.ts": `export const variables = defineEnvVars({\n  STRIPE_SECRET_KEY: { ${open} },\n});`,
    });
    expect(find(svelte("public: true"))).toEqual(["critical secret-setting-in-client src/env.ts:2"]);
    expect(find(svelte(""))).toEqual([]);
  });

  it("is one finding when the settings file has the key too", () => {
    const files = vite({
      "src/lib/supabase.ts": "export const supabase = import.meta.env.VITE_SUPABASE_SERVICE_ROLE_KEY;",
      ".env": `A=1\nVITE_SUPABASE_SERVICE_ROLE_KEY="${SERVICE}"\nSUPABASE_SERVICE_ROLE_KEY=${SERVICE}`,
    });
    expect(find(files)).toEqual(["critical service-key-in-client .env:2"]);
  });
});

describe("the key itself", () => {
  const leak = (path: string, text: string, ruleId = "jwt") => ({
    ruleId,
    message: { text: "m" },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: `file:///src/${path}` },
          region: { startLine: 1, snippet: { text } },
        },
      },
    ],
  });
  const sarif = (...results: ReturnType<typeof leak>[]): Sarif => ({ version: "2.1.0", runs: [{ results }] });

  it("is never part of what's said", () => {
    for (const key of [SERVICE, NEW_SERVICE, STRIPE]) {
      const { hits, values } = check({ ...vite({ "src/lib/supabase.ts": client(key) }), ".env": `VITE_KEY=${key}` });
      expect(hits).toHaveLength(2);
      expect(JSON.stringify(toSarif(hits))).not.toContain(key.slice(4, 20));
      // Even when Gitleaks missed it, the job knows what to take out.
      const secrets = secretsIn(
        null,
        values.map((v) => v.value),
      );
      expect(JSON.stringify(redactAll({ a: client(key) }, secrets))).not.toContain(key.slice(-12));
    }
    const lines = JSON.parse(ACCOUNT).private_key as string;
    expect(redactAll(lines, secretsIn(null, [lines]))).not.toContain("MIIE");
  });

  it("isn't listed a second time, and nothing else is hidden", () => {
    const values = [
      { path: "a.ts", value: SERVICE, said: true },
      { path: "server.ts", value: SERVICE, said: false },
    ];
    const other = leak("a.ts", STRIPE, "stripe-access-token");
    const all = sarif(leak("a.ts", SERVICE), other, leak("server.ts", SERVICE), leak("b.ts", SERVICE));
    dropSaid(all, "/src", values);
    expect(all.runs[0]?.results).toHaveLength(3);
    expect(all.runs[0]?.results?.[0]).toBe(other);
  });

  it("isn't a leak when it's the web key of a Firebase app", async () => {
    const root = await mkdtemp(join(tmpdir(), "palouse-keys-"));
    const web = `AIza${"SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"}`;
    const maps = `AIza${"SyZ9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J"}`;
    await writeFile(join(root, "a.ts"), `const c = { apiKey: "${web}", authDomain: "x.firebaseapp.com" };`);
    await writeFile(join(root, "b.ts"), `const maps = "${maps}"; const again = "${web}";`);
    const all = sarif(
      leak("a.ts", web, "gcp-api-key"),
      leak("b.ts", maps, "gcp-api-key"),
      leak("b.ts", web, "gcp-api-key"),
    );
    for (const r of all.runs[0]?.results ?? []) {
      const at = r.locations?.[0]?.physicalLocation?.artifactLocation;
      if (at?.uri) at.uri = at.uri.replace("/src", root);
    }
    await dropWebKeys(all, root);
    expect(all.runs[0]?.results).toMatchObject([
      { locations: [{ physicalLocation: { region: { snippet: { text: maps } } } }] },
    ]);
  });
});

it("reads very long files once", () => {
  const start = performance.now();
  for (const text of [
    "eyJ".repeat(1_000_000),
    "eyJa-".repeat(600_000),
    "<script ".repeat(400_000),
    "sk_live_".repeat(300_000),
    "-----BEGIN gserviceaccount.com".repeat(60_000),
  ])
    check({ "public/a.js": text, "index.html": text.slice(0, 1_000_000) });
  expect(performance.now() - start).toBeLessThan(10_000);
});
