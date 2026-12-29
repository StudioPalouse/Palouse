import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { isBroken, Project, parse } from "../src/checks/code.ts";
import { toSarif } from "../src/checks/main.ts";
import { openRoutes } from "../src/checks/routes.ts";
import { compact } from "../src/excerpts.ts";

/** What the rule says about an app made of these files: "high GET /orders". */
function found(files: Record<string, string>) {
  const project = new Project();
  for (const [path, text] of Object.entries(files)) project.add(path, text);
  return openRoutes(project).map(({ confidence, message }) => {
    const name = /^The server function (\S+)|^([A-Z]+(?: and [A-Z]+)* \S+)/.exec(message);
    return `${confidence} ${name?.[1] ?? name?.[2]}`;
  });
}
const QUERY = `return Response.json(await db.query("select * from orders"));`;

describe("Next.js", () => {
  const route = (body: string, top = "") => ({
    "app/api/orders/route.ts": `${top}\nexport async function GET(request: Request) { ${body} }`,
  });
  it("finds a handler that asks nobody, and says less when it's less sure", () => {
    expect(found(route(QUERY))).toEqual(["high GET /api/orders"]);
    expect(found(route(`return Response.json(await fetch("https://example.com"));`))).toEqual([
      "medium GET /api/orders",
    ]);
    expect(found({ "app/api/health/route.ts": `export async function GET() { ${QUERY} }` })).toEqual([
      "low GET /api/health",
    ]);
    expect(found(route(`return Response.json({ ok: true });`))).toEqual([]);
  });

  it.each([
    ["Clerk protect", `await auth.protect(); ${QUERY}`],
    [
      "Clerk with a test",
      `const { userId } = await auth(); if (!userId) return new Response(null, { status: 401 }); ${QUERY}`,
    ],
    ["Auth.js", `const session = await auth(); if (!session?.user) throw new Error("no"); ${QUERY}`],
    [
      "Better Auth",
      `const s = await auth.api.getSession({ headers: await headers() }); if (!s) return unauthorized(); ${QUERY}`,
    ],
    [
      "Supabase getUser",
      `const { data: { user } } = await supabase.auth.getUser(); if (!user) return new Response(null, { status: 401 }); ${QUERY}`,
    ],
    [
      "Supabase getClaims",
      `const { data } = await supabase.auth.getClaims(); if (!data?.claims) return new Response(null, { status: 401 }); ${QUERY}`,
    ],
    ["a JWT", `await jwtVerify(token, key); ${QUERY}`],
    [
      "a shared secret",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: it's code in a string
      "if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return new Response(null, { status: 401 }); " +
        QUERY,
    ],
    [
      "a key looked up",
      `const key = await db.findKey(request.headers.get("x-api-key")); if (!key) return new Response(null, { status: 401 }); ${QUERY}`,
    ],
  ])("is quiet with a check: %s", (_, body) => {
    expect(found(route(body))).toEqual([]);
  });

  it.each([
    ["asks and doesn't use the answer", `const session = await auth(); ${QUERY}`],
    [
      "reads a session that nobody verified",
      `const { data: { session } } = await supabase.auth.getSession(); if (!session) return new Response(null, { status: 401 }); ${QUERY}`,
    ],
    ["only looks for a cookie", `if (!getSessionCookie(request)) return new Response(null, { status: 401 }); ${QUERY}`],
    [
      "only looks for a header",
      `if (!request.headers.get("authorization")) return new Response(null, { status: 401 }); ${QUERY}`,
    ],
    [
      "uses a check that we can only read the name of",
      `if (!verifyCallback(await request.json())) return new Response("bad", { status: 400 }); ${QUERY}`,
    ],
    [
      "leaves it to the database",
      `const supabase = createServerClient(url, anonKey, { cookies }); await supabase.from("orders").select(); ${QUERY}`,
    ],
    [
      "asks something we can't follow",
      `if (!(await mayRead(request))) return new Response(null, { status: 403 }); ${QUERY}`,
    ],
  ])("isn't sure when a handler %s", (_, body) => {
    expect(found(route(body))).toEqual(["low GET /api/orders"]);
  });

  it("doesn't take a setting for a check", () => {
    expect(
      found(
        route(
          `if (process.env.NODE_ENV === "production") log(); if (!process.env.API_KEY) throw new Error("x"); ${QUERY}`,
        ),
      ),
    ).toEqual(["high GET /api/orders"]);
  });

  it("follows helpers and wrappers into other files", () => {
    const helper = `import { cookies } from "next/headers";
      export async function requireUser() { const s = await auth(); if (!s) throw new Error("Unauthorized"); return s.user; }
      export const withUser = (handler) => async (request) => { const s = await auth(); if (!s) return new Response(null, { status: 401 }); return handler(request, s.user); };
      export const withLog = (handler) => async (request) => { console.log(request.url); return handler(request); };`;
    const use = (text: string) =>
      found({
        "src/lib/guard.ts": helper,
        "src/app/api/orders/route.ts": `import { requireUser, withUser, withLog } from "@/lib/guard";\n${text}`,
      });
    expect(use(`export async function GET() { await requireUser(); ${QUERY} }`)).toEqual([]);
    expect(use(`export const GET = withUser(async () => { ${QUERY} });`)).toEqual([]);
    expect(use(`const handler = withUser(async () => { ${QUERY} }); export { handler as GET };`)).toEqual([]);
    expect(use(`export const GET = withLog(async () => { ${QUERY} });`)).toEqual(["high GET /api/orders"]);
  });

  describe("with a proxy in front", () => {
    const behind = (proxy: string, name = "proxy.ts") => found({ ...route(QUERY), [name]: proxy });
    const CHECK = `const { data: { user } } = await supabase.auth.getUser(); if (!user) return NextResponse.redirect(new URL("/login", request.url));`;
    const proxy = (body: string, matcher: string) =>
      `export async function proxy(request) { ${body} return NextResponse.next(); }\nexport const config = { matcher: ${matcher} };`;

    it("counts it only for the addresses that it sees", () => {
      expect(behind(proxy(CHECK, `["/api/:path*"]`))).toEqual([]);
      expect(behind(proxy(CHECK, `["/dashboard/:path*"]`))).toEqual(["high GET /api/orders"]);
      expect(behind(proxy(CHECK, `["/((?!api|_next/static|_next/image|favicon.ico).*)"]`))).toEqual([
        "high GET /api/orders",
      ]);
      expect(behind(proxy(CHECK, `["/((?!_next/static|favicon.ico).*)"]`))).toEqual([]);
      expect(behind(proxy("", `["/api/:path*"]`))).toEqual(["high GET /api/orders"]);
    });

    it("reads which addresses it lets through", () => {
      const clerk = (list: string, use: string) =>
        behind(
          `const matches = createRouteMatcher(${list});\nexport default clerkMiddleware(async (auth, req) => { ${use} });`,
          "middleware.ts",
        );
      expect(clerk(`["/sign-in(.*)"]`, "if (!matches(req)) await auth.protect();")).toEqual([]);
      expect(clerk(`["/api/orders(.*)"]`, "if (!matches(req)) await auth.protect();")).toEqual(["low GET /api/orders"]);
      expect(clerk(`["/api(.*)"]`, "if (matches(req)) await auth.protect();")).toEqual([]);
      expect(clerk(`["/admin(.*)"]`, "if (matches(req)) await auth.protect();")).toEqual(["high GET /api/orders"]);
      expect(behind("export default clerkMiddleware();", "middleware.ts")).toEqual(["high GET /api/orders"]);
    });
  });

  it("checks server functions, and doesn't count the page they're on", () => {
    const actions = (body: string) => ({
      "app/actions.ts": `"use server";\nexport async function removeOrder(id: string) { ${body} await db.orders.delete(id); }`,
    });
    expect(found(actions(""))).toEqual(["high removeOrder"]);
    expect(found(actions("const session = await auth(); if (!session) throw new Error('no');"))).toEqual([]);
    expect(
      found({
        "app/page.tsx": `export default function Page() { async function save(form: FormData) { "use server"; await db.orders.insert(form); } return <form action={save} />; }`,
      }),
    ).toEqual(["high save"]);
  });

  it("isn't sure about one-time links, where the token says who's asking", () => {
    const body = `{ await db.links.delete({ token }); }`;
    expect(found({ "app/actions.ts": `"use server";\nexport async function useLink(token: string) ${body}` })).toEqual([
      "low useLink",
    ]);
    expect(
      found({ "app/actions.ts": `"use server";\nexport async function removeKey(tokenId: string) ${body}` }),
    ).toEqual(["high removeKey"]);
    expect(found({ "app/api/join/[token]/route.ts": `export async function POST() { ${QUERY} }` })).toEqual([
      "low POST /api/join/[token]",
    ]);
  });

  it("reads pages/api too", () => {
    const page = (body: string) =>
      found({
        "pages/api/orders.ts": `export default async function handler(req, res) { ${body} res.json(await db.query("x")); }`,
      });
    expect(page("")).toEqual([expect.stringMatching(/^high /)]);
    expect(page("const s = await getServerSession(req, res, options); if (!s) return res.status(401).end();")).toEqual(
      [],
    );
  });
});

