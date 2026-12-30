import { gzipSync } from "node:zlib";
import { type Answer, type MoreOptions, NotPublic, type SafeRequest } from "@palouse/safe-fetch";
import { beforeEach, describe, expect, it } from "vitest";
import { checkUrl, scriptsOf, USER_AGENT } from "../src/index.ts";

type Site = Partial<Omit<Answer, "body">> & { body?: string | Buffer };
let sites: Record<string, Site | Error>;
let asked: { url: string; options: MoreOptions }[];
/** Follows redirects as the guarded client does. */
const request: SafeRequest = async (url, options = {}) => {
  asked.push({ url, options });
  const site = sites[url] ?? new Error("connect ECONNREFUSED");
  if (site instanceof Error) throw site;
  const next = site.location ? new URL(site.location, url) : null;
  if (next && options.follow?.(next, new URL(url))) return request(next.href, options);
  return {
    status: next ? 302 : 200,
    url,
    contentType: "text/html",
    headers: {},
    ...site,
    location: next?.href ?? null,
    body: Buffer.from(site.body ?? ""),
  };
};
const check = (url = "https://app.example/") => checkUrl(url, { request, wait: async () => {} });
const SAFE = {
  "strict-transport-security": "max-age=31536000",
  "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
const clean = (more: Site = {}): Site => ({ headers: SAFE, body: "<!doctype html><p>Hi</p>", ...more });
// Put together here, so that nobody's scanner takes them for real keys.
const STRIPE = ["sk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_");
const jwt = (role: string) =>
  [{ alg: "HS256" }, { iss: "supabase", role }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .concat("c2lnbmF0dXJlLW9mLWEtZmFrZS1rZXk")
    .join(".");

beforeEach(() => {
  asked = [];
  sites = { "https://app.example/": clean(), "http://app.example/": { location: "https://app.example/" } };
});

describe("the check of a live address", () => {
  it("finds nothing wrong with a safe page, and says how little it looked at", async () => {
    const result = await check();
    expect(result).toMatchObject({ error: null, problems: [], page: { ok: true }, scripts: { ok: true }, files: 1 });
    expect(result.notes.join()).toMatch(/Nobody looked at the app's source/);
  });

  it("only sends GET and HEAD to the registered address, and says who's asking", async () => {
    sites["https://app.example/"] = clean({
      body: `<form action="/buy" method="post"></form><a href="/admin">x</a><script src="/a.js"></script>
        <script src="https://cdn.example/b.js"></script>`,
    });
    sites["https://app.example/a.js"] = { body: `fetch("/api/orders"); const k = "${STRIPE}"` };
    const result = await check();
    expect(asked.map((a) => `${a.options.method ?? "GET"} ${a.url}`)).toEqual([
      "GET https://app.example/",
      "HEAD http://app.example/",
      "GET https://app.example/a.js",
    ]);
    for (const { options } of asked) expect(options.userAgent).toBe(USER_AGENT);
    expect(result.notes.join()).toMatch(/1 script from other websites wasn't read/);
  });

  it("lists missing headers in one problem that's never more than medium", async () => {
    sites["https://app.example/"] = clean({ headers: {} });
    const [problem, ...more] = (await check()).problems;
    expect(more).toEqual([]);
    expect(problem).toMatchObject({ rule: "palouse-security-headers", severity: "medium" });
    for (const name of [/Strict-Transport/, /X-Content-Type/, /Content-Security/, /X-Frame/, /Referrer/])
      expect(problem?.message).toMatch(name);
    sites["https://app.example/"] = clean({ headers: { ...SAFE, "referrer-policy": undefined } });
    expect((await check()).problems).toMatchObject([{ severity: "low" }]);
  });

  it("doesn't ask an API for headers that only pages need", async () => {
    const headers = { "strict-transport-security": "max-age=1", "x-content-type-options": "nosniff" };
    sites["https://app.example/"] = { contentType: "application/json", body: "{}", headers };
    expect((await check()).problems).toEqual([]);
  });

  it("says when the answer is open to other sites, and leaves a public page alone", async () => {
    const at = async (more: Site) => {
      sites["https://app.example/"] = clean({ ...more, headers: { ...SAFE, ...more.headers } });
      return (await check()).problems.map((p) => `${p.severity} ${p.rule}`);
    };
    const star = { "access-control-allow-origin": "*" };
    const cookies = { "access-control-allow-credentials": "true" };
    expect(await at({ headers: star })).toEqual([]);
    expect(await at({ headers: star, contentType: "application/json", body: "{}" })).toEqual([
      "low palouse-wildcard-cors",
    ]);
    expect(await at({ headers: { ...star, ...cookies } })).toEqual(["low palouse-wildcard-cors"]);
    expect(await at({ headers: { "access-control-allow-origin": "null", ...cookies } })).toEqual([
      "high palouse-wildcard-cors",
    ]);
    expect(await at({ headers: { "access-control-allow-origin": "https://a.example", ...cookies } })).toEqual([]);
    // It never says it's another site to find out.
    for (const { options } of asked) expect(JSON.stringify(options)).not.toMatch(/origin/i);
  });

  it("looks at cookies by name and never repeats a value", async () => {
    const cookies = ["session=very-private; Path=/", "theme=dark; Secure", "csrf-token=abc; Secure"];
    sites["https://app.example/"] = clean({ headers: { ...SAFE, "set-cookie": cookies } });
    const { problems } = await check();
    expect(problems).toMatchObject([{ rule: "palouse-cookie-settings", severity: "medium" }]);
    expect(problems[0]?.message).toMatch(/Secure to session.*HttpOnly to session/);
    expect(JSON.stringify(problems)).not.toMatch(/very-private|theme|csrf/);
  });

  it("says when http isn't sent to https", async () => {
    sites["http://app.example/"] = clean();
    expect((await check()).problems).toMatchObject([{ rule: "palouse-no-https", severity: "medium" }]);
    expect((await check("http://app.example/")).problems).toMatchObject([
      { rule: "palouse-no-https", severity: "high" },
    ]);
    // Nothing answers there, so nobody can use it.
    delete sites["http://app.example/"];
    expect((await check()).problems).toEqual([]);
  });

  it("finds keys with full access in the page and its scripts, and never says what they are", async () => {
    sites["https://app.example/"] = clean({ body: '<script type="module" src="/assets/app.js?v=private"></script>' });
    const code = `const a="${jwt("service_role")}",b="${jwt("anon")}",c="${STRIPE}",d="${STRIPE}"`;
    sites["https://app.example/assets/app.js?v=private"] = {
      body: gzipSync(code),
      headers: { "content-encoding": "gzip" },
    };
    const result = await check();
    expect(result.problems).toMatchObject([
      { about: "Supabase service key", severity: "critical", path: "https://app.example/assets/app.js" },
      { about: "live Stripe secret key", severity: "critical" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/sk_live|eyJ|private/);
    sites["https://app.example/"] = clean({ body: `<script>const k = "${jwt("anon")}"</script>` });
    expect((await check()).problems).toEqual([]);
  });

  it("follows a site to its own www address and back, and no further", async () => {
    sites["https://app.example/"] = { location: "https://www.app.example/" };
    sites["https://www.app.example/"] = clean({ body: '<script src="/a.js"></script>' });
    sites["https://www.app.example/a.js"] = { body: "1" };
    expect(await check()).toMatchObject({ error: null, files: 2, scripts: { ok: true } });
    sites["https://www.app.example/"] = { location: "https://app.example/home" };
    sites["https://app.example/home"] = clean();
    expect(await check("https://www.app.example/")).toMatchObject({ error: null, files: 1 });
    for (const other of [
      "https://www.other.example/",
      "https://admin.app.example/",
      "https://www.app.example.evil.example/",
    ]) {
      sites["https://app.example/"] = { location: other };
      expect((await check()).error, other).toMatch(/sends visitors to/);
    }
  });

  it("isn't complete when a script can't be read", async () => {
    sites["https://app.example/"] = clean({ body: '<script src="/a.js"></script><script src="/gone.js"></script>' });
    sites["https://app.example/gone.js"] = { status: 404 };
    expect(await check()).toMatchObject({ error: null, scripts: { ok: false, error: "1 script couldn't be read" } });
  });

  it("fails when the app is down, refuses, or lives somewhere else", async () => {
    const answers: [Site | Error, RegExp][] = [
      [{ status: 503 }, /error \(503\)/],
      [{ status: 403 }, /refused/],
      [{ location: "https://login.example/?secret=1" }, /sends visitors to login\.example, /],
      [new NotPublic("x isn't a public address"), /public internet/],
      [Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }), /public internet/],
      [Object.assign(new Error("expired"), { code: "CERT_HAS_EXPIRED" }), /certificate/],
      [new Error("socket hang up"), /didn't answer/],
    ];
    for (const [answer, why] of answers) {
      sites["https://app.example/"] = answer;
      expect(await check()).toMatchObject({ error: expect.stringMatching(why), page: { ok: false }, problems: [] });
    }
  });

  it("reads the scripts a page asks for", () => {
    const html = `<base href="/v2/"><SCRIPT defer src='a.js'></SCRIPT><script src=b.js?x=1&amp;y=2></script>
      <link rel="modulepreload" href="/c.js"><link rel="stylesheet" href="/d.css"><script>1</script>
      <script src="data:text/javascript,1"></script><script src="a.js#again"></script>`;
    expect(scriptsOf(html, new URL("https://app.example/")).map((u) => u.href)).toEqual([
      "https://app.example/v2/a.js",
      "https://app.example/v2/b.js?x=1&y=2",
      "https://app.example/c.js",
    ]);
    // A page made to be slow to read.
    const start = Date.now();
    scriptsOf("<script ".repeat(300_000), new URL("https://app.example/"));
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});
