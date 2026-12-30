import { describe, expect, it } from "vitest";
import { Project } from "../src/checks/code.ts";
import { openCors } from "../src/checks/cors.ts";
import { missingHeaders } from "../src/checks/headers.ts";
import { hostRules } from "../src/checks/hosts.ts";
import { routesOf } from "../src/checks/routes.ts";

function open(files: Record<string, string>) {
  const project = new Project();
  for (const [path, text] of Object.entries(files)) project.add(path, text);
  return project;
}
function hits(files: Record<string, string>) {
  const project = open(files);
  return openCors(project, routesOf(project), hostRules(project).rules);
}
/** "high 3" for a serious problem on line 3, and "high? 3" when it's only a maybe. */
const cors = (files: Record<string, string> | string, path = /^from /m.test(String(files)) ? "main.py" : "server.ts") =>
  hits(typeof files === "string" ? { [path]: files } : files).map(
    (h) =>
      `${h.severity}${h.confidence === "low" ? "?" : ""} ${typeof files === "string" ? "" : `${h.path}:`}${h.line}`,
  );
const headers = (files: Record<string, string>) => missingHeaders(open(files));

const express = (options: string, before = "") =>
  `import express from "express"; import cors from "cors"; ${before}
const app = express();
app.use(cors(${options}));
app.get("/orders", async (req, res) => res.json(await db.query("select 1")));`;
const hono = (options: string) =>
  `import { Hono } from "hono"; import { cors } from "hono/cors";
const app = new Hono();
app.use("*", cors(${options}));
app.get("/orders", async (c) => c.json(await db.query("select 1")));`;
const fastapi = (options: string, before = "") =>
  `import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
app = FastAPI()
${before}
app.add_middleware(CORSMiddleware, ${options})
@app.get("/orders")
def orders():
    return db.execute("select 1")
`;
const flask = (options: string, before = "") =>
  `from flask import Flask
from flask_cors import CORS
app = Flask(__name__)
${before}
CORS(${options})
@app.route("/orders")
def orders():
    return db.execute("select 1")
`;

