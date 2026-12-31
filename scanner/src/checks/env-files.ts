import type { Project } from "./code.ts";
import { PREFIXES } from "./keys.ts";
import type { Hit } from "./routes.ts";

export const ENV_FILE = "palouse-committed-env-file";

/** Names that say it's an example. A vault file is encrypted and meant to be there. */
export const EXAMPLE = /\.(examples?|samples?|templates?|tpl|dist|defaults?|schema|vault)(\.|$)/i;
const MAX_NAMES = 20;

/** The settings in it that have a value. An encrypted value isn't one that others can read. */
function namesIn(text: string) {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const [, name, value = ""] =
      /^\s{0,20}(?:export\s{1,5})?([A-Za-z_][\w.-]{0,99})\s{0,5}=(.{0,1000})/.exec(line) ?? [];
    const set = value.trim().replace(/^(["'])\s*\1?\s*(#.*)?$|^#.*$/, "");
    if (name && set && !/^["']?encrypted:/.test(set)) names.add(name);
  }
  return [...names];
}

/** Settings files in the repo. Only names leave here: any of the values could be a password that nobody recognizes. */
export function committedEnvFiles(project: Project): Hit[] {
  return [...project.settings].flatMap(([path, text]) => {
    if (EXAMPLE.test(path.split("/").at(-1) ?? "")) return [];
    const names = namesIn(text);
    if (!names.length) return [];
    // Build tools put these in the app for every visitor to read, so the file gives away little.
    const isPublic = names.every((n) => PREFIXES.some((p) => n.startsWith(p)));
    const more = names.length - MAX_NAMES;
    const listed = names.slice(0, MAX_NAMES).join(", ") + (more > 0 ? ` and ${more} more` : "");
    return [
      {
        rule: ENV_FILE,
        path,
        line: 1,
        severity: isPublic ? ("low" as const) : ("medium" as const),
        confidence: "high" as const,
        message: `This file is in the repo and gives ${names.length === 1 ? "a setting its value" : `${names.length} settings their values`}: ${listed}. ${
          isPublic
            ? "Their names say that browsers get them, so check that none is a secret. The next setting someone adds here might be."
            : "Everyone who can read the repo can read them."
        } Replace any password or key that was in it. Stop tracking the file with "git rm --cached", and add it to .gitignore. Deleting it isn't enough, because the repo's history still has it.`,
      },
    ];
  });
}