describe("Express", () => {
  const app = (body: string) => `import express from "express";\nconst app = express();\n${body}`;
  const LIST = `app.get("/orders", async (req, res) => { res.json(await db.query("x")); });`;
  const GUARD = `function requireUser(req, res, next) { if (!req.session.userId) return res.status(401).end(); next(); }\n`;

  it("finds open routes, and is quiet on the safe versions", () => {
    expect(found({ "server.js": app(LIST) })).toEqual(["high GET /orders"]);
    expect(
      found({
        "server.js": app(
          `${GUARD}app.get("/orders", requireUser, async (req, res) => { res.json(await db.query("x")); });`,
        ),
      }),
    ).toEqual([]);
    expect(found({ "server.js": app(`${GUARD}app.use(requireUser);\n${LIST}`) })).toEqual([]);
    expect(found({ "server.js": app(`app.use(passport.authenticate("jwt", { session: false }));\n${LIST}`) })).toEqual(
      [],
    );
    expect(
      found({
        "server.js": app(
          `app.get("/orders", async (req, res) => { if (!req.isAuthenticated()) return res.sendStatus(401); res.json(await db.query("x")); });`,
        ),
      }),
    ).toEqual([]);
  });

  it("knows what middleware covers: only later routes, and only its own addresses", () => {
    expect(found({ "server.js": app(`${GUARD}${LIST}\napp.use(requireUser);`) })).toEqual(["high GET /orders"]);
    expect(found({ "server.js": app(`${GUARD}app.use("/admin", requireUser);\n${LIST}`) })).toEqual([
      "high GET /orders",
    ]);
    // It looks who's there and lets everyone through.
    expect(
      found({
        "server.js": app(`app.use(async (req, res, next) => { req.user = await getSession(req); next(); });\n${LIST}`),
      }),
    ).toEqual(["high GET /orders"]);
  });

  it("follows routers and functions that add routes", () => {
    const router = `import { Router } from "express";\nconst router = Router();\nrouter.post("/", async (req, res) => { res.json(await db.query("x")); });\nexport default router;`;
    const main = (use: string) =>
      found({
        "routes/orders.ts": router,
        "server.ts": app(
          `import orders from "./routes/orders";\nimport { requireAuth } from "@clerk/express";\n${use}`,
        ),
      });
    expect(main(`app.use("/orders", requireAuth(), orders);`)).toEqual([]);
    expect(main(`app.use("/orders", orders);`)).toEqual(["high POST /orders"]);
    // Mounted twice, and one way in is open.
    expect(main(`app.use("/orders", requireAuth(), orders);\napp.use("/v1", orders);`)).toEqual([
      expect.stringMatching(/^high POST/),
    ]);
    const add = `import type { Express } from "express";\nexport function registerRoutes(app: Express) { ${LIST} }`;
    const register = (before: string) =>
      found({
        "routes.ts": add,
        "server.ts": app(`import { registerRoutes } from "./routes";\n${GUARD}${before}registerRoutes(app);`),
      });
    expect(register("")).toEqual(["high GET /orders"]);
    expect(register("app.use(requireUser);\n")).toEqual([]);
  });
});

