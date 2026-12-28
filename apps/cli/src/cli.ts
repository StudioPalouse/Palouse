#!/usr/bin/env node
import { openAsBlob } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { type App, type Call, connect, type Finding, plain, type Scan } from "./api.ts";
import { type Listed, listFiles } from "./files.ts";
import { addressOf, HOSTED, LOGIN_FILE, readLogin, saveLogin } from "./login.ts";
import { Problem } from "./problem.ts";
import { MAX_FILES, writeZip } from "./zip.ts";

const HELP = `Send code that isn't on GitHub to Palouse, to have it scanned.

  palouse login                      save a token from your account page
  palouse push --app <name or id>    send this folder and wait for the result
  palouse push --app <name or id> <folder>

  --url <address>   your own Palouse (default: ${HOSTED})
  --list            show every file that would be sent, and send nothing
  --yes             don't ask before sending

PALOUSE_TOKEN, PALOUSE_URL and PALOUSE_APP do the same as signing in, --url and --app.

It exits with 0 when the scan finished, 1 when the scan failed, and 2 when it didn't get that far.`;

const say = (line = "") => console.log(line);
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;
const size = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1_000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

async function ask(question: string, hidden = false) {
  if (!process.stdin.isTTY) return null;
  const quiet = new Writable({ write: (_chunk, _encoding, done) => done() });
  if (hidden) process.stdout.write(question);
  const lines = createInterface({ input: process.stdin, output: hidden ? quiet : process.stdout, terminal: true });
  try {
    return (await lines.question(hidden ? "" : question)).trim();
  } finally {
    lines.close();
    if (hidden) say();
  }
}
/** What was piped in, so that a password manager can hand over the token. */
async function piped() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text.trim();
}

async function login(url: string) {
  if (process.stdin.isTTY) say(`Make a token that can read and write on your account page at ${url}/account.`);
  const token = (await ask("Token: ", true)) ?? (await piped());
  if (!token) throw new Problem("There was no token.");
  await connect({ url, token })<App[]>("GET", "/apps");
  await saveLogin({ url, token });
  say(`Signed in to ${url}. The token is in ${LOGIN_FILE}, which only you can read.`);
}

async function findApp(call: Call, wanted: string): Promise<App> {
  const apps = await call<App[]>("GET", "/apps");
  const found = apps.filter((a) => a.id === wanted || a.name.toLowerCase() === wanted.toLowerCase());
  const [app] = found;
  if (!app) throw new Problem(`There's no app called "${plain(wanted)}". Add it in Palouse first.`);
  if (found.length > 1) {
    const ids = found.map((a) => `  ${a.id}`).join("\n");
    throw new Problem(`There's more than one app called "${plain(wanted)}". Use its id:\n${ids}`);
  }
  if (!app.canEdit) throw new Problem("Only the app's owner, a reviewer or an admin can scan it.");
  return app;
}

/** The folders and files at the top, with what's in each. */
function overview({ files }: Listed) {
  const tops = new Map<string, { files: number; bytes: number }>();
  for (const { path, bytes } of files) {
    const cut = path.indexOf("/");
    const top = cut < 0 ? path : path.slice(0, cut + 1);
    const sum = tops.get(top) ?? { files: 0, bytes: 0 };
    tops.set(top, { files: sum.files + 1, bytes: sum.bytes + bytes });
  }
  const rows = [...tops].sort((a, b) => b[1].bytes - a[1].bytes);
  const width = Math.min(40, Math.max(...rows.map(([top]) => top.length)));
  for (const [top, sum] of rows.slice(0, 30)) {
    say(
      `  ${plain(top).padEnd(width)}  ${size(sum.bytes).padStart(8)}${top.endsWith("/") ? `  ${plural(sum.files, "file")}` : ""}`,
    );
  }
  if (rows.length > 30) say(`  and ${rows.length - 30} more. See them all with --list.`);
}

