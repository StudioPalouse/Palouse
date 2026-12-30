import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { type Kind, keysIn } from "@palouse/keys";
import { type Answer, NotPublic, Refused, type SafeRequest } from "@palouse/safe-fetch";

/**
 * Looks at an app's live address the way a browser would: the page itself, the scripts it loads from the same place,
 * and whether plain http moves to https. It sends no forms, guesses no paths, and does nothing with a key it finds.
 * Everything it reads is untrusted, and it says where a key is, never what it is.
 */
export const USER_AGENT = "Palouse/1.0 (security check; +https://palouse.ai)";
export type Problem = {
  rule:
    | "palouse-service-key-live"
    | "palouse-wildcard-cors"
    | "palouse-security-headers"
    | "palouse-cookie-settings"
    | "palouse-no-https";
  /** Tells two problems of the same rule apart, from check to check. */
  about: string;
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  message: string;
  /** The address of the page or script, without anything after "?". */
  path: string;
};
export type Part = { ok: boolean; ms: number; error: string | null };
export type Result = {
  /** Set when the page couldn't be read, so nothing was checked. */
  error: string | null;
  page: Part;
  scripts: Part;
  problems: Problem[];
  notes: string[];
  /** The page and the scripts that were read. */
  files: number;
};

const MB = 1024 * 1024;
const MAX_PAGE = 3 * MB;
const MAX_SCRIPT = 6 * MB;
const MAX_ALL = 40 * MB;
const MAX_SCRIPTS = 60;
const MAX_NAMED = 10;
const PAUSE = 500;

/** Why the page couldn't be read, in our own words. */
function reason(error: unknown): string {
  const { code = "", name = "" } = (error ?? {}) as { code?: string; name?: string };
  // The same words for both, so that nobody can learn which names exist on a private network.
  if (error instanceof NotPublic || ["ENOTFOUND", "EAI_AGAIN", "ENODATA"].includes(code))
    return "Palouse couldn't find this address on the public internet. It can't check apps on a private network.";
  if (error instanceof Refused) return `Palouse can't check this address. ${error.message}.`;
  if (name === "TimeoutError" || name === "AbortError" || code === "ETIMEDOUT" || code === "ABORT_ERR")
    return "The address didn't answer in time. Check that the app is running, then try again.";
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code))
    return "The address has a certificate that browsers don't accept. Renew or replace it, then try again.";
  return "The address didn't answer. Check that the app is running, then try again.";
}

function textOf({ body, headers }: Answer, max: number): string {
  const opts = { maxOutputLength: max };
  // We ask for plain text, but some hosts only keep a compressed copy.
  const kind = String(headers["content-encoding"] ?? "identity").toLowerCase();
  const open = { identity: () => body, gzip: gunzipSync, br: brotliDecompressSync, deflate: inflateSync }[kind];
  if (!open) throw new Error("Unknown encoding");
  return open(body, opts).toString("utf8");
}

