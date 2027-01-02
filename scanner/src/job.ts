import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { agentFiles } from "./agent-files.ts";
import { CHECK_NAMES, type Report } from "./checks/main.ts";
import {
  addExcerpts,
  compact,
  dropPublicKeys,
  dropSaid,
  dropWebKeys,
  type RuleNames,
  readNames,
  redactAll,
  type Sarif,
  secretsIn,
} from "./excerpts.ts";
import { extract } from "./extract.ts";
import { originsOf, reportedIn } from "./origins.ts";
import { isPackageFile, type Packages, packagesOf } from "./packages.ts";
import { readSettings } from "./settings.ts";
import { readSource } from "./source.ts";
import { isDevList, isTestPath } from "./uses.ts";

/**
 * One scan, run inside the isolation: node job.ts <archive> <result file> <folder> [settings]
 * The settings are JSON, as in settings.ts. With "review", the result also holds the code for the AI review, without its secrets.
 * It reads files and never runs, installs or builds them.
 */
type Tool = { name: string; command?: string; version: string[]; run: string[]; ok: number[]; data?: string };
export type ToolResult = {
  name: string;
  version: string;
  ok: boolean;
  ms: number;
  error: string | null;
  /** It found more than we keep. */
  truncated: boolean;
  sarif: Sarif | null;
};

const WORK = process.env.WORK_DIR ?? "/work";
const DATA = process.env.DATA_DIR ?? "/data";
const RULES = process.env.RULES_DIR ?? "/rules";
const src = join(WORK, "src");
const raw = join(WORK, "raw");
const empty = join(WORK, "empty");
const CHECKS = fileURLToPath(new URL("./checks/main.ts", import.meta.url));
const TOOL_TIMEOUT = 4 * 60_000;
const MAX_SARIF = 25_000_000;

const TOOLS: Tool[] = [
  {
    name: "gitleaks",
    version: ["version"],
    // The values are needed once, to remove them from every tool's output. They never leave this process.
    run: [
      "dir",
      src,
      "--report-format=sarif",
      `--report-path=${raw}/gitleaks.sarif`,
      "--no-banner",
      "--exit-code=0",
      "--ignore-gitleaks-allow",
      "--max-target-megabytes=5",
    ],
    ok: [0],
  },
  {
    name: "opengrep",
    version: ["--version"],
    run: [
      "scan",
      `--config=${RULES}`,
      `--sarif-output=${raw}/opengrep.sarif`,
      `--json-output=${raw}/opengrep.json`,
      "--disable-nosem",
      "--no-git-ignore",
      "--disable-version-check",
      "--timeout=20",
      "--max-target-bytes=5000000",
      "--jobs=2",
      "--quiet",
      src,
    ],
    ok: [0],
  },
  {
    name: "trivy",
    version: ["--version"],
    run: [
      "filesystem",
      "--scanners=vuln,misconfig",
      "--format=sarif",
      `--output=${raw}/trivy.sarif`,
      `--cache-dir=${DATA}/trivy`,
      "--skip-db-update",
      "--skip-java-db-update",
      "--skip-check-update",
      "--skip-version-check",
      "--offline-scan",
      "--include-dev-deps",
      "--disable-telemetry",
      "--quiet",
      "--timeout=4m",
      src,
    ],
    ok: [0],
    data: "trivy/db/trivy.db",
  },
  {
    name: "osv-scanner",
    version: ["--version"],
    run: [
      "scan",
      "source",
      "--recursive",
      "--offline",
      "--no-ignore",
      "--format=sarif",
      `--output-file=${raw}/osv-scanner.sarif`,
      src,
    ],
    // 1 means it found something, 128 that there was nothing for it to read.
    ok: [0, 1, 128],
    data: "osv-scalibr/npm/all.zip",
  },
  {
    // Our own checks, for what takes more than one file to see.
    name: "palouse",
    command: process.execPath,
    version: [CHECKS, "--version"],
    run: ["--max-old-space-size=700", CHECKS, src, `${raw}/palouse.sarif`, `${raw}/palouse.json`],
    ok: [0],
  },
];

const env = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: join(WORK, "home"),
  TMPDIR: join(WORK, "tmp"),
  XDG_CACHE_HOME: join(WORK, "home"),
  LANG: "C.UTF-8",
  OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY: DATA,
};

function exec(command: string, args: string[], timeout: number) {
  return new Promise<{ code: number; output: string; timedOut: boolean }>((resolve) => {
    execFile(
      command,
      args,
      { cwd: empty, env, timeout, killSignal: "SIGKILL", maxBuffer: 5_000_000 },
      (error, stdout, stderr) =>
        resolve({
          code: typeof error?.code === "number" ? error.code : error ? -1 : 0,
          output: `${stdout}\n${stderr}`,
          timedOut: !!error?.killed,
        }),
    );
  });
}

