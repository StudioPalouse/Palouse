import { spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chown, lstat, mkdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Hosted: the outside of one scan machine. It takes one archive from the
 * Palouse server, runs the scan in lockdown, sends the result back and exits.
 * Anything that isn't fully isolated is refused before code arrives.
 */
const KEY_HASH = Buffer.from(process.env.SCAN_KEY_SHA256 ?? "", "hex");
const MAX_ARCHIVE = 200_000_000;
/** Matches what the Palouse server accepts. */
const MAX_RESULT = 10_000_000;
const LIFETIME = 12 * 60_000;
setTimeout(() => process.exit(1), LIFETIME);

const reaches = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, timeout: 2_000 });
    const end = (open: boolean) => () => {
      socket.destroy();
      resolve(open);
    };
    socket.on("connect", end(true)).on("timeout", end(false)).on("error", end(false));
  });
const run = (args: string[]) =>
  new Promise<number>((resolve) => {
    const child = spawn("/scanner/lockdown.sh", args, { env: { PATH: process.env.PATH ?? "" }, stdio: "inherit" });
    const timer = setTimeout(() => child.kill("SIGKILL"), 10 * 60_000);
    child
      .on("error", () => resolve(-1))
      .on("close", (code) => {
        clearTimeout(timer);
        resolve(code ?? -1);
      });
  });

// Both layers, checked on this very machine and not assumed.
const [ipv4, ipv6, locked] = await Promise.all([
  reaches("1.1.1.1", 443),
  reaches("2606:4700:4700::1111", 443),
  run(["node", "/scanner/isolated.ts"]),
]);
const problem =
  ipv4 || ipv6 ? "The network policy isn't blocking this machine" : locked ? "The lockdown didn't hold" : null;
if (problem) console.error(problem);

function allowed(req: IncomingMessage) {
  const given = createHash("sha256")
    .update(req.headers.authorization?.replace("Bearer ", "") ?? "")
    .digest();
  return KEY_HASH.length === given.length && timingSafeEqual(KEY_HASH, given);
}
let used = false;
// The settings come in a header, and an organization's policies can name many packages.
const server = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
  const fail = (status: number, error: string) =>
    res.writeHead(status, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ error }));
  if (!allowed(req)) return fail(401, "Wrong key");
  if (problem) return fail(503, problem);
  if (req.method === "GET") {
    // Says how old the vulnerability data is, so the server can have it refreshed first.
    const dataAt = await readFile("/data/updated.json", "utf8").then(
      (s) => JSON.parse(s).at as string,
      () => null,
    );
    return res
      .writeHead(200, { "content-type": "application/json", connection: "close" })
      .end(JSON.stringify({ dataAt }));
  }
  if (used) return fail(409, "This machine has already been used");
  used = true;
  try {
    const folder = decodeURIComponent(String(req.headers["x-folder"] ?? ""));
    let bytes = 0;
    const cap = new Transform({
      transform(chunk, _, next) {
        bytes += chunk.length;
        next(bytes > MAX_ARCHIVE ? new Error("The repo is too large to scan") : null, chunk);
      },
    });
    await mkdir("/work/result", { recursive: true });
    await pipeline(req, cap, createWriteStream("/work/source.tar.gz"));
    await chown("/work", 65534, 65534);
    await chown("/work/result", 65534, 65534);
    const settings = Buffer.from(String(req.headers["x-settings"] ?? ""), "base64url").toString("utf8");
    await run(["node", "/scanner/job.ts", "/work/source.tar.gz", "/work/result/result.json", folder, settings]);
    const result = await lstat("/work/result/result.json");
    if (!result.isFile() || result.size > MAX_RESULT) throw new Error("The result couldn't be read");
    res.writeHead(200, { "content-type": "application/json", "content-length": result.size });
    await pipeline(createReadStream("/work/result/result.json"), res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) fail(500, "The scan stopped before it finished");
    else res.destroy();
  }
  // Fly destroys the machine once this exits.
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000);
});
server.requestTimeout = LIFETIME;
server.listen(8080, "::", () => console.log(problem ?? "Isolated and ready"));
