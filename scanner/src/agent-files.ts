import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

/** Instruction files for coding agents, which can hold a part that Palouse made. */
const NAMES = /(^|\/)((AGENTS|CLAUDE)\.md|\.cursor\/rules\/[^/]+\.mdc)$/;
const SKIP = /(^|\/)(node_modules|vendor)\//;
const MAX_BYTES = 1_000_000;
const MAX_FILES = 50;

const START = /^<!-- palouse:start from=([0-9a-f]{16}) text=([0-9a-f]{16}) -->[ \t]*\r?$/gm;
const END = /^<!-- palouse:end -->[ \t]*\r?$/gm;
const ANY = /palouse:(?:start|end)/g;

export type SeenAgentFile = { path: string; from: string | null; edited: boolean };

/** What our part says it was made from, and whether it's still as we made it. Null when the file has none. */
export function readOurs(text: string): Omit<SeenAgentFile, "path"> | null {
  const all = text.match(ANY)?.length ?? 0;
  if (!all) return null;
  const [first] = [...text.matchAll(START)];
  const [last] = [...text.matchAll(END)];
  if (all !== 2 || !first?.[1] || !last || first.index > last.index) return { from: null, edited: false };
  // Git can change how lines end, and that isn't an edit.
  const body = text
    .slice(first.index + first[0].length, last.index)
    .replaceAll("\r", "")
    .trim();
  return {
    from: first[1],
    edited: createHash("sha256").update(body).digest("hex").slice(0, 16) !== first[2],
  };
}

export async function agentFiles(root: string): Promise<SeenAgentFile[]> {
  const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => relative(root, join(f.parentPath, f.name)))
    .filter((p) => NAMES.test(p) && !SKIP.test(p))
    .sort()
    .slice(0, MAX_FILES);
  const seen: SeenAgentFile[] = [];
  for (const path of paths) {
    const info = await lstat(join(root, path));
    if (!info.isFile() || info.size > MAX_BYTES) continue;
    const ours = readOurs(await readFile(join(root, path), "utf8"));
    if (ours) seen.push({ path, ...ours });
  }
  return seen;
}
