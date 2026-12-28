import { execFile } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Problem } from "./problem.ts";

export type Listed = {
  files: { path: string; bytes: number }[];
  /** Files with real settings in them. Their names are shown, and nobody opens them. */
  settings: string[];
  /** What else stays here, in words. */
  left: string[];
};

const EXAMPLE = /\.(example|sample|template|dist|defaults?|schema)$/i;
/** The scanner has the same rule, for zips that people make themselves. */
export const holdsSettings = (path: string) => /(^|\/)\.env(\.[^/]+)?$/i.test(path) && !EXAMPLE.test(path);

/** Variables that would point git at another repo, such as when this runs from a git hook. */
const { GIT_DIR: _, GIT_WORK_TREE: __, GIT_INDEX_FILE: ___, ...env } = process.env;
const run = promisify(execFile);
const git = async (cwd: string, args: string[]) => {
  // A repo can name a program for git to run while it lists files. This turns that off.
  const { stdout } = await run("git", ["-c", "core.fsmonitor=false", ...args], { cwd, env, maxBuffer: 200_000_000 });
  return stdout;
};
const names = (output: string) => output.split("\0").filter(Boolean);

/** What .gitignore lets through, as git itself reads it. The folder doesn't have to be a git repo. */
export async function listFiles(folder: string): Promise<Listed> {
  await git(folder, ["--version"]).catch((error) => {
    if (error?.code === "ENOENT")
      throw new Problem("Install git first. Palouse uses it to follow your .gitignore files.");
    throw error;
  });
  // A repo doesn't list what's inside a folder that it ignores, so such a folder counts as one without a repo.
  const inRepo =
    (await git(folder, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")).trim() === "true" &&
    (await git(folder, ["check-ignore", "-q", "."]).then(
      () => false,
      () => true,
    ));
  const box = inRepo ? null : await mkdtemp(join(tmpdir(), "palouse-git-"));
  try {
    if (box) await git(box, ["init", "-q", box]);
    const where = box ? [`--git-dir=${join(box, ".git")}`, `--work-tree=${folder}`] : [];
    const list = async (...args: string[]) =>
      names(await git(folder, [...where, "ls-files", "-z", "--exclude-standard", ...args]));
    const [found, ignored] = [await list("--cached", "--others"), await list("--others", "--ignored", "--directory")];

    const files: Listed["files"] = [];
    const settings = new Set(ignored.filter(holdsSettings));
    let [links, repos, packages] = [0, 0, false];
    for (const path of new Set(found)) {
      if (/(^|\/)node_modules\//.test(path)) {
        packages = true;
        continue;
      }
      if (holdsSettings(path)) {
        settings.add(path);
        continue;
      }
      // Git still lists a file that was deleted and not committed.
      const info = await lstat(join(folder, path)).catch(() => null);
      if (info?.isSymbolicLink()) links++;
      else if (info?.isDirectory()) repos++;
      else if (info?.isFile()) files.push({ path, bytes: info.size });
    }
    // In one order, so the same code always makes the same zip.
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
    return {
      files,
      settings: [...settings].sort(),
      left: [
        ...(packages ? ["node_modules"] : []),
        ...(links ? [`${links} ${links === 1 ? "link" : "links"} to other files`] : []),
        ...(repos
          ? [`${repos} ${repos === 1 ? "folder that's a git repo" : "folders that are git repos"} of their own`]
          : []),
      ],
    };
  } finally {
    if (box) await rm(box, { recursive: true, force: true });
  }
}
