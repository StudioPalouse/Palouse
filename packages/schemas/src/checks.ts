import { z } from "zod";

/** What a policy can look for in an app. A small fixed set, so nobody's own code or pattern runs in a scan. */
export const CHECK_KINDS = [
  "forbid_package",
  "require_package",
  "forbid_import",
  "require_import",
  "forbid_host",
  "require_host",
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];
export const CHECK_LABEL: Record<CheckKind, string> = {
  forbid_package: "Doesn't use these packages",
  require_package: "Uses one of these packages",
  forbid_import: "Doesn't import these in its code",
  require_import: "Imports one of these in its code",
  forbid_host: "Doesn't call these web addresses",
  require_host: "Calls one of these web addresses",
};
export const isPackageCheck = (kind: CheckKind) => kind === "forbid_package" || kind === "require_package";
export const isRequired = (kind: CheckKind) => kind.startsWith("require_");

/** All the names that count in an organization go along with every scan, so there's a limit to them. */
export const MAX_CHECK_NAMES = 500;
const NAME = /^@?[a-z0-9_][\w./@-]{0,98}\*?$/i;
const HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,30}$/i;

export const standardCheck = z
  .strictObject({
    kind: z.enum(CHECK_KINDS),
    names: z
      .array(z.string().trim().min(1).max(100, "Use 100 characters or fewer"))
      .min(1, "Name at least one thing to look for")
      .max(20, "Name 20 at most"),
    severity: z.enum(["critical", "high", "medium", "low"]).default("medium"),
  })
  .superRefine(({ kind, names }, ctx) => {
    const isHost = kind.endsWith("_host");
    for (const [i, name] of names.entries()) {
      if ((isHost ? HOST : NAME).test(name)) continue;
      ctx.addIssue({
        code: "custom",
        path: ["names", i],
        message: isHost
          ? `Write "${name}" as a host, such as api.example.com or *.example.com`
          : `Write "${name}" the way a package list does, such as firebase or @aws-sdk/*. A star can only go at the end`,
      });
    }
    if (new Set(names.map((n) => n.toLowerCase())).size < names.length) {
      ctx.addIssue({ code: "custom", path: ["names"], message: "The same name is listed twice" });
    }
  });
export type StandardCheck = z.output<typeof standardCheck>;

/** One check that a scan was asked to do, with what it needs to say about what it finds. */
export type AskedCheck = StandardCheck & { standardId: string; version: number; title: string; guidance: string };
/** Which check of which version a finding came from, and the names in it that were found, or that are missing. */
export type StandardRef = { id: string; version: number; kind: CheckKind; names: string[] };

/** Why nobody can say whether an app follows a policy. It never counts as a pass. */
export const UNCHECKED = ["packages", "code", "many", "failed", "new"] as const;
export type WhyUnchecked = (typeof UNCHECKED)[number];
export const UNCHECKED_TEXT: Record<WhyUnchecked, string> = {
  packages: "not all of its packages could be read",
  code: "not all of its code could be read",
  many: "there was more to report than fits",
  failed: "that part of the scan didn't finish",
  new: "it's newer than the last scan it's compared with",
};
/** What a scan was asked about policies, and what it couldn't answer. */
export type ScanStandards = {
  asked: Omit<StandardRef, "names">[];
  unchecked: (Omit<StandardRef, "names"> & { why: WhyUnchecked })[];
};

/** Python has several spellings for one package. */
const plain = (name: string, python: boolean) =>
  python ? name.toLowerCase().replace(/[-_.]+/g, "-") : name.toLowerCase();
/** Exactly this name, or everything that starts with it when it ends in a star. */
export function isNamed(pattern: string, name: string, python = false): boolean {
  const star = pattern.endsWith("*");
  const [wanted, given] = [plain(star ? pattern.slice(0, -1) : pattern, python), plain(name, python)];
  return star ? given.startsWith(wanted) : given === wanted;
}

/** The checks in words, for people and for coding agents. */
export const checkText = (c: { kind: CheckKind; names: string[] }) => `${CHECK_LABEL[c.kind]}: ${c.names.join(", ")}`;

/** An app that breaks a policy, or that nobody could check. For whoever may see that app's findings. */
export type StandardResult = {
  standardId: string;
  app: { id: string; name: string };
  findings: number;
  unchecked: boolean;
};
/** What publishing checks would show, going by the packages that the last scans listed. */
export type ChecksPreview = {
  /** How many apps the policy is for, and how many of them nobody can tell yet. */
  apps: number;
  unsure: number;
  breaks: { app: { id: string; name: string }; what: string[] }[];
  unknown: { id: string; name: string }[];
  /** Imports and addresses aren't kept from scan to scan, so those are only known after the next one. */
  later: boolean;
};
