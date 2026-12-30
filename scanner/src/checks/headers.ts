import type { Code, Project } from "./code.ts";
import type { Hit } from "./routes.ts";

/**
 * Looks for the headers that protect people who open the app's pages. Many hosts add some themselves, so the code can
 * only say that it doesn't mention them. The check of the live address knows, and its answer replaces this one.
 */
export const NO_HEADERS = "palouse-security-headers";

const CSP = "Content-Security-Policy";
const FRAMES = "X-Frame-Options (or frame-ancestors in Content-Security-Policy)";
const HSTS = "Strict-Transport-Security";
const NOSNIFF = "X-Content-Type-Options";
const REFERRER = "Referrer-Policy";
const ALL = [CSP, FRAMES, HSTS, NOSNIFF, REFERRER];

/** Names between quotes, as code sets them. */
const IN_CODE: [string, RegExp][] = [
  [CSP, /["'`]content-security-policy["'`]/i],
  [FRAMES, /["'`]x-frame-options["'`]|\bframe-?ancestors\b/i],
  [HSTS, /["'`]strict-transport-security["'`]/i],
  [NOSNIFF, /["'`]x-content-type-options["'`]/i],
  [REFERRER, /["'`]referrer-policy["'`]/i],
];
/** Names as a host's own settings have them. */
const IN_HOST: [string, RegExp][] = [
  [CSP, /\bcontent-security-policy\b(?!-)/i],
  [FRAMES, /\bx-frame-options\b|\bframe-ancestors\b/i],
  [HSTS, /\bstrict-transport-security\b/i],
  [NOSNIFF, /\bx-content-type-options\b/i],
  [REFERRER, /\breferrer-policy\b/i],
];
const OFF = /\s{0,9}[:=]\s{0,9}(false|False|None)\b/.source;
/** Packages that set them all, and the settings that turn one off. */
const PACKAGES: { used: RegExp; off: [string, RegExp][]; without?: [string, RegExp] }[] = [
  {
    used: /\bhelmet\(/,
    off: [
      [CSP, new RegExp(`contentSecurityPolicy${OFF}`)],
      [FRAMES, new RegExp(`(frameguard|xFrameOptions)${OFF}`)],
      [HSTS, new RegExp(`(hsts|strictTransportSecurity)${OFF}`)],
      [NOSNIFF, new RegExp(`(noSniff|xContentTypeOptions)${OFF}`)],
      [REFERRER, new RegExp(`referrerPolicy${OFF}`)],
    ],
  },
  {
    used: /\bsecureHeaders\(/,
    off: [
      [FRAMES, new RegExp(`xFrameOptions${OFF}`)],
      [HSTS, new RegExp(`strictTransportSecurity${OFF}`)],
      [NOSNIFF, new RegExp(`xContentTypeOptions${OFF}`)],
      [REFERRER, new RegExp(`referrerPolicy${OFF}`)],
    ],
    without: [CSP, /\bcontentSecurityPolicy\b/],
  },
  {
    used: /\bTalisman\(/,
    off: [
      [CSP, new RegExp(`content_security_policy${OFF}`)],
      [HSTS, new RegExp(`strict_transport_security${OFF}`)],
    ],
  },
  {
    used: /["'](@nosecone\/next|nosecone|next-secure-headers|@next-safe\/middleware|nuxt-security)["']|^\s{0,20}(from|import) (secure|secweb)\b/im,
    off: [],
  },
];
/** Django turns some of these on by itself. */
const DJANGO: [string, RegExp][] = [
  [NOSNIFF, /middleware\.security\.SecurityMiddleware/],
  [REFERRER, /middleware\.security\.SecurityMiddleware/],
  [FRAMES, /XFrameOptionsMiddleware/],
  [HSTS, /\bSECURE_HSTS_SECONDS\b/],
  [CSP, /\bSECURE_CSP\b|csp\.middleware/],
];

const NEXT_PAGE = /(^|\/)app\/(.*\/)?page\.([cm]?[jt]sx?|mdx)$/;
const FRAMEWORK_PAGE = /(^|\/)(app|src)\/(root|routes\/__root|router)\.[jt]sx$/;
const MADE_HERE = /\brender_template(_string)?\(|\bHTMLResponse\b|\bJinja2Templates\(|\bres\.render\(|\bc\.html\(/;
/** Not something people open at the app's address. */
const NOT_A_PAGE = /(^|\/)(docs?|e?mails?|email-templates|examples?|storybook)\/|e?mail[^/]*\.html$/i;

type Kind =
  "next" | "nuxt" | "svelte" | "express" | "hono" | "flask" | "fastapi" | "vercel" | "netlify" | "headers" | "other";
const FIX: Record<Kind, string> = {
  next: "Add them in headers() in next.config.",
  nuxt: "Add them under routeRules in nuxt.config, or use the nuxt-security module.",
  svelte: "Add them in the handle function in src/hooks.server.",
  express: "Add the helmet package and app.use(helmet()) above the routes.",
  hono: "Add app.use(secureHeaders()) from hono/secure-headers above the routes, with a contentSecurityPolicy.",
  flask: "Add Flask-Talisman, or set them in a function with @app.after_request.",
  fastapi: 'Set them in a function with @app.middleware("http").',
  vercel: "Add them under headers in vercel.json.",
  netlify: "Add them under [[headers]] in netlify.toml.",
  headers: "Add them to the _headers file.",
  other:
    "Add them where the app is hosted, such as in vercel.json on Vercel or in a _headers file on Netlify and Cloudflare Pages.",
};

const uncommented = (text: string) => text.replace(/^[^\S\n]{0,200}(\/\/|#(?!\w+[ \t]*\{)|\*).*$/gm, "");

/** A page people open, and null when the app only answers with data. */
function aPage(project: Project): Code | null {
  const files = [...project.files.values()];
  const nearest = (path: string) =>
    [...project.manifests].filter(([f]) => path.startsWith(f)).sort((a, b) => b[0].length - a[0].length)[0]?.[1];
  const isNextPage = (path: string) =>
    /(^|\/)pages\/(?!api\/)(.*\/)?[^_/][^/]*\.[jt]sx$/.test(path) && !!nearest(path)?.has("next");
  return (
    files.find((f) => NEXT_PAGE.test(f.path) || isNextPage(f.path)) ??
    [...project.pages.values()].find((p) =>
      /\.html$/.test(p.path)
        ? /<(html|head|body|!doctype)\b/i.test(p.text) && !NOT_A_PAGE.test(p.path)
        : /(^|\/)(\+page\.svelte|pages\/.*\.(astro|vue))$/.test(p.path),
    ) ??
    files.find((f) => FRAMEWORK_PAGE.test(f.path) || MADE_HERE.test(uncommented(f.text))) ??
    null
  );
}

export function missingHeaders(project: Project): Hit[] {
  const page = aPage(project);
  if (!page) return [];
  const has = new Set<string>();
  const look = (text: string, names: [string, RegExp][]) => {
    for (const [name, pattern] of names) if (pattern.test(text)) has.add(name);
  };
  const code = [...project.files.values()].map((f) => ({ ...f, text: uncommented(f.text) }));
  for (const { text } of code) {
    look(text, IN_CODE);
    look(text, DJANGO);
    for (const { used, off, without } of PACKAGES) {
      if (!used.test(text)) continue;
      for (const name of ALL) {
        const isOff = off.some(([n, pattern]) => n === name && pattern.test(text));
        const isAbsent = without?.[0] === name && !without[1].test(text);
        if (!isOff && !isAbsent) has.add(name);
      }
    }
    // SvelteKit's own setting.
    if (/\bcsp\s{0,9}:\s{0,9}\{/.test(text)) has.add(CSP);
  }
  const hosts = [...project.hosts, ...[...project.texts].filter(([p]) => p.endsWith("firebase.json"))];
  for (const [, text] of hosts) look(uncommented(text), IN_HOST);
  for (const { path, text } of project.pages.values()) {
    if (!path.endsWith(".html")) continue;
    if (/<meta\s[^<>]{0,200}http-equiv\s{0,5}=\s{0,5}["']?content-security-policy(?!-)/i.test(text)) has.add(CSP);
    if (/<meta\s[^<>]{0,200}name\s{0,5}=\s{0,5}["']?referrer\b/i.test(text)) has.add(REFERRER);
  }
  // Vercel sends this one for every app.
  if (hosts.some(([p]) => p.endsWith("vercel.json"))) has.add(HSTS);
  const missing = ALL.filter((name) => !has.has(name));
  if (!missing.length) return [];

  const folder = [...project.manifests.keys()]
    .filter((f) => page.path.startsWith(f))
    .sort((a, b) => b.length - a.length)[0];
  const lists = project.manifests.get(folder ?? "") ?? new Set<string>();
  const near = (path: string) => path.startsWith(folder ?? "");
  const config = code.find((f) => near(f.path) && /(^|\/)(next|nuxt|svelte)\.config\.[cm]?[jt]s$/.test(f.path))?.path;
  const host = [...project.hosts.keys()].find((p) => /(vercel\.json|netlify\.toml|_headers)$/.test(p));
  const imports = (name: string, lang: Code["lang"]) =>
    code.some((f) =>
      f.lang !== lang
        ? false
        : lang === "js"
          ? new RegExp(`["']${name}["']`).test(f.text)
          : new RegExp(`^\\s{0,20}(from|import) ${name}\\b`, "m").test(f.text),
    );
  const kind: Kind =
    NEXT_PAGE.test(page.path) || lists.has("next") || /next\.config/.test(config ?? "")
      ? "next"
      : host
        ? host.endsWith("vercel.json")
          ? "vercel"
          : host.endsWith("netlify.toml")
            ? "netlify"
            : "headers"
        : lists.has("nuxt")
          ? "nuxt"
          : lists.has("@sveltejs/kit")
            ? "svelte"
            : imports("hono", "js")
              ? "hono"
              : imports("express", "js")
                ? "express"
                : imports("flask", "py")
                  ? "flask"
                  : imports("fastapi", "py")
                    ? "fastapi"
                    : "other";
  const listed = missing.length < 2 ? missing.join("") : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return [
    {
      rule: NO_HEADERS,
      path:
        (["next", "nuxt", "svelte"].includes(kind)
          ? config
          : ["vercel", "netlify", "headers"].includes(kind)
            ? host
            : null) ?? (folder === undefined ? page.path : `${folder}package.json`),
      line: 1,
      severity: "low",
      confidence: "low",
      message: `Palouse didn't find ${listed} in the code. Browsers use ${missing.length === 1 ? "this header" : "these headers"} to protect the people who open the app's pages. The host may add some by itself, so check the app's web address in Palouse to know for sure. ${FIX[kind]}${missing.includes(CSP) ? " Try a Content-Security-Policy in report-only mode first, because a strict one can break pages." : ""}`,
    },
  ];
}
