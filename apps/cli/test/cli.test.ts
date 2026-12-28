import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { extract } from "../../../scanner/src/extract.ts";
import { holdsSettings as theirs } from "../../../scanner/src/unzip.ts";
import { holdsSettings } from "../src/files.ts";

/** What people install, not the TypeScript it's made from. */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const windows = process.platform === "win32";
const TOKEN = "plt_test";
const APPS = [
  { id: "a1", name: "Invoice matcher", canEdit: true },
  { id: "a2", name: "Twice", canEdit: true },
  { id: "a3", name: "twice", canEdit: true },
  { id: "a4", name: "Someone else's", canEdit: false },
];
let received: { auth: string | undefined; path: string; body: Buffer }[] = [];
let result: object;
let polls = 0;
/** Stands in for Palouse. */
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const path = (req.url ?? "").replace("/api/v1", "");
  received.push({ auth: req.headers.authorization, path, body: Buffer.concat(chunks) });
  const send = (status: number, body: object) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "No" });
  if (path === "/apps") return send(200, APPS);
  if (path === "/apps/a1/source") {
    const uploadHash = createHash("sha256").update(Buffer.concat(chunks)).digest("hex");
    return send(202, { id: "s1", status: "queued", step: null, error: null, notes: [], uploadHash });
  }
  if (path === "/scans/s1") return send(200, polls++ ? result : { status: "running", step: "checking", notes: [] });
  if (path.startsWith("/findings?appId=a1&state=open")) {
    const finding = { severity: "high", title: "Leaked \x1b[31mkey", path: "src/a.ts", line: 3 };
    return send(200, { findings: [finding] });
  }
  send(404, { error: "Not found" });
});

let url = "";
let home = "";
let folder = "";
const boxes: string[] = [];
const box = async () => {
  const made = await mkdtemp(join(tmpdir(), "palouse-cli-test-"));
  boxes.push(made);
  return made;
};
beforeAll(async () => {
  execFileSync(process.execPath, ["build.ts"], { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "ignore" });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await Promise.all(boxes.map((b) => rm(b, { recursive: true, force: true })));
});
beforeEach(async () => {
  received = [];
  polls = 0;
  result = { id: "s1", status: "done", step: null, error: null, notes: ["There's no lockfile."] };
  home = await box();
  folder = await box();
  await put({
    ".gitignore": "dist/\n.env\n*.log\n",
    "package.json": "{}",
    "src/a.ts": "one",
    "src/ünï.ts": "two",
    "src/empty.ts": "",
    "dist/out.js": "built",
    "debug.log": "log",
    ".env": "SECRET=in-the-env-file",
    "api/.env.local": "SECRET=in-the-other-one",
    ".env.example": "SECRET=",
    "node_modules/x/index.js": "not ours",
  });
});
const put = async (files: Record<string, string>, into = folder) => {
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(into, path)), { recursive: true });
    await writeFile(join(into, path), body);
  }
};
const SENT = [".env.example", ".gitignore", "package.json", "src/a.ts", "src/empty.ts", "src/ünï.ts"];