async function wait(call: Call, id: string): Promise<Scan> {
  const STEPS: Record<string, string> = {
    preparing: "Getting a scanner ready",
    updating: "Updating the list of known flaws",
    reading: "Reading the code",
    checking: "Checking the code",
    reviewing: "Reviewing the results",
    saving: "Saving the results",
  };
  let last = "";
  let misses = 0;
  // Longer than any scan may take, with others ahead of it.
  for (const end = Date.now() + 2 * 3_600_000; Date.now() < end; await sleep(2_000)) {
    const scan = await call<Scan>("GET", `/scans/${id}`).catch((error) => {
      // One lost connection shouldn't end a script that waits for minutes.
      if (++misses > 5) throw error;
      return null;
    });
    if (!scan) continue;
    misses = 0;
    if (scan.status === "done" || scan.status === "failed") return scan;
    const now = scan.status === "queued" ? "Waiting for its turn" : (STEPS[scan.step ?? ""] ?? last);
    if (now && now !== last) say(`${now}...`);
    last = now;
  }
  throw new Problem("The scan is taking very long. Look at it in Palouse.");
}

async function push(
  folder: string,
  opts: { app?: string | undefined; url?: string | undefined; yes: boolean; list: boolean },
) {
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new Problem(`There's no folder ${folder}.`);
  const listed = await listFiles(folder);
  const { files, settings, left } = listed;
  if (opts.list) for (const { path } of files) say(plain(path));
  const total = `${plural(files.length, "file")}, ${size(files.reduce((sum, f) => sum + f.bytes, 0))}`;
  if (!files.length) throw new Problem("There's nothing to send. Everything here is empty or in .gitignore.");
  const about = () => {
    if (settings.length) say(`Not sent or opened, because they hold settings: ${settings.map(plain).join(", ")}`);
    say(`Also left out: ${["what's in .gitignore", ...left].join(", ")}`);
  };
  if (opts.list) {
    say();
    say(`${total}. Nothing was sent.`);
    return about();
  }
  if (files.length > MAX_FILES) throw new Problem("There are more than 50,000 files, which is too many to scan.");
  if (!opts.app) throw new Problem("Say which app this is, with --app and its name.");
  const login = await readLogin(opts.url);
  const call = connect(login);
  const app = await findApp(call, opts.app);

  say(`For ${plain(app.name)}, at ${login.url}: ${total}`);
  say();
  overview(listed);
  say();
  about();
  if (!opts.yes) {
    const answer = await ask("Send it? (y/N) ");
    if (answer === null) throw new Problem("Nobody is here to ask. Add --yes to send without asking.");
    if (!/^y(es)?$/i.test(answer)) throw new Problem("Nothing was sent.");
  }

  const box = await mkdtemp(join(tmpdir(), "palouse-push-"));
  let scan: Scan;
  try {
    const zip = join(box, "code.zip");
    const bytes = await writeZip(
      folder,
      files.map((f) => f.path),
      zip,
    );
    say(`Sending ${size(bytes)}...`);
    scan = await call<Scan>("POST", `/apps/${app.id}/source`, await openAsBlob(zip, { type: "application/zip" }));
  } finally {
    await rm(box, { recursive: true, force: true });
  }
  say(`SHA-256 ${scan.uploadHash}`);
  const done = await wait(call, scan.id);
  say();
  for (const note of done.notes) say(`Note: ${plain(note)}`);
  if (done.status === "failed") {
    say(`The scan failed. ${plain(done.error ?? "")}`);
    process.exitCode = 1;
  }
  const { findings } = await call<{ findings: Finding[] }>("GET", `/findings?appId=${app.id}&state=open`);
  if (!findings.length)
    return done.status === "done" ? say("The scan found nothing. A person still has to review the app.") : undefined;
  say(`${plural(findings.length, "open finding")}:`);
  for (const f of findings.slice(0, 50)) {
    say(`  ${f.severity.padEnd(8)}  ${plain(f.title)}  ${plain(f.path)}${f.line ? `:${f.line}` : ""}`);
  }
  if (findings.length > 50) say(`  and ${findings.length - 50} more`);
  say("Open the app in Palouse to see what to do about each.");
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      app: { type: "string", default: process.env.PALOUSE_APP },
      url: { type: "string" },
      yes: { type: "boolean", short: "y", default: false },
      list: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, folder = ".", ...more] = positionals;
  if (values.help || !command) say(HELP);
  else if (command === "login" && positionals.length === 1) {
    await login(addressOf(values.url ?? process.env.PALOUSE_URL ?? HOSTED));
  } else if (command === "push" && !more.length) await push(resolve(folder), values);
  else throw new Problem(`That isn't a command. Run palouse --help to see what there is.`);
} catch (error) {
  const known = error instanceof Problem || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
  console.error(known ? (error as Error).message : error);
  process.exitCode = 2;
}