describe("other sites reading an app's answers", () => {
  it("knows what the cors package does with each setting", () => {
    expect(cors(express(""))).toEqual(["medium 3"]);
    expect(cors(express("{ origin: '*' }"))).toEqual(["medium 3"]);
    expect(cors(express("{ origin: true }"))).toEqual(["medium 3"]);
    expect(cors(express("{ origin: true, credentials: true }"))).toEqual(["high 3"]);
    // It sends "*", which browsers refuse together with cookies.
    expect(cors(express("{ credentials: true }"))).toEqual(["low 3"]);
    expect(cors(express("{ origin: 'null', credentials: true }"))).toEqual(["high 3"]);
    expect(cors(express("options", "const options = { origin: true, credentials: true };"))).toEqual(["high 3"]);
    expect(cors(express("{ origin, credentials: true }", "const origin = true;"))).toEqual(["high 3"]);
    for (const safe of [
      "{ origin: false }",
      "{ origin: 'https://app.example.com', credentials: true }",
      "{ origin: ['https://app.example.com', 'http://localhost:3000'], credentials: true }",
      // In a list, "*" is compared as it's written.
      "{ origin: ['*'], credentials: true }",
      "{ origin: process.env.ORIGIN, credentials: true }",
      "{ ...shared }",
      "makeOptions",
    ])
      expect(cors(express(safe)), safe).toEqual([]);
  });

  it("says so when the serious case depends on a setting", () => {
    expect(cors(express("{ origin: process.env.ORIGIN || '*' }"))).toEqual(["medium? 3"]);
    expect(cors(express("{ origin: process.env.ORIGIN ?? true, credentials: true }"))).toEqual(["high? 3"]);
    expect(
      cors(
        express("{ origin: process.env.NODE_ENV === 'production' ? 'https://a.example' : true, credentials: true }"),
      ),
    ).toEqual([]);
    expect(
      cors(
        express("{ origin: process.env.NODE_ENV !== 'production' ? 'https://a.example' : true, credentials: true }"),
      ),
    ).toEqual(["high 3"]);
  });

  it("reads patterns that trust more than they look", () => {
    const pattern = (p: string) => cors(express(`{ origin: ${p}, credentials: true }`));
    for (const bad of [
      "/example\\.com$/",
      "/^https:\\/\\/app\\.example\\.com/",
      "/^https:\\/\\/.*example\\.com$/",
      "/.*/",
      "[/\\.vercel\\.app$/]",
      "/localhost/",
    ])
      expect(pattern(bad), bad).toEqual(["high 3"]);
    for (const good of [
      "/^https:\\/\\/([a-z]+\\.)?example\\.com$/",
      "/\\.example\\.com$/",
      "/^http:\\/\\/localhost:\\d+$/",
    ])
      expect(pattern(good), good).toEqual([]);
  });

  it("follows functions that decide", () => {
    const decide = (body: string) =>
      cors(
        express(`{ credentials: true, origin: (origin, cb) => { ${body} } }`, "const allowed = ['https://a.example'];"),
      );
    expect(decide("cb(null, true)")).toEqual(["high 3"]);
    expect(decide("cb(null, origin)")).toEqual(["high 3"]);
    expect(
      decide("if (allowed.includes(origin)) cb(null, true); else { console.warn(origin); cb(null, true); }"),
    ).toEqual(["high 3"]);
    expect(decide("if (!origin || origin.endsWith('example.com')) cb(null, true); else cb(new Error('no'))")).toEqual([
      "high 3",
    ]);
    expect(decide("if (allowed.some((a) => origin.startsWith(a))) cb(null, true); else cb(null, false)")).toEqual([
      "high? 3",
    ]);
    expect(decide("if (!origin || allowed.includes(origin)) return cb(null, true); cb(new Error('no'))")).toEqual([]);
    expect(decide("cb(null, allowed.indexOf(origin) !== -1)")).toEqual([]);
    expect(decide("const { hostname } = new URL(origin); cb(null, hostname.endsWith('.example.com'))")).toEqual([]);
  });

  it("knows Hono's own", () => {
    expect(cors(hono(""))).toEqual(["medium 3"]);
    expect(cors(hono("{ origin: (o) => o, credentials: true }"))).toEqual(["high 3"]);
    expect(cors(hono("{ origin: (o) => (o.endsWith('.lovable.app') ? o : null), credentials: true }"))).toEqual([
      "high 3",
    ]);
    expect(cors(hono("{ origin: (o) => (allowed.has(o) ? o : null), credentials: true }"))).toEqual([]);
    expect(cors(hono("{ origin: '*', credentials: true }"))).toEqual(["low 3"]);
    // Hono compares with a list, and doesn't know true.
    expect(cors(hono("{ origin: ['https://a.example'], credentials: true }"))).toEqual([]);
  });

  it("knows that FastAPI sends the caller's origin back when cookies are allowed", () => {
    expect(cors(fastapi('allow_origins=["*"]'))).toEqual(["medium 6"]);
    expect(cors(fastapi('allow_origins=["*"], allow_credentials=True'))).toEqual(["high 6"]);
    expect(hits({ "main.py": fastapi('allow_origins=["*"], allow_credentials=True') })[0]?.message).toMatch(
      /FastAPI doesn't send "\*"/,
    );
    expect(cors(fastapi("allow_origins=origins, allow_credentials=True", 'origins = ["*"]'), "main.py")).toEqual([
      "high 6",
    ]);
    expect(cors(fastapi('allow_origin_regex=".*", allow_credentials=True'), "main.py")).toEqual(["high 6"]);
    expect(cors(fastapi('allow_origin_regex=r"https://.*\\.vercel\\.app", allow_credentials=True'), "main.py")).toEqual(
      ["high 6"],
    );
    expect(
      cors(fastapi('allow_origins=os.getenv("ORIGINS", "*").split(","), allow_credentials=True'), "main.py"),
    ).toEqual(["high? 6"]);
    for (const safe of [
      'allow_origins=["https://a.example"], allow_credentials=True',
      'allow_origin_regex=r"https://.*\\.example\\.com", allow_credentials=True',
      "allow_origins=settings.origins",
      "allow_credentials=True",
    ])
      expect(cors(fastapi(safe), "main.py"), safe).toEqual([]);
  });

  it("knows Flask-CORS", () => {
    expect(cors(flask("app"), "app.py")).toEqual(["medium 5"]);
    expect(cors(flask("app, supports_credentials=True"), "app.py")).toEqual(["high 5"]);
    expect(cors(flask('app, resources={r"/api/*": {"origins": "*"}}, supports_credentials=True'), "app.py")).toEqual([
      "high 5",
    ]);
    expect(cors(flask('app, origins=["https://a.example"], supports_credentials=True'), "app.py")).toEqual([]);
    expect(cors(flask('app, resources={r"/api/*": {"origins": ["https://a.example"]}}'), "app.py")).toEqual([]);
    expect(cors(flask("app", 'app.config["CORS_ORIGINS"] = ["https://a.example"]'), "app.py")).toEqual([]);
    expect(cors(flask("app").replace("flask_cors", "mine"), "app.py")).toEqual([]);
    const later = `from flask import Flask\nfrom flask_cors import CORS\ncors = CORS()\napp = Flask(__name__)\ncors.init_app(app, supports_credentials=True)\n`;
    expect(cors(later, "app.py")).toEqual(["high 5"]);
    const one = `from flask_cors import cross_origin\n@app.route("/x")\n@cross_origin(supports_credentials=True)\ndef x():\n    return db.execute("select 1")\n`;
    expect(cors(one, "app.py")).toEqual(["high 3"]);
  });

  it("finds headers that code sets by hand", () => {
    const next = (body: string) => ({
      "app/api/orders/route.ts": `export async function GET(request: Request) {\n${body}\n}`,
    });
    const sends = (origin: string, more = "") =>
      `return Response.json(await db.query("x"), { headers: { "Access-Control-Allow-Origin": ${origin}${more} } });`;
    const cookies = `, "Access-Control-Allow-Credentials": "true"`;
    const file = "app/api/orders/route.ts";
    expect(cors(next(sends('"*"')))).toEqual([`medium ${file}:2`]);
    expect(cors(next(sends('"*"', cookies)))).toEqual([`low ${file}:2`]);
    expect(cors(next(sends('request.headers.get("origin") ?? "*"', cookies)))).toEqual([`high ${file}:2`]);
    expect(cors(next(`const origin = request.headers.get("origin") ?? "";\n${sends("origin", cookies)}`))).toEqual([
      `high ${file}:3`,
    ]);
    expect(
      cors(
        next(
          `const origin = request.headers.get("origin") ?? "";\nif (!allowed.includes(origin)) return new Response(null, { status: 403 });\n${sends("origin", cookies)}`,
        ),
      ),
    ).toEqual([]);
    expect(
      cors(
        next(
          `const origin = request.headers.get("origin") ?? "";\n${sends('origin.startsWith("https://app.example.com") ? origin : ""', cookies)}`,
        ),
      ),
    ).toEqual([`high ${file}:3`]);
    expect(
      cors(
        next(
          `const origin = request.headers.get("origin");\n${sends('isAllowed(origin) ? origin : "https://a.example"', cookies)}`,
        ),
      ),
    ).toEqual([]);
    expect(cors(next(sends('"https://a.example"', cookies)))).toEqual([]);
    expect(cors(next('return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });'))).toEqual([
      `low ${file}:2`,
    ]);
    const middle = `import express from "express";\nconst app = express();\napp.use((req, res, next) => {\n  res.header("Access-Control-Allow-Origin", req.headers.origin);\n  res.header("Access-Control-Allow-Credentials", "true");\n  next();\n});`;
    expect(cors(middle)).toEqual(["high 4"]);
    const python = `@app.after_request\ndef add(response):\n    response.headers["Access-Control-Allow-Origin"] = request.headers.get("Origin", "*")\n    response.headers["Access-Control-Allow-Credentials"] = "true"\n    return response\n`;
    expect(cors(python, "app.py")).toEqual(["high 3"]);
    expect(
      cors(
        python.replace(
          "    response",
          "    if request.headers.get('Origin') not in ALLOWED:\n        return response\n    response",
        ),
        "app.py",
      ),
    ).toEqual([]);
  });

  it("reads shared headers through the functions that use them, and names each file once", () => {
    const files = {
      "supabase/functions/_shared/cors.ts": `export const corsHeaders = {\n  "Access-Control-Allow-Origin": "*",\n};`,
      "supabase/functions/list/index.ts": `import { corsHeaders } from "../_shared/cors.ts";\nDeno.serve(async (req) => new Response(JSON.stringify(await db.query("x")), { headers: corsHeaders }));`,
    };
    expect(cors(files)).toEqual(["medium supabase/functions/_shared/cors.ts:2"]);
    expect(hits(files)[0]?.message).toMatch(/An edge function has another address/);
    expect(cors({ "supabase/functions/_shared/cors.ts": files["supabase/functions/_shared/cors.ts"] })).toEqual([
      "low supabase/functions/_shared/cors.ts:2",
    ]);
    const twice = `export const GET = async () => Response.json(await db.query("x"), { headers: { "Access-Control-Allow-Origin": "*" } });\nexport const OPTIONS = () => new Response(null, { headers: { "Access-Control-Allow-Origin": "*" } });`;
    expect(cors(twice, "app/x/route.ts")).toEqual(["medium 1"]);
    expect(hits({ "app/x/route.ts": twice })[0]?.message).toMatch(/The same goes for line 2/);
  });

  it("isn't fooled by a page that sends the header itself, or by tools", () => {
    expect(
      cors(
        `export const load = () => fetch("/api", { headers: { "Access-Control-Allow-Origin": "*" } });`,
        "src/api.ts",
      ),
    ).toEqual([]);
    expect(
      cors(`export default { server: { headers: { "Access-Control-Allow-Origin": "*" } } };`, "vite.config.ts"),
    ).toEqual([]);
    expect(cors(`// res.setHeader("Access-Control-Allow-Origin", "*")\nres.status(200);`)).toEqual([]);
  });

  it("reads the settings of hosts", () => {
    const route = {
      "app/api/orders/route.ts": `export async function GET() { return Response.json(await db.query("x")); }`,
    };
    const vercel = (source: string, more = "") =>
      `{\n  "headers": [\n    { "source": "${source}", "headers": [\n      { "key": "X-Other", "value": "1" }${more},\n      { "key": "Access-Control-Allow-Origin", "value": "*" }\n    ] }\n  ]\n}`;
    expect(cors({ ...route, "vercel.json": vercel("/api/(.*)") })).toEqual(["medium vercel.json:5"]);
    expect(cors({ ...route, "vercel.json": vercel("/blog/(.*)") })).toEqual(["low vercel.json:5"]);
    expect(cors({ ...route, "vercel.json": vercel("/fonts/(.*)") })).toEqual([]);
    expect(
      cors({
        ...route,
        "vercel.json": vercel("/api/(.*)", `, { "key": "Access-Control-Allow-Credentials", "value": "true" }`),
      }),
    ).toEqual(["low vercel.json:5"]);
    expect(
      cors({
        ...route,
        "netlify.toml": `[build]\n  publish = "dist"\n[[headers]]\n  for = "/api/*"\n  [headers.values]\n    Access-Control-Allow-Origin = "*"\n`,
      }),
    ).toEqual(["medium netlify.toml:6"]);
    expect(
      cors({
        ...route,
        "public/_headers": `# all\n/api/*\n  Access-Control-Allow-Origin: *\n/x\n  X-Frame-Options: DENY\n`,
      }),
    ).toEqual(["medium public/_headers:3"]);
    const next = `export default { async headers() { return [{ source: "/api/:path*", headers: [\n{ key: "Access-Control-Allow-Credentials", value: "true" },\n{ key: "Access-Control-Allow-Origin", value: "null" }] }]; } };`;
    expect(cors({ ...route, "next.config.mjs": next })).toEqual(["high next.config.mjs:3"]);
    // A file that can't be read is said to be unread, not counted as fine.
    expect(hostRules(open({ "vercel.json": "{ nope" })).unread).toEqual(["vercel.json"]);
  });
});