async function runTool(tool: Tool, more: string[] = []): Promise<ToolResult> {
  const start = performance.now();
  const version =
    (await exec(tool.command ?? tool.name, tool.version, 60_000)).output.match(/\d+\.\d+\.\d+/)?.[0] ?? "unknown";
  const done = (error: string | null, sarif: Sarif | null): ToolResult => ({
    name: tool.name,
    version,
    ok: !error,
    ms: Math.round(performance.now() - start),
    error,
    truncated: false,
    sarif,
  });
  if (tool.data && !existsSync(join(DATA, tool.data)))
    return done("The vulnerability data hasn't been downloaded", null);
  const { code, timedOut } = await exec(tool.command ?? tool.name, [...tool.run, ...more], TOOL_TIMEOUT);
  if (timedOut) return done("It ran out of time", null);
  if (!tool.ok.includes(code)) {
    // Not what it printed, which can hold code and secrets.
    console.error(`[${tool.name}] exit ${code}`);
    return done(`It stopped with an error (${code})`, null);
  }
  const file = join(raw, `${tool.name}.sarif`);
  if (code === 128) return done(null, { version: "2.1.0", runs: [] });
  try {
    if ((await stat(file)).size > MAX_SARIF) return done("It reported more than Palouse can read", null);
    const sarif = JSON.parse(await readFile(file, "utf8")) as Sarif;
    // Files a tool couldn't read are normal in real repos. A rule that didn't load isn't.
    const broken = sarif.runs.some((r) =>
      r.invocations?.some((i) => i.toolConfigurationNotifications?.some((n) => n.level === "error")),
    );
    return broken ? done("Some of its rules didn't load", null) : done(null, sarif);
  } catch {
    return done("Its results couldn't be read", null);
  }
}

/** Files Opengrep gave up on, or couldn't read all of. It still reports success. */
async function halfRead(): Promise<string[]> {
  const file = join(raw, "opengrep.json");
  if ((await stat(file)).size > MAX_SARIF) throw new Error("Opengrep reported more than Palouse can read");
  const { errors = [] } = JSON.parse(await readFile(file, "utf8")) as { errors?: { path?: string }[] };
  return errors.flatMap(({ path }) => (path?.startsWith(`${src}/`) ? [path.slice(src.length + 1)] : []));
}

/** Files that our own checks couldn't read all of, and the keys they found. */
const ownReport = async () => JSON.parse(await readFile(join(raw, "palouse.json"), "utf8")) as Report;

/** Every package in the lockfiles. Null when Trivy couldn't list them, so nobody takes that for "none". */
async function listPackages(skipped: string[]): Promise<Packages | null> {
  const file = join(raw, "packages.json");
  const { code } = await exec(
    "trivy",
    [
      "filesystem",
      // It needs one, and this is the one that does the least here.
      "--scanners=license",
      "--list-all-pkgs",
      "--format=json",
      `--output=${file}`,
      `--cache-dir=${DATA}/trivy`,
      "--file-patterns=pip:(^|/)requirements[^/]*\\.txt$",
      "--skip-db-update",
      "--skip-version-check",
      "--offline-scan",
      "--include-dev-deps",
      "--disable-telemetry",
      "--quiet",
      "--timeout=4m",
      src,
    ],
    TOOL_TIMEOUT,
  );
  try {
    if (code !== 0 || (await stat(file)).size > 4 * MAX_SARIF) throw new Error(`exit ${code}`);
    const texts = new Map<string, string | null>(skipped.filter(isPackageFile).map((path) => [path, null]));
    for (const f of await readdir(src, { recursive: true, withFileTypes: true })) {
      const path = relative(src, join(f.parentPath, f.name));
      if (f.isFile() && isPackageFile(path)) texts.set(path, await readFile(join(src, path), "utf8"));
    }
    return packagesOf(JSON.parse(await readFile(file, "utf8")), texts);
  } catch (error) {
    console.error("[packages]", error instanceof Error ? error.message.slice(0, 100) : "failed");
    return null;
  }
}

const LOCKFILES: [manifest: string, locks: string[], label: string][] = [
  ["package.json", ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock"], "npm"],
  ["pyproject.toml", ["poetry.lock", "uv.lock", "pdm.lock", "pylock.toml", "requirements.txt"], "Python"],
];
const some = (paths: string[]) =>
  paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` and ${paths.length - 5} more` : "");