function palouse(args: string[], { env = {}, input = "" }: { env?: Record<string, string>; input?: string } = {}) {
  const { PALOUSE_TOKEN: _, PALOUSE_URL: __, PALOUSE_APP: ___, ...rest } = process.env;
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: folder,
    env: { ...rest, XDG_CONFIG_HOME: home, APPDATA: home, ...env },
  });
  child.stdin.end(input);
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  return new Promise<{ code: number | null; output: string }>((done) =>
    child.on("close", (code) => done({ code, output })),
  );
}
const signedIn = () => ({ env: { PALOUSE_TOKEN: TOKEN, PALOUSE_URL: url } });
const push = (...args: string[]) => palouse(["push", "--app", "invoice matcher", "--yes", ...args], signedIn());
const upload = () => received.find((r) => r.path.endsWith("/source"))?.body;
/** Unpacks what was sent the way the scanner does. */
async function sent() {
  const into = await box();
  await writeFile(join(into, "in"), upload() ?? "");
  const { left } = await extract(join(into, "in"), join(into, "out"));
  const files = readdirSync(join(into, "out"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  return {
    left,
    read: (path: string) => readFile(join(into, "out", path), "utf8"),
    files: files
      .map((f) =>
        join(f.parentPath, f.name)
          .slice(join(into, "out").length + 1)
          .replaceAll("\\", "/"),
      )
      .sort(),
  };
}

describe("palouse push", () => {
  it("sends what .gitignore allows, says what it left out, and lists what's open", async () => {
    const { code, output } = await push();
    expect(output).toContain("For Invoice matcher");
    expect(output).toContain("6 files");
    expect(output).toMatch(/hold settings: \.env, api\/\.env\.local/);
    expect(output).toMatch(/Also left out: what's in \.gitignore, node_modules/);
    expect(output).toContain("Note: There's no lockfile.");
    expect(output).toMatch(/high +Leaked {2}\[31mkey {2}src\/a\.ts:3/);
    expect(output).not.toContain("\x1b");
    expect(code).toBe(0);
    const { files, left, read } = await sent();
    expect(files).toEqual(SENT);
    expect(left).toEqual([]);
    expect(await read("src/ünï.ts")).toBe("two");
    expect(upload()?.includes("in-the-env-file")).toBe(false);
    expect(output).not.toContain("in-the-");
    expect(output).toContain(
      createHash("sha256")
        .update(upload() ?? "")
        .digest("hex"),
    );
  });

  it("reads a git repo the same way, and doesn't touch it", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe" });
    git("init", "-q");
    git("add", "src/a.ts");
    await put({ "src/deleted.ts": "x" });
    git("add", "src/deleted.ts");
    await rm(join(folder, "src/deleted.ts"));
    const before = await readdir(join(folder, ".git"));
    expect((await push()).code).toBe(0);
    expect((await sent()).files).toEqual(SENT);
    expect(await readdir(join(folder, ".git"))).toEqual(before);
    // A folder inside it, and one that it ignores.
    received = [];
    await push(join(folder, "src"));
    expect((await sent()).files).toEqual(["a.ts", "empty.ts", "ünï.ts"]);
    received = [];
    await push(join(folder, "dist"));
    expect((await sent()).files).toEqual(["out.js"]);
  });

  it("makes the same zip from the same code", async () => {
    await push();
    const first = upload();
    received = [];
    await push();
    expect(first && upload()?.equals(first)).toBe(true);
  });

  it.skipIf(windows)("doesn't follow links", async () => {
    await symlink("/etc/passwd", join(folder, "passwd"));
    await symlink("/etc", join(folder, "etc"));
    expect((await push()).output).toContain("2 links to other files");
    expect((await sent()).files).toEqual(SENT);
  });

  it("sends nothing before someone agrees", async () => {
    const { code, output } = await palouse(["push", "--app", "a1"], signedIn());
    expect([code, upload()]).toEqual([2, undefined]);
    expect(output).toMatch(/src\/ .*3 files[\s\S]*Add --yes/);
    const listed = await palouse(["push", "--list"]);
    expect(listed.output.split("\n").slice(0, 6)).toEqual(SENT);
    expect(listed.output).toContain("Nothing was sent");
    expect(received.map((r) => r.path)).toEqual(["/apps"]);
  });

  it("exits with 1 when the scan failed, and 2 when it never started", async () => {
    result = { id: "s1", status: "failed", step: null, error: "The zip is damaged.", notes: [] };
    expect(await push()).toMatchObject({
      code: 1,
      output: expect.stringContaining("The scan failed. The zip is damaged."),
    });
    for (const [args, why] of [
      [["push", "--app", "Nope"], "no app called"],
      [["push", "--app", "Twice"], "more than one app"],
      [["push", "--app", "Someone else's"], "Only the app's owner"],
      [["push"], "Say which app"],
      [["push", "--app", "a1", "nowhere"], "no folder"],
      [["pull"], "isn't a command"],
      [["push", "--nope"], "--nope"],
    ] as const) {
      expect(await palouse([...args], signedIn()), why).toMatchObject({
        code: 2,
        output: expect.stringContaining(why),
      });
    }
  });

  it("leaves nothing in the temporary folder", async () => {
    const tmp = await box();
    await palouse(["push", "--app", "a1", "--yes"], { env: { ...signedIn().env, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
    expect(upload()).toBeDefined();
    expect(await readdir(tmp)).toEqual([]);
  });
});

describe("signing in", () => {
  const file = () => join(home, "palouse", "login.json");
  it("saves a token that works, for this person only", async () => {
    expect((await palouse(["login", "--url", url], { input: "wrong\n" })).output).toContain(
      "doesn't accept this token",
    );
    expect(existsSync(file())).toBe(false);
    const { code, output } = await palouse(["login", "--url", url], { input: `${TOKEN}\n` });
    expect([code, output.includes(TOKEN)]).toEqual([0, false]);
    if (!windows) expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect((await palouse(["push", "--app", "a1", "--yes"])).code).toBe(0);
  });

  it("never sends the token anywhere else", async () => {
    await palouse(["login", "--url", url], { input: TOKEN });
    received = [];
    const other = await palouse(["push", "--app", "a1", "--yes", "--url", url.replace("127.0.0.1", "localhost")]);
    expect(other).toMatchObject({ code: 2, output: expect.stringContaining("You're signed in to") });
    const plain = await palouse(["login", "--url", "http://palouse.example"], { input: TOKEN });
    expect(plain).toMatchObject({ code: 2, output: expect.stringContaining("https") });
    expect(received).toEqual([]);
  });

  it.skipIf(windows)("doesn't use a token that others can read", async () => {
    await palouse(["login", "--url", url], { input: TOKEN });
    await chmod(file(), 0o644);
    expect((await palouse(["push", "--app", "a1", "--yes"])).output).toContain("chmod 600");
  });
});

it("agrees with the scanner about which files hold settings", () => {
  for (const [path, yes] of [
    [".env", true],
    ["a/.env.production", true],
    [".ENV", true],
    [".env.example", false],
    ["env.ts", false],
    ["src/.envrc", false],
  ] as const) {
    expect([holdsSettings(path), theirs(path)], path).toEqual([yes, yes]);
  }
});
