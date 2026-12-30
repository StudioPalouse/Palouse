import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Checks one address and gives back the answer, unread. */
export type Checker = (url: string, signal: AbortSignal) => Promise<unknown>;

const packages = fileURLToPath(new URL("../../../packages/", import.meta.url));
const MAX_ANSWER = 1_000_000;

/** What the process may do: read our own code and use the network. It can't write, start programs or read other files. */
const limits = (readable: string[]) => [
  "--permission",
  ...readable.map((path) => `--allow-fs-read=${path}`),
  // Older versions of Node don't limit the network, and don't know this.
  ...(process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : []),
  // The hosted server has 256MB for everything.
  "--max-old-space-size=64",
];
const OURS = ["keys", "safe-fetch", "url-check"].map((name) => `${packages}${name}/*`);

/**
 * Runs each check in a process of its own, because it reads websites that nobody here controls. It starts with no
 * settings at all, so there's no database login and no key in it to find.
 */
export const checkInProcess =
  (main = `${packages}url-check/src/main.ts`, ...readable: string[]): Checker =>
  (url, signal) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...limits(readable.length ? readable : OURS), main], {
        env: {},
        cwd: packages,
        stdio: ["pipe", "pipe", "ignore"],
        signal,
        killSignal: "SIGKILL",
      });
      const chunks: Buffer[] = [];
      let size = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_ANSWER) child.kill("SIGKILL");
        else chunks.push(chunk);
      });
      child.on("error", reject);
      // It may have stopped before it read this. How it ended says so.
      child.stdin.on("error", () => {});
      child.on("close", (code) => {
        if (code !== 0) return reject(new Error(`The check stopped with code ${code}`));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end(JSON.stringify({ url }));
    });