describe("Hono", () => {
  const app = (body: string) => ({
    "index.ts": `import { Hono } from "hono";\nimport { bearerAuth } from "hono/bearer-auth";\nconst app = new Hono();\n${body}\nexport default app;`,
  });
  const LIST = `app.get("/orders", async (c) => c.json(await db.query("x")));`;
  it("runs middleware in order", () => {
    expect(found(app(LIST))).toEqual(["high GET /orders"]);
    expect(found(app(`app.use("*", bearerAuth({ token }));\n${LIST}`))).toEqual([]);
    expect(found(app(`${LIST}\napp.use("*", bearerAuth({ token }));`))).toEqual(["high GET /orders"]);
    expect(found(app(`app.use("/admin/*", bearerAuth({ token }));\n${LIST}`))).toEqual(["high GET /orders"]);
  });
  it("reads chains, and values that middleware leaves behind", () => {
    expect(
      found(
        app(`app.basePath("/v1").get("/a", (c) => c.json(1)).post("/b", async (c) => c.json(await db.query("x")));`),
      ),
    ).toEqual([expect.stringMatching(/^high POST/)]);
    expect(
      found(
        app(
          `app.get("/orders", async (c) => { const user = c.get("user"); if (!user) return c.json({}, 401); return c.json(await db.query("x")); });`,
        ),
      ),
    ).toEqual([]);
  });
});