describe("security headers in the code", () => {
  const page = { "package.json": `{"dependencies":{"next":"16"}}`, "app/page.tsx": "export default () => <p>Hi</p>;" };

  it("gives one finding that's never more than a low guess, with the fix for the framework or host", () => {
    const [found, ...more] = headers(page);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ path: "package.json", severity: "low", confidence: "low" });
    for (const name of [
      /Content-Security/,
      /X-Frame/,
      /Strict-Transport/,
      /X-Content-Type/,
      /Referrer/,
      /headers\(\) in next\.config/,
    ])
      expect(found?.message).toMatch(name);
    expect(headers({ ...page, "next.config.ts": "export default {};" })[0]?.path).toBe("next.config.ts");
    const html = { "index.html": "<!doctype html><html></html>", "package.json": "{}" };
    expect(headers(html)[0]?.message).toMatch(/where the app is hosted/);
    const vercel = headers({ ...html, "vercel.json": "{}" })[0];
    expect(vercel?.message).toMatch(/under headers in vercel\.json/);
    // Vercel adds this one itself.
    expect(vercel?.message).not.toMatch(/Strict-Transport/);
    const server = `import express from "express"; const app = express(); app.get("/", (req, res) => res.render("home"));`;
    expect(headers({ "server.ts": server })[0]?.message).toMatch(/helmet/);
    expect(
      headers({ "app.py": `from flask import render_template\ndef x(): return render_template("a.html")` })[0]?.message,
    ).toMatch(/Talisman/);
  });

  it("only lists what's missing", () => {
    const only = headers({
      ...page,
      "next.config.ts": `const h = [{ key: "X-Frame-Options", value: "DENY" }, { key: "Referrer-Policy", value: "same-origin" }];`,
    })[0]?.message;
    expect(only).toMatch(/Strict-Transport-Security/);
    expect(only).not.toMatch(/X-Frame|Referrer/);
    const comment = headers({ ...page, "next.config.ts": `// "X-Frame-Options"\nexport default {};` })[0]?.message;
    expect(comment).toMatch(/X-Frame/);
    const express = (options: string) =>
      `import express from "express"; app.use(helmet(${options})); app.get("/", (q, res) => res.render("a"));`;
    expect(headers({ "server.ts": express("") })).toEqual([]);
    expect(headers({ "server.ts": express("{ contentSecurityPolicy: false }") })[0]?.message).toMatch(
      /find Content-Security-Policy in the code/,
    );
    const all = `/*\n  Content-Security-Policy: frame-ancestors 'none'\n  Strict-Transport-Security: max-age=1\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n`;
    expect(headers({ "index.html": "<html></html>", "public/_headers": all })).toEqual([]);
  });

  it("doesn't tell an API without pages to add headers for pages", () => {
    expect(
      headers({ "app/api/x/route.ts": "export const GET = () => Response.json([]);", "package.json": "{}" }),
    ).toEqual([]);
    expect(headers({ "main.py": fastapi('allow_origins=["*"]') })).toEqual([]);
    expect(headers({ "emails/welcome.html": "<html></html>", "server.ts": express("") })).toEqual([]);
  });
});
