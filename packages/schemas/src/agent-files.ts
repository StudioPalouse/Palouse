import { type BuildParts, writeBuildContext } from "./build-context.ts";

/** For agents that read a file in the repo, and for builders that only take text in their settings. */
export const AGENT_FORMATS = ["agents", "claude", "cursor", "paste"] as const;
export type AgentFormat = (typeof AGENT_FORMATS)[number];
/** Where each one goes in a repo. */
export const AGENT_FILE_PATH = {
  agents: "AGENTS.md",
  claude: "CLAUDE.md",
  cursor: ".cursor/rules/palouse.mdc",
  paste: null,
} as const satisfies Record<AgentFormat, string | null>;
/** What Lovable takes, in characters. v0 and Bolt don't say what theirs is. */
export const PASTE_MAX = 10_000;

/** A file with our part in it, as a scan saw it. */
export type SeenAgentFile = {
  path: string;
  /** What our part was made from. Null when its markers are broken. */
  from: string | null;
  /** Someone changed our part by hand. */
  edited: boolean;
};
export type AgentFileCopy = { path: string; state: "current" | "outdated" | "edited" | "broken" };
export type AgentFile = {
  format: AgentFormat;
  path: string | null;
  text: string;
  /** Titles of the policies that didn't fit. */
  leftOut: string[];
};
export type AgentFiles = {
  files: AgentFile[];
  /** What the last scan saw in the repo. Null when nobody looked, or for someone who can't see what's in the code. */
  copies: AgentFileCopy[] | null;
};

const START = /^<!-- palouse:start from=([0-9a-f]{16}) text=([0-9a-f]{16}) -->[ \t]*\r?$/gm;
const END = /^<!-- palouse:end -->[ \t]*\r?$/gm;
const ANY = /palouse:(?:start|end)/g;

/** Where our part is in a file. The scanner has the same in scanner/src/agent-files.ts, and a test compares them. */
export function findOurs(text: string): { start: number; end: number; from: string } | "none" | "broken" {
  const all = text.match(ANY)?.length ?? 0;
  if (!all) return "none";
  const [first] = [...text.matchAll(START)];
  const [last] = [...text.matchAll(END)];
  // Exactly one of each, in order. Anything else is for a person to sort out.
  if (all !== 2 || !first?.[1] || !last || first.index > last.index) return "broken";
  return { start: first.index, end: last.index + last[0].trimEnd().length, from: first[1] };
}

/** Puts a new copy of our part in a file someone already has. Everything else in it stays as it was. */
export function updateAgentFile(existing: string, made: string): { text: string } | { problem: string } {
  const ours = findOurs(made);
  if (typeof ours === "string") throw new Error("A new file has to have our part in it");
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const part = made.slice(ours.start, ours.end).replaceAll("\n", eol);
  const old = findOurs(existing);
  if (old === "broken") {
    return {
      problem:
        "Palouse can't tell which part of this file is its own, because the lines around it are changed, missing or there twice. Take out everything from palouse:start to palouse:end, then try again.",
    };
  }
  if (old === "none") {
    const kept = existing.trimEnd();
    return { text: kept ? `${kept}${eol}${eol}${part}${eol}` : made };
  }
  return { text: existing.slice(0, old.start) + part + existing.slice(old.end) };
}

/** Changes when the words around the policies change enough that a copy in a repo should be replaced. */
const EDITION = 1;
/** What the files are made from. The same answer means the same files. */
const madeFrom = (organization: string, { riskTier, rules, systems, designSystem, standards }: BuildParts) =>
  JSON.stringify([
    EDITION,
    organization,
    riskTier,
    rules.version,
    systems.filter((s) => s.needsApproval).map((s) => [s.name, s.approvalNote]),
    designSystem && [designSystem.id, designSystem.version],
    [...standards.applies, ...standards.unsure].map((s) => `${s.id} ${s.version}`).sort(),
  ]);

/**
 * Files for coding agents that don't connect to Palouse. The same versions always give the same bytes. `hash` gives 16
 * characters of a SHA-256, and comes from outside because browsers don't have one that answers right away.
 */
export function writeAgentFiles(
  organization: string,
  parts: BuildParts,
  /** Takes out anything that looks like a key. */
  tidy: (text: string) => string,
  hash: (text: string) => string,
): { from: string; files: AgentFile[] } {
  const from = hash(madeFrom(organization, parts));
  const write = (max?: number) => {
    const intro = `# How apps are built at ${organization}`;
    const { text, leftOut } = writeBuildContext(parts, { file: true, ...(max ? { max: max - intro.length - 2 } : {}) });
    // Words in a policy can't end our part early.
    const safe = tidy(`${intro}\n\n${text}`)
      .replaceAll("\r", "")
      .replace(ANY, (m) => m.replace(":", " "));
    return { text: safe.trim(), leftOut: leftOut.map((l) => l.title) };
  };
  const whole = write();
  const body = `Palouse made this part. Change it there, because a new copy replaces everything between these markers.\n\n${whole.text}`;
  const part = `<!-- palouse:start from=${from} text=${hash(body)} -->\n${body}\n<!-- palouse:end -->\n`;
  const cursor = `---\ndescription: Company policies, release rules and design system, from Palouse\nglobs:\nalwaysApply: true\n---\n\n${part}`;
  const { text: pasted, leftOut: notPasted } = write(PASTE_MAX);
  return {
    from,
    files: [
      { format: "agents", path: AGENT_FILE_PATH.agents, text: part, leftOut: whole.leftOut },
      { format: "claude", path: AGENT_FILE_PATH.claude, text: "@AGENTS.md\n", leftOut: [] },
      { format: "cursor", path: AGENT_FILE_PATH.cursor, text: cursor, leftOut: whole.leftOut },
      { format: "paste", path: AGENT_FILE_PATH.paste, text: `${pasted}\n`, leftOut: notPasted },
    ],
  };
}