describe("FastAPI", () => {
  const app = (body: string, make = "app = FastAPI()") =>
    `from fastapi import FastAPI, Depends, HTTPException, APIRouter\nfrom fastapi.security import HTTPBearer\nbearer = HTTPBearer()\n\ndef current_user(token=Depends(bearer)):\n    user = jwt.decode(token.credentials, KEY, algorithms=["HS256"])\n    return user\n\ndef load_settings():\n    return {}\n\n${make}\n${body}`;
  const list = (args = "", decorator = "") =>
    `@app.get("/orders"${decorator})\ndef orders(${args}):\n    return db.execute("select 1").fetchall()\n`;
  it("follows Depends to something that refuses people", () => {
    expect(found({ "main.py": app(list()) })).toEqual(["high GET /orders"]);
    expect(found({ "main.py": app(list("user=Depends(current_user)")) })).toEqual([]);
    expect(found({ "main.py": app(list("user: Annotated[dict, Depends(current_user)]")) })).toEqual([]);
    expect(found({ "main.py": app(list("", ", dependencies=[Depends(current_user)]")) })).toEqual([]);
    expect(found({ "main.py": app(list("s=Depends(load_settings)")) })).toEqual(["high GET /orders"]);
    // It wants a token and never looks whether it's a real one.
    expect(found({ "main.py": app(list("token=Depends(bearer)")) })).toEqual(["low GET /orders"]);
  });
  it("follows dependencies on the app, a router and a shared type", () => {
    expect(found({ "main.py": app(list(), "app = FastAPI(dependencies=[Depends(current_user)])") })).toEqual([]);
    const router = `from fastapi import APIRouter\nrouter = APIRouter(prefix="/orders")\n@router.delete("/{id}")\ndef remove(id: int):\n    db.execute("delete", (id,))\n`;
    const main = (more: string) =>
      found({
        "api/orders.py": router,
        "main.py": app(`from api import orders\napp.include_router(orders.router, prefix="/v1"${more})`),
      });
    expect(main("")).toEqual(["high DELETE /v1/orders/{id}"]);
    expect(main(", dependencies=[Depends(current_user)]")).toEqual([]);
    expect(
      found({ "main.py": app(`CurrentUser = Annotated[dict, Depends(current_user)]\n${list("user: CurrentUser")}`) }),
    ).toEqual([]);
    const role = `def require_role(role):\n    def check(user=Depends(current_user)):\n        if user["role"] != role:\n            raise HTTPException(status_code=403)\n    return check\n`;
    expect(found({ "main.py": app(`${role}${list('user=Depends(require_role("admin"))')}`) })).toEqual([]);
  });
});

