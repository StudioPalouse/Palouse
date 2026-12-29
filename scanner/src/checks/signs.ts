/** What the route checks for both languages have in common. */

/** Whether something finds out who's asking and turns away anyone else. "maybe" looks like it, but nobody can be sure. */
export type Check = "yes" | "maybe" | "no";
/** What a handler gets to: nothing that we can see, something it reads, or data it queries or changes. */
export type Effect = 0 | 1 | 2;
export type Verdict = {
  check: Check;
  /** What looked like a check. */
  hint: string | null;
  effect: Effect;
  /** It works with who's asking and leaves the decision to whoever called it. */
  who: boolean;
  /** It says no: an error, a 401 or 403, or a redirect. */
  refuses: boolean;
};
export const NOTHING: Verdict = { check: "no", hint: null, effect: 0, who: false, refuses: false };

export type Framework = "next" | "action" | "express" | "hono" | "fastapi" | "flask";
export type Route = {
  framework: Framework;
  path: string;
  line: number;
  /** "POST /orders", or the name of a server function. */
  name: string;
  /** Whether it answers anything other than GET, or null when that isn't known. */
  changes: boolean | null;
  /** Checked inside, and by what's around it. */
  check: Check;
  hint: string | null;
  effect: Effect;
};

/** Names of functions that sound as if they check something. Signing in, out and up doesn't. */
export const soundsLikeCheck = (name: string) => {
  const last = name.split(".").at(-1) ?? "";
  if (/^verify/i.test(last)) return true;
  // Fetching or making a key isn't checking one.
  if (/^(get|create|generate|load|read|fetch|build|make|list|save|delete|revoke)\w*(key|token|secret)s?$/i.test(last))
    return false;
  if (/sign_?(in|up|out)|log_?(in|out)(?!_?(required|needed))|register|callback|client|provider|config|url/i.test(last))
    return false;
  return /auth(?!or)|(get|require|valid|validate|check|verify|with|current|has|ensure)_?session|permission|protect|guard|verify|verif(ied|ication)|require_?(user|admin|role|login|sign|key|token|api)|signature|signed_?in|logged_?in|login_?(required|needed)|is_?admin|admin_?only|current_?user|(check|validate|valid)_?(user|token|key|api|admin|role|access)|api_?key|role_?required|access_?(control|check)/i.test(
    last,
  );
};

/** Pages and addresses that are normally open to everyone. */
const OPEN =
  /^(health|healthz|healthcheck|health-check|up|livez|readyz|ready|live|ping|status|version|login|log-in|signin|sign-in|signup|sign-up|register|registration|logout|log-out|signout|sign-out|callback|oauth|oauth2|sso|saml|auth|webhooks?|hooks?|forgot|forgot-password|reset|reset-password|password-reset|request-reset|verify|verify-email|verify-otp|send-otp|otp|send-verification|reauth|confirm|unsubscribe|csrf|csrf-token|\.well-known|robots\.txt|sitemap|sitemap\.xml|manifest|manifest\.json|og|opengraph-image|favicon\.ico|public|contact|newsletter|subscribe|waitlist|docs|openapi|openapi\.json|swagger|tokens?|refresh|session|\*)$|^(sitemap|robots|service-?worker|manifest|favicon)\b|(^|-)(public|published|blog|changelog|release-notes|roadmap)(-|$)/i;
/** A parameter that holds a token, not the number of one. */
export const ASKS_TOKEN = /token(?![_-]?(id|s\b|count|name))/i;
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replaceAll("_", "-");
export const soundsOpen = (path: string) =>
  path === "/" ||
  path.split(path.includes("/") ? "/" : ".").some((part) => part && (OPEN.test(part) || OPEN.test(words(part))));
/** For functions, which have no address: signInWithEmail, handleWebhook. */
export const soundsOpenByName = (name: string) =>
  /^(handle|do|post|user)?-?(sign-?(in|up|out)|log-?(in|out)|register|forgot|(start-|request-)?(password-)?reset|reset-password|request-password|verify-email|confirm|subscribe|unsubscribe|join-waitlist|get-(public|published|featured|blog|release-notes)[\w-]*|contact|send-contact|submit-contact|auth|authenticate|webhook|health|set-locale|set-language|set-theme)(-|$)/i.test(
    words(name),
  );

/** "/orders/[id]" and "/orders/:id" with something ordinary filled in, to compare with patterns. */
export const sample = (path: string) =>
  `/${path}`
    .replace(/\/+/g, "/")
    .replace(/\[\[?(?:\.\.\.)?[^\]/]*\]?\]/g, "x")
    .replace(/:[A-Za-z_]\w*(\{[^}/]*\})?[?*+]?/g, "x")
    .replace(/<[^>/]*>/g, "x")
    .replace(/(.)\/$/, "$1");

/** Whether "/api/*", "/api/:path*" or "/((?!login).*)" covers an address. Null when the pattern can't be read. */
export function covers(pattern: string, path: string, prefix: boolean): boolean | null {
  const at = sample(path);
  if (pattern.length > 300 || at.length > 300) return null;
  if (pattern === "*" || pattern === "/*" || pattern === "") return true;
  try {
    const source = pattern
      // Everything outside brackets is plain text, other than ":name" and "*".
      .split(/(\((?:[^()]|\([^()]*\))*\)[*+?]?)/)
      .map((piece, i) =>
        i % 2
          ? piece
          : piece
              .replace(/\/:[A-Za-z_]\w*\*/g, "\0")
              .replace(/\/:[A-Za-z_]\w*\+/g, "\x01")
              .replace(/:[A-Za-z_]\w*/g, "\x02")
              .replace(/\/\*{1,2}$/g, "\0")
              .replace(/\*+/g, "\x03")
              .replace(/[.+?^${}|[\]\\]/g, "\\$&")
              .replaceAll("\0", "(?:/.*)?")
              .replaceAll("\x01", "/.+")
              .replaceAll("\x02", "[^/]+")
              .replaceAll("\x03", ".*"),
      )
      .join("");
    return new RegExp(`^${source.replace(/(.)\/$/, "$1")}${prefix ? "(?:/.*)?" : "/?"}$`).test(at);
  } catch {
    return null;
  }
}
export const joinPath = (...parts: string[]) => `/${parts.join("/")}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");

const order: Check[] = ["no", "maybe", "yes"];
export const better = <T extends { check: Check }>(a: T, b: T) =>
  order.indexOf(b.check) > order.indexOf(a.check) ? b : a;
export const weaker = <T extends { check: Check }>(a: T, b: T) =>
  order.indexOf(b.check) < order.indexOf(a.check) ? b : a;
export const most = (a: Effect, b: Effect): Effect => (a > b ? a : b);
