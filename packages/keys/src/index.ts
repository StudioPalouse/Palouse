/**
 * Keys that give whoever holds them full access, and what each one can do. Shared by the scanner, which reads code,
 * and the check of a live address, which reads what browsers get. Values never go into anything that's said.
 */
export type Kind = { name: string; can: string; instead: string };
const SERVER = "Then move what needs it to your server.";
const KINDS = {
  supabase: {
    name: "Supabase service key",
    can: "read, change and delete everything in your database. Row-level security doesn't stop this key",
    instead: "Then move what needs it to a server or an edge function, and use the publishable key in the browser.",
  },
  google: {
    name: "Google service account key",
    can: "get into your Firebase or Google Cloud project as that account. Security rules don't stop it",
    instead: SERVER,
  },
  stripe: {
    name: "live Stripe secret key",
    can: "use your Stripe account, such as to see customers and make refunds",
    instead: SERVER,
  },
  openai: { name: "OpenAI key", can: "use your OpenAI account, and you pay for it", instead: SERVER },
  anthropic: { name: "Anthropic key", can: "use your Anthropic account, and you pay for it", instead: SERVER },
} satisfies Record<string, Kind>;

// Each starts where a word starts and has a longest length, so a long file is still read once.
const PATTERNS: [Kind, RegExp][] = [
  [KINDS.supabase, /(?<![\w-])sb_secret_[\w-]{20,200}/g],
  [KINDS.supabase, /(?<![\w-])eyJ[\w-]{10,1000}\.eyJ[\w-]{10,4000}\.[\w-]{20,1000}/g],
  [KINDS.stripe, /(?<![\w-])[sr]k_live_[A-Za-z0-9]{16,250}/g],
  [KINDS.openai, /(?<![\w-])sk-(?:(?:proj|svcacct|admin)-[\w-]{40,250}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})/g],
  [KINDS.anthropic, /(?<![\w-])sk-ant-(?:api|admin)\d\d-[\w-]{60,200}/g],
];
/** "sk_live_xxxxxxxx" and "sb_secret_your_key_goes_here" show where a key goes. */
const isExample = (key: string) => /x{6}|your[_-]|\*{3}/i.test(key) || new Set(key.slice(-20)).size < 8;
function isServiceRole(jwt: string) {
  try {
    const said = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as {
      role?: unknown;
      iss?: unknown;
    };
    // Supabase's own example key, the same on everyone's computer.
    return said?.role === "service_role" && said.iss !== "supabase-demo";
  } catch {
    return false;
  }
}
export type Found = { kind: Kind; at: number; value: string };
export function keysIn(text: string): Found[] {
  const found: Found[] = [];
  for (const [kind, pattern] of PATTERNS)
    for (const m of text.matchAll(pattern))
      if (m[0].startsWith("eyJ") ? isServiceRole(m[0]) : !isExample(m[0]))
        found.push({ kind, at: m.index, value: m[0] });
  if (/["']service_account["']|gserviceaccount\.com/.test(text))
    for (let at = text.indexOf("-----BEGIN "); at >= 0; ) {
      const next = text.indexOf("-----BEGIN ", at + 1);
      const end = text.indexOf("-----END ", at);
      if (end < 0) break;
      const value = text.slice(at, end);
      if (/^-----BEGIN (RSA )?PRIVATE KEY-----/.test(value) && value.length > 200 && value.length < 10_000)
        found.push({ kind: KINDS.google, at, value });
      at = next;
    }
  return found;
}