describe("Flask", () => {
  const app = (body: string) => ({
    "app.py": `from flask import Flask, session, abort\nfrom flask_login import login_required\napp = Flask(__name__)\n${body}`,
  });
  const BODY = `def orders():\n    return db.execute("select 1").fetchall()\n`;
  it("needs the check below the route line", () => {
    expect(found(app(`@app.route("/orders")\n${BODY}`))).toEqual(["high GET /orders"]);
    expect(found(app(`@app.route("/orders", methods=["POST"])\n@login_required\n${BODY}`))).toEqual([]);
    expect(found(app(`@login_required\n@app.route("/orders", methods=["POST"])\n${BODY}`))).toEqual([
      "high POST /orders",
    ]);
  });
  it("reads before_request and checks inside", () => {
    expect(
      found(app(`@app.before_request\n@login_required\ndef guard():\n    pass\n\n@app.route("/orders")\n${BODY}`)),
    ).toEqual([]);
    expect(
      found(
        app(
          `@app.before_request\ndef guard():\n    if "user_id" not in session:\n        abort(401)\n\n@app.route("/orders")\n${BODY}`,
        ),
      ),
    ).toEqual([]);
    expect(
      found(app(`@app.before_request\ndef start():\n    g.started = time.time()\n\n@app.route("/orders")\n${BODY}`)),
    ).toEqual(["high GET /orders"]);
    expect(
      found(
        app(
          `@app.route("/orders")\ndef orders():\n    if not session.get("user_id"):\n        return redirect("/login")\n    return db.execute("select 1").fetchall()\n`,
        ),
      ),
    ).toEqual([]);
  });
});

describe("what's reported", () => {
  it("never calls something serious when it isn't sure", () => {
    const project = new Project();
    project.add("app/api/login/route.ts", `export async function POST() { ${QUERY} }`);
    project.add("app/api/orders/route.ts", `export async function POST() { const s = await auth(); ${QUERY} }`);
    const { sarif } = compact(toSarif(openRoutes(project)), new Map());
    const results = sarif.runs[0]?.results ?? [];
    expect(results.map((r) => [r.level, r.properties?.confidence])).toEqual([
      ["note", "low"],
      ["note", "low"],
    ]);
  });
  it("names the handler, says what someone could do and how to fix it", () => {
    const project = new Project();
    project.add("app/api/orders/[id]/route.ts", `export async function DELETE() { ${QUERY} }`);
    expect(openRoutes(project)[0]?.message).toBe(
      "DELETE /api/orders/[id] doesn't check who's asking, so anyone who finds the address can read or change your data through it. Get the session at the top of the handler, such as with auth() or getUser(), and answer 401 when there isn't one.",
    );
  });
});

describe("reading someone else's code", () => {
  it("leaves out tests and installed packages, and says which files it couldn't read", async () => {
    const root = await mkdtemp(join(tmpdir(), "palouse-routes-"));
    const files = {
      "app/api/a/route.ts": `export async function GET() { ${QUERY} }`,
      "tests/app/api/b/route.ts": `export async function GET() { ${QUERY} }`,
      "node_modules/x/app/api/c/route.ts": `export async function GET() { ${QUERY} }`,
      "server.js": "x".repeat(1_000_001),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const project = await Project.read(root);
    expect([...project.files.keys()]).toEqual(["app/api/a/route.ts"]);
    expect([...project.unread]).toEqual(["server.js"]);
  });
  it("tells broken code from ordinary code that the grammar trips over", () => {
    expect(isBroken(parse("a.ts", "export function GET( { return ] }"))).toBe(true);
    expect(isBroken(parse("a.ts", "try { a(); } catch (e: any) { b(e); }"))).toBe(false);
    expect(isBroken(parse("a.ts", "const a = b.filter((x): x is string => Boolean(x));"))).toBe(false);
    expect(isBroken(parse("a.py", "def get_db():\n    try:\n        yield\n    finally:\n        close()\n"))).toBe(
      false,
    );
  });
  it("copes with code that's written to be slow or to go round in circles", () => {
    const started = performance.now();
    const deep = `${"(".repeat(20_000)}1${")".repeat(20_000)}`;
    const calls = `${"f(".repeat(3_000)}req.headers${")".repeat(3_000)}`;
    found({
      "app/api/a/route.ts": `import { b } from "../b/route"; export async function a() { return b(); }\nexport async function GET() { const x = ${deep}; await a(); ${QUERY} }`,
      "app/api/b/route.ts": `import { a } from "../a/route"; export async function b() { return a(); }\nexport async function GET(req) { if (${calls}) return b(); }`,
      "app/api/c/route.ts": `${Array.from(
        { length: 3_000 },
        (_, i) => `const f${i} = async () => { await f${i + 1}(); await f${i + 2}(); };`,
      ).join("\n")}\nexport async function GET() { await f0(); }`,
      "proxy.ts": `export function proxy() { throw new Error("401"); }\nexport const config = { matcher: ["/(a+)+$", "/${"((a)*)*".repeat(20)}", "/((("] };`,
    });
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