const decoded = (s: string) => s.replace(/&amp;|&#38;|&#x26;/gi, "&").trim();
const attribute = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s{0,5}=\\s{0,5}(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? decoded(m[1] ?? m[2] ?? m[3] ?? "") : null;
};
/** The scripts a page asks for, including the ones it tells the browser to get early. */
export function scriptsOf(html: string, page: URL): URL[] {
  const base = /<base\s[^<>]{0,2000}>/i.exec(html)?.[0];
  const from = URL.parse((base && attribute(base, "href")) ?? "", page.href) ?? page;
  const found = new Map<string, URL>();
  for (const [tag, kind = ""] of html.matchAll(/<(script|link)\s[^<>]{0,2000}>/gi)) {
    if (kind.toLowerCase() === "link") {
      const rel = attribute(tag, "rel")?.toLowerCase();
      if (rel !== "modulepreload" && !(rel === "preload" && attribute(tag, "as")?.toLowerCase() === "script")) continue;
    }
    const src = attribute(tag, kind.toLowerCase() === "link" ? "href" : "src");
    const url = src ? URL.parse(src, from.href) : null;
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    url.hash = "";
    found.set(url.href, url);
  }
  return [...found.values()];
}

const list = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

function headerProblem({ headers }: Answer, html: string | null, secure: boolean, path: string): Problem | null {
  const has = (name: string) => String(headers[name] ?? "").trim() !== "";
  const policy = String(headers["content-security-policy"] ?? "");
  const missing: string[] = [];
  let severity: Problem["severity"] = "low";
  const miss = (name: string, serious: boolean) => {
    missing.push(name);
    if (serious) severity = "medium";
  };
  if (secure && !/max-age\s*=\s*"?0*[1-9]/i.test(String(headers["strict-transport-security"] ?? "")))
    miss("Strict-Transport-Security", true);
  if (!/nosniff/i.test(String(headers["x-content-type-options"] ?? ""))) miss("X-Content-Type-Options", false);
  // Only pages need these. An API that answers with data doesn't.
  if (html !== null) {
    const inPage = /<meta\s[^<>]{0,200}http-equiv\s{0,5}=\s{0,5}["']?content-security-policy/i.test(html);
    if (!policy.trim() && !inPage) miss("Content-Security-Policy", true);
    if (!/frame-ancestors/i.test(policy) && !has("x-frame-options"))
      miss("X-Frame-Options (or frame-ancestors in Content-Security-Policy)", true);
    if (!has("referrer-policy")) miss("Referrer-Policy", false);
  }
  if (!missing.length) return null;
  return {
    rule: "palouse-security-headers",
    about: "",
    severity,
    title: "Security headers are missing",
    message: `The live app doesn't send ${list(missing)}. Browsers use ${missing.length === 1 ? "this header" : "these headers"} to protect the people who use it. Set ${missing.length === 1 ? "it" : "them"} where the app is hosted or in its server code. Try a Content-Security-Policy in report-only mode first, because a strict one can break pages.`,
    path,
  };
}

/**
 * Which other sites the answer is open to. Palouse doesn't pretend to be another site to find out, so an app that sends
 * back the address of whoever is asking only shows up in its code. A public page with "*" and no cookies is fine:
 * everyone can open it anyway, and several hosts add that by themselves.
 */
function corsProblem({ headers }: Answer, html: string | null, path: string): Problem | null {
  const origin = String(headers["access-control-allow-origin"] ?? "").trim();
  const cookies = /^\s*true\s*$/.test(String(headers["access-control-allow-credentials"] ?? ""));
  if (origin !== "*" && origin !== "null") return null;
  if (origin === "*" && !cookies && html !== null) return null;
  const why =
    origin === "*"
      ? cookies
        ? 'The live app allows every site with "*" and asks for cookies too. Browsers refuse that combination, so it\'s a mistake more than a hole.'
        : 'Any site can read what the live app answers at this address, because it allows every site with "*". If this is meant for everyone, nothing has to change.'
      : `The live app trusts the origin "null", which any page can have by putting itself in a sandboxed frame.${cookies ? " It lets the browser send cookies along, so any site can act as a signed-in user." : ""}`;
  return {
    rule: "palouse-wildcard-cors",
    about: "",
    severity: origin === "null" && cookies ? "high" : "low",
    title: "Other sites can read the app's answers",
    message: `${why} Set Access-Control-Allow-Origin to the one site that needs it, or take it out if only the app's own pages use this address.`,
    path,
  };
}

/** "session", "sb-access-token" and "connect.sid", but not "csrf-token", which scripts have to read. */
const signsIn = (name: string) => /sess|auth|jwt|(^|[-_.])(sid|token)($|[-_.])/i.test(name) && !/csrf|xsrf/i.test(name);
function cookieProblem({ headers }: Answer, secure: boolean, path: string): Problem | null {
  const open: string[] = [];
  const readable: string[] = [];
  let serious = false;
  for (const line of headers["set-cookie"] ?? []) {
    const [pair = "", ...settings] = line.split(";");
    const name = pair.split("=")[0]?.trim() ?? "";
    if (!/^[\w.-]{1,60}$/.test(name)) continue;
    const set = new Set(settings.map((s) => s.split("=")[0]?.trim().toLowerCase()));
    if (secure && !set.has("secure")) open.push(name);
    if (signsIn(name) && !set.has("httponly")) readable.push(name);
    if (signsIn(name) && ((secure && !set.has("secure")) || !set.has("httponly"))) serious = true;
  }
  if (!open.length && !readable.length) return null;
  const named = (names: string[]) => list([...new Set(names)].slice(0, MAX_NAMED));
  return {
    rule: "palouse-cookie-settings",
    about: "",
    severity: serious ? "medium" : "low",
    title: "Cookies are missing safe settings",
    message: [
      open.length && `Add Secure to ${named(open)}, so browsers only send it over https.`,
      readable.length &&
        `Add HttpOnly to ${named(readable)}, so a script that gets into the page can't read it. Skip this if the app's own code has to read it.`,
    ]
      .filter(Boolean)
      .join(" "),
    path,
  };
}

function keyProblem(kind: Kind, path: string): Problem {
  return {
    rule: "palouse-service-key-live",
    about: kind.name,
    severity: "critical",
    title: "Key with full access on the live site",
    message: `The live app sends a ${kind.name} to every visitor, so anyone can copy it and use it to ${kind.can}. First make a new key and turn this one off. ${kind.instead}`,
    path,
  };
}

/** Many sites send visitors from "app.example" to "www.app.example" or back. That's the same place. */
export const siteOf = (hostname: string) => hostname.replace(/^www\./, "");

type Deps = { request: SafeRequest; wait?: (ms: number) => Promise<unknown> };
export async function checkUrl(
  address: string,
  { request, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: Deps,
): Promise<Result> {
  const start = Date.now();
  const problems: Problem[] = [];
  const nothing: Part = { ok: false, ms: 0, error: "It didn't run" };
  const failed = (error: string): Result => ({
    error,
    page: { ok: false, ms: Date.now() - start, error },
    scripts: nothing,
    problems: [],
    notes: [],
    files: 0,
  });
  const asked = new URL(address);
  const common = { userAgent: USER_AGENT, plain: true, timeoutMs: 15_000 };
  const sameHost = (to: URL) => siteOf(to.hostname) === siteOf(asked.hostname) && !to.port;

  let answer: Answer;
  let text: string;
  try {
    // Only the registered place. It may move to https, to another page, or to the same name with or without "www".
    answer = await request(address, { ...common, accept: "text/html,*/*;q=0.8", maxBytes: MAX_PAGE, follow: sameHost });
    if (answer.location) {
      const host = new URL(answer.location).host.slice(0, 200);
      return failed(
        `This address sends visitors to ${host}, and Palouse only checks the address that was registered. If the app lives there, change the address. If that's only for signing in, Palouse can't see the app from outside.`,
      );
    }
    if (answer.status === 401 || answer.status === 403)
      return failed(
        "The address refused Palouse, so it wasn't checked. It may need a sign-in or block automated visits.",
      );
    if (answer.status < 200 || answer.status > 299)
      return failed(
        `The address answered with an error (${answer.status}), so it wasn't checked. Fix that, then try again.`,
      );
    text = textOf(answer, MAX_PAGE * 2);
  } catch (error) {
    return failed(reason(error));
  }

  const page = new URL(answer.url);
  const secure = page.protocol === "https:";
  /** What comes after "?" can hold something private. */
  const place = (url: URL) => url.origin + url.pathname;
  const isPage = /html/.test(answer.contentType) || (!answer.contentType && /^\s*<(!doctype|html)/i.test(text));
  const headers = headerProblem(answer, isPage ? text : null, secure, place(page));
  if (headers) problems.push(headers);
  const cors = corsProblem(answer, isPage ? text : null, place(page));
  if (cors) problems.push(cors);
  const cookies = cookieProblem(answer, secure, place(page));
  if (cookies) problems.push(cookies);

  if (!secure) {
    problems.push({
      rule: "palouse-no-https",
      about: "",
      severity: "high",
      title: "The app doesn't use https",
      message:
        "The live app is sent over plain http, so anyone on the same network can read and change what people see and type, passwords included. Turn on https where the app is hosted, and send http visitors there.",
      path: place(page),
    });
  } else {
    await wait(PAUSE);
    const plain = new URL(page.pathname, `http://${page.host}`);
    // Not answering at all is fine: then nobody can use it over http.
    const over = await request(plain.href, {
      ...common,
      method: "HEAD",
      timeoutMs: 8_000,
      follow: (to) => sameHost(to) && to.protocol === "http:",
    }).catch(() => null);
    if (over && !over.location && over.status >= 200 && over.status <= 299)
      problems.push({
        rule: "palouse-no-https",
        about: "",
        severity: "medium",
        title: "http doesn't move to https",
        message:
          "The live app also answers over plain http, without sending visitors to https. Someone on the same network could read and change what they see and type. Redirect every http address to https where the app is hosted.",
        path: place(page),
      });
  }
  const pageDone: Part = { ok: true, ms: Date.now() - start, error: null };

  const scriptStart = Date.now();
  const leaks = new Map<string, Problem>();
  const look = (code: string, path: string) => {
    for (const { kind } of keysIn(code)) if (!leaks.has(kind.name)) leaks.set(kind.name, keyProblem(kind, path));
  };
  look(text, place(page));
  const all = isPage ? scriptsOf(text, page) : [];
  const own = all.filter((u) => u.origin === page.origin);
  let elsewhere = all.length - own.length;
  let unread = Math.max(0, own.length - MAX_SCRIPTS);
  let left = MAX_ALL;
  let read = 0;
  for (const script of own.slice(0, MAX_SCRIPTS)) {
    if (left <= 0) {
      unread++;
      continue;
    }
    await wait(PAUSE);
    try {
      const got = await request(script.href, {
        ...common,
        maxBytes: Math.min(MAX_SCRIPT, left),
        follow: (to) => to.origin === page.origin,
      });
      left -= got.body.length;
      if (got.location) elsewhere++;
      // The page asks for something that isn't there, so visitors don't get it either.
      else if (got.status === 404 || got.status === 410) continue;
      else if (got.status < 200 || got.status > 299) unread++;
      else {
        look(textOf(got, MAX_SCRIPT * 3), place(script));
        read++;
      }
    } catch {
      unread++;
    }
  }
  problems.push(...leaks.values());
  const some = (n: number) => (n === 1 ? "1 script" : `${n} scripts`);
  const notes = [
    `This looked at one page from outside${isPage ? ` and ${some(read)} that it loads` : ""}. Nobody looked at the app's source, or at what's behind its sign-in.`,
  ];
  if (elsewhere) notes.push(`${some(elsewhere)} from other websites ${elsewhere === 1 ? "wasn't" : "weren't"} read.`);
  return {
    error: null,
    page: pageDone,
    scripts: {
      ok: unread === 0,
      ms: Date.now() - scriptStart,
      error: unread ? `${some(unread)} couldn't be read` : null,
    },
    problems,
    notes,
    files: read + 1,
  };
}