/** Without a lockfile nobody can say which versions are installed, so say what wasn't checked. */
async function notes(tooLarge: string[], partly: string[], settings: string[], images: string[]) {
  const names = new Set((await readdir(src, { recursive: true })).map((f) => f.split("/").at(-1)));
  return [
    ...LOCKFILES.filter(([manifest, locks]) => names.has(manifest) && !locks.some((l) => names.has(l))).map(
      ([, , label]) => `There's no lockfile, so ${label} packages weren't checked for known vulnerabilities.`,
    ),
    ...(tooLarge.length ? [`These files are over 5MB, so they weren't scanned: ${some(tooLarge)}.`] : []),
    ...(settings.length
      ? [`Palouse didn't open these settings files: ${some(settings)}. Leave them out of the zip next time.`]
      : []),
    ...(partly.length ? [`These files couldn't be read completely, so check them yourself: ${some(partly)}.`] : []),
    ...(images.length
      ? [`Palouse couldn't tell which base image these use, so check them against your list: ${some(images)}.`]
      : []),
  ];
}

const [archive = "", output = "", folder = "", asked] = process.argv.slice(2);
const settings = readSettings(asked);
let result: object;
try {
  await Promise.all([src, raw, empty, env.HOME, env.TMPDIR].map((d) => mkdir(d, { recursive: true })));
  const files = await extract(archive, src, folder);
  // Two at a time, so the slowest pair decides how long a scan takes without needing a large machine.
  let packages: Packages | null = null;
  const [quick, slow] = await Promise.all([
    (async () => {
      const done = [await runTool(TOOLS[0] as Tool), await runTool(TOOLS[2] as Tool)];
      packages = await listPackages(files.skipped);
      const listed = join(raw, "listed.json");
      await writeFile(listed, JSON.stringify(packages));
      return [...done, await runTool(TOOLS[4] as Tool, [JSON.stringify(settings), listed])];
    })(),
    (async () => [await runTool(TOOLS[1] as Tool), await runTool(TOOLS[3] as Tool)])(),
  ]);
  const tools = [...quick, ...slow];
  const leaks = tools.find((t) => t.name === "gitleaks")?.sarif;
  const finished = (name: string) => tools.some((t) => t.name === name && t.ok);
  const own: Report = finished("palouse")
    ? await ownReport()
    : { unread: [], values: [], signs: null, unknownImages: [], standards: null };
  if (leaks) {
    dropPublicKeys(leaks);
    await dropWebKeys(leaks, src);
  }
  // Before anything is left out, so that every value is removed from what's sent back.
  const secrets = secretsIn(
    leaks,
    own.values.map((v) => v.value),
  );
  if (leaks) dropSaid(leaks, src, own.values);
  const names: RuleNames = new Map(CHECK_NAMES);
  for (const file of await readdir(RULES)) {
    if (/\.ya?ml$/.test(file))
      for (const [id, n] of readNames(await readFile(join(RULES, file), "utf8"))) names.set(id, n);
  }
  for (const t of tools) {
    if (!t.sarif) continue;
    // Secrets go first. After text is cut short, part of one could be left that no longer matches.
    t.sarif = redactAll(t.sarif, secrets);
    await addExcerpts(t.sarif, src, secrets);
    Object.assign(t, compact(t.sarif, names));
  }
  const reported = tools.flatMap((t) =>
    (t.sarif?.runs ?? []).flatMap((r) =>
      (r.results ?? []).flatMap((hit) => {
        const name = reportedIn(hit.message?.text ?? "");
        const path = hit.locations?.[0]?.physicalLocation?.artifactLocation?.uri;
        return name && path ? [{ name, path }] : [];
      }),
    ),
  );
  // Everything that was reported in a file that isn't part of the running app.
  const paths = tools.flatMap((t) =>
    (t.sarif?.runs ?? []).flatMap((r) =>
      (r.results ?? []).flatMap((hit) => hit.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? []),
    ),
  );
  const notLive = [...new Set(paths)].filter((p) => isTestPath(p) || isDevList(p));
  const partly = [...new Set([...(finished("opengrep") ? await halfRead() : []), ...own.unread])]
    .filter((p) => !files.skipped.includes(p))
    .sort();
  const dataAt = await readFile(join(DATA, "updated.json"), "utf8").then(
    (s) => JSON.parse(s).at as string,
    () => null,
  );
  result = redactAll(
    {
      version: 1,
      error: null,
      files: { ...files, skipped: [...files.skipped, ...partly] },
      notes: await notes(files.skipped, partly, files.left, own.unknownImages),
      vulnerabilityDataAt: dataAt,
      origins: await originsOf(src, reported),
      notLive,
      signs: own.signs,
      agentFiles: await agentFiles(src).catch(() => null),
      standards: own.standards,
      packages,
      tools,
    },
    secrets,
  );
  // Gitleaks says which values are secret, so without it the code stays here.
  if (settings.review && finished("gitleaks")) {
    Object.assign(result, { source: await readSource(src, secrets, reported) });
  }
} catch (error) {
  console.error(error);
  result = { version: 1, error: error instanceof Error ? error.message : "The scan failed", tools: [] };
}
await writeFile(`${output}.part`, JSON.stringify(result));
await rename(`${output}.part`, output);
console.log(`Done: ${relative("/", output)}`);
