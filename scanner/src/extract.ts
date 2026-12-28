import { createReadStream } from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createGunzip } from "node:zlib";
import { unzip } from "./unzip.ts";

/**
 * Unpacks a .tar.gz from GitHub, or hands a .zip that someone uploaded to unzip.ts. Only ordinary files come out: links,
 * devices and anything that points outside the target are left behind.
 */
export type Limits = { files: number; fileBytes: number; totalBytes: number };
export type Extracted = {
  files: number;
  bytes: number;
  links: number;
  /** Every ordinary file the archive holds in this folder, so the server can tell if GitHub left some out. */
  seen: number;
  /** Files that were too large to scan. */
  skipped: string[];
  /** Settings files in an upload, which nobody opened. */
  left: string[];
};
export const LIMITS: Limits = { files: 50_000, fileBytes: 5_000_000, totalBytes: 500_000_000 };

/** Files a repository could use to tell a scanner to look away. */
const SCANNER_SETTINGS =
  /(^|\/)(\.semgrepignore|\.opengrepignore|\.gitleaks\.toml|\.gitleaksignore|\.trivyignore(\.ya?ml)?|trivy(-secret)?\.ya?ml|osv-scanner\.toml)$/i;

const text = (b: Buffer) => {
  const end = b.indexOf(0);
  return b.subarray(0, end < 0 ? b.length : end).toString("utf8");
};
function size(field: Buffer): number {
  // Sizes over 8GB use a binary form. Nothing that large is wanted.
  const value = Number.parseInt(text(field).trim() || "0", 8);
  if (field[0] === undefined || field[0] & 0x80 || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("The archive is damaged");
  }
  return value;
}
/** "path" from a pax header, whose records look like "27 path=some/file\n". */
function paxPath(body: Buffer): string | undefined {
  let path: string | undefined;
  for (let at = 0; at < body.length; ) {
    const space = body.indexOf(0x20, at);
    const length = Number.parseInt(body.subarray(at, space).toString(), 10);
    if (space < 0 || !(length > 0)) break;
    const record = body.subarray(space + 1, at + length - 1).toString("utf8");
    if (record.startsWith("path=")) path = record.slice(5);
    at += length;
  }
  return path;
}

/** A path inside the target, or null. The archive's own top folder is dropped, and so is anything outside `folder`. */
export function safePath(name: string, folder: string): string | null {
  if (name.includes("\0") || name.includes("\\") || name.startsWith("/")) return null;
  const parts = name.split("/").filter((p) => p && p !== ".");
  if (parts.includes("..") || parts.some((p) => p.length > 255) || parts.includes(".git")) return null;
  const path = parts.slice(1).join("/");
  if (!path || path.length > 1_000) return null;
  if (folder && !path.startsWith(`${folder}/`)) return null;
  return SCANNER_SETTINGS.test(path) ? null : path;
}

async function isZip(archive: string) {
  const file = await open(archive, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(2), 0, 2, 0);
    return bytesRead === 2 && buffer.toString("latin1") === "PK";
  } finally {
    await file.close();
  }
}

export async function extract(archive: string, target: string, folder = "", limits = LIMITS): Promise<Extracted> {
  if (await isZip(archive)) return unzip(archive, target, limits);
  const result: Extracted = { files: 0, bytes: 0, links: 0, seen: 0, skipped: [], left: [] };
  const source = createReadStream(archive).pipe(createGunzip());
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let buffer: Buffer = Buffer.alloc(0);
  let unpacked = 0;

  /** Next n bytes. With keep off they're counted and thrown away, so a huge entry never sits in memory. */
  async function take(n: number, keep = true): Promise<Buffer | null> {
    const kept: Buffer[] = [];
    let need = n;
    while (need > 0) {
      if (!buffer.length) {
        const next = await chunks.next().catch((error) => {
          // Node's own words, like "unexpected end of file", don't say what happened or what to do.
          if (!String(error?.code).startsWith("Z_")) throw error;
          throw new Error("GitHub's copy of the code didn't arrive whole. Scan again.");
        });
        if (next.done) {
          if (need === n) return null;
          throw new Error("GitHub's copy of the code didn't arrive whole. Scan again.");
        }
        buffer = next.value;
        unpacked += buffer.length;
        // Counts everything, including what's skipped, so a bomb stops early.
        if (unpacked > limits.totalBytes * 2) throw new Error("The archive is too large");
      }
      const part = buffer.subarray(0, need);
      if (keep) kept.push(part);
      buffer = buffer.subarray(part.length);
      need -= part.length;
    }
    return keep ? Buffer.concat(kept) : Buffer.alloc(0);
  }

  let longName: string | undefined;
  for (;;) {
    const header = await take(512);
    if (!header || header.every((b) => b === 0)) break;
    const bytes = size(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] ?? 0);
    const padding = (512 - (bytes % 512)) % 512;
    if (type === "x" || type === "g" || type === "L") {
      if (bytes > 1_000_000) throw new Error("The archive is damaged");
      const body = (await take(bytes)) ?? Buffer.alloc(0);
      await take(padding, false);
      if (type === "x") longName = paxPath(body) ?? longName;
      if (type === "L") longName = text(body);
      continue;
    }
    const prefix = text(header.subarray(345, 500));
    const short = text(header.subarray(0, 100));
    const name = longName ?? (prefix ? `${prefix}/${short}` : short);
    longName = undefined;
    const ordinary = type === "0" || type === "\0";
    const path = ordinary ? safePath(name, folder) : null;
    if (ordinary && (!folder || name.slice(name.indexOf("/") + 1).startsWith(`${folder}/`))) result.seen++;
    if (type === "1" || type === "2") result.links++;
    const fits = bytes <= limits.fileBytes;
    if (path && !fits) result.skipped.push(path);
    const body = await take(bytes, !!path && fits);
    await take(padding, false);
    if (!path || !fits) continue;
    if (++result.files > limits.files) throw new Error("The repo has too many files to scan");
    result.bytes += bytes;
    if (result.bytes > limits.totalBytes) throw new Error("The repo is too large to scan");
    const file = join(target, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, body ?? "", { mode: 0o444, flag: "w" });
  }
  source.destroy();
  if (!result.files) throw new Error(folder ? "There are no files in that folder" : "The repo has no files");
  return result;
}
