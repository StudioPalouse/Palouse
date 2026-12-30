import { systemKey } from "@palouse/schemas";
import { SYSTEMS } from "./systems.ts";

/** What a scan saw that may point to a system. The scanner's checks/uses.ts makes these. */
export type Sign = {
  kind: "package" | "setting" | "host" | "file";
  name: string;
  path: string;
  line: number | null;
  /** For a host: whether the code seems to call it. */
  called: boolean;
};
export type SeenSystem = {
  key: string;
  name: string;
  /** For a person to read, such as "api.stripe.com in src/pay.ts, line 4". */
  evidence: string[];
  /** What it was recognized by, without places, so moving code around isn't news. */
  signs: string[];
};
export type SeenHost = { host: string; places: string[] };

const MAX_EVIDENCE = 4;
const MAX_HOSTS = 50;

export const matchesName = (pattern: string, name: string) =>
  pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
/** "*.netsuite.com" covers every host under it, and one whose start is only known when the app runs. */
export const matchesHost = (pattern: string, host: string) =>
  pattern === host || (pattern.startsWith("*.") && (host.endsWith(pattern.slice(1)) || host === pattern.slice(2)));

/** Python code imports "slack_sdk.web", and the package is "slack-sdk". */
const pythonNames = (name: string) => {
  const parts = name.slice(3).replace(/_/g, "-").split(".");
  return parts.map((_, i) => parts.slice(0, i + 1).join("-"));
};
/** Packages whose name in code is nothing like the one they're installed by. */
const PYTHON: Record<string, string> = {
  github: "pygithub",
  "snowflake-connector": "snowflake-connector-python",
  hubspot: "hubspot-api-client",
  "mailchimp-marketing": "mailchimp-marketing",
  googleapiclient: "google-api-python-client",
  shopify: "shopifyapi",
  docusign_esign: "docusign-esign",
};

/** Services that nearly every web page loads something from. They hold none of a company's data. */
const PUBLIC =
  /(^|\.)(fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|deno\.land|www\.googletagmanager\.com|www\.google-analytics\.com|images\.unsplash\.com|via\.placeholder\.com|picsum\.photos|ui-avatars\.com|registry\.npmjs\.org|pypi\.org)$/;

/** Which systems the signs point to, and the hosts that nobody here has a name for. `named` are the organization's own. */
export function systemsIn(
  signs: Sign[],
  named: { host: string; name: string }[] = [],
): { systems: SeenSystem[]; hosts: SeenHost[] } {
  const systems = new Map<string, SeenSystem>();
  const hosts = new Map<string, string[]>();
  const place = (s: Sign) => `${s.path}${s.line ? `, line ${s.line}` : ""}`;
  for (const s of signs) {
    const ours = s.kind === "host" ? named.find((n) => n.host === s.name) : undefined;
    const packages = s.name.startsWith("py:")
      ? pythonNames(s.name).flatMap((n) => [n, ...(Object.hasOwn(PYTHON, n) ? [PYTHON[n] ?? ""] : [])])
      : [s.name];
    const names = ours
      ? [ours.name]
      : SYSTEMS.filter((known) =>
          s.kind === "package"
            ? known.packages?.some((p) => packages.some((n) => matchesName(p, n)))
            : s.kind === "setting"
              ? known.env?.some((word) => `_${s.name}_`.includes(`_${word}_`))
              : s.kind === "host"
                ? known.hosts?.some((h) => matchesHost(h, s.name))
                : known.files?.includes(s.name),
        ).map((known) => known.name);
    for (const name of names) {
      const key = systemKey(name);
      const seen = systems.get(key) ?? { key, name, evidence: [], signs: [] };
      const shown = s.kind === "file" ? s.path : `${s.name.replace(/^py:/, "")} in ${place(s)}`;
      if (seen.evidence.length < MAX_EVIDENCE && !seen.evidence.includes(shown)) seen.evidence.push(shown);
      const sign = `${s.kind}:${s.name}`;
      if (!seen.signs.includes(sign)) seen.signs.push(sign);
      systems.set(key, seen);
    }
    if (s.kind === "host" && s.called && !names.length && !PUBLIC.test(s.name)) {
      hosts.set(s.name, [...(hosts.get(s.name) ?? []), place(s)]);
    }
  }
  return {
    systems: [...systems.values()].sort((a, b) => a.name.localeCompare(b.name)),
    hosts: [...hosts]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, MAX_HOSTS)
      .map(([host, places]) => ({ host, places })),
  };
}
