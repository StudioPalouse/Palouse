import { mkdir, open, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { type Extracted, type Limits, safePath } from "./extract.ts";

/**
 * Unpacks a .zip that someone uploaded, with the same limits as code from GitHub. A zip lists its files at the end,
 * so everything is checked before anything is unpacked. A file it can't read stops the scan: leaving one out in
 * silence would look like there was nothing wrong with it.
 */
const DAMAGED = "The zip is damaged. Make it again, then upload it.";
const OTHER_KIND = "Palouse can't read this kind of zip. Make an ordinary one, without a password.";
/** Room for 50,000 files with long names. */
const MAX_LIST = 32_000_000;
/** What macOS adds for itself. */
const NOT_CODE = /^__MACOSX\/|(^|\/)\.DS_Store$/;
/** Settings with real values in them. Only their names are reported. Examples are meant to be shared. */
export const SETTINGS = /(^|\/)\.env(\.[^/]+)?$/i;
const EXAMPLE = /\.(example|sample|template|dist|defaults?|schema)$/i;
export const holdsSettings = (path: string) => SETTINGS.test(path) && !EXAMPLE.test(path);

type Entry = { name: string; method: number; crc: number; packed: number; bytes: number; at: number };

export async function unzip(archive: string, target: string, limits: Limits): Promise<Extracted> {
  const file = await open(archive, "r");
  try {
    const { size } = await file.stat();
    const read = async (at: number, length: number) => {
      if (at < 0 || length < 0 || at + length > size) throw new Error(DAMAGED);
      const into = Buffer.alloc(length);
      const { bytesRead } = await file.read(into, 0, length, at);
      if (bytesRead !== length) throw new Error(DAMAGED);
      return into;
    };

    // The end record is last, except for a comment of up to 64 KB.
    const tail = await read(Math.max(0, size - 65_557), Math.min(size, 65_557));
    const end = tail.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
    if (end < 0 || end + 22 > tail.length) throw new Error(DAMAGED);
    const [count, listBytes, listAt] = [
      tail.readUInt16LE(end + 10),
      tail.readUInt32LE(end + 12),
      tail.readUInt32LE(end + 16),
    ];
    // How a zip says that it needs the format for very large ones.
    if (count === 0xffff) throw new Error("The code has too many files to scan");
    if (listAt === 0xffffffff || tail.readUInt16LE(end + 4) !== 0) throw new Error(OTHER_KIND);
    if (listBytes > MAX_LIST) throw new Error("The code has too many files to scan");
    const list = await read(listAt, listBytes);

    const result: Extracted = { files: 0, bytes: 0, links: 0, seen: 0, skipped: [], left: [] };
    const entries: Entry[] = [];
    let at = 0;
    for (let n = 0; n < count; n++) {
      if (at + 46 > list.length || list.readUInt32LE(at) !== 0x02014b50) throw new Error(DAMAGED);
      const [nameBytes, extra, comment] = [
        list.readUInt16LE(at + 28),
        list.readUInt16LE(at + 30),
        list.readUInt16LE(at + 32),
      ];
      if (at + 46 + nameBytes > list.length) throw new Error(DAMAGED);
      // Windows tools have written folders with a backslash.
      const name = list.toString("utf8", at + 46, at + 46 + nameBytes).replaceAll("\\", "/");
      const mode = list.readUInt32LE(at + 38) >>> 16;
      const entry = {
        name,
        method: list.readUInt16LE(at + 10),
        crc: list.readUInt32LE(at + 16),
        packed: list.readUInt32LE(at + 20),
        bytes: list.readUInt32LE(at + 24),
        at: list.readUInt32LE(at + 42),
      };
      const locked = list.readUInt16LE(at + 8) & 1;
      at += 46 + nameBytes + extra + comment;
      if (name.endsWith("/") || NOT_CODE.test(name)) continue;
      // Links, devices and pipes. A zip made on Windows says nothing here.
      const kind = mode & 0o170000;
      if (kind !== 0 && kind !== 0o100000) {
        result.links++;
        continue;
      }
      if (locked || (entry.method !== 0 && entry.method !== 8)) throw new Error(OTHER_KIND);
      if ([entry.packed, entry.bytes, entry.at].includes(0xffffffff)) throw new Error(OTHER_KIND);
      entries.push(entry);
    }

    // Many tools put everything in one folder. Without it, paths are the same as in the project.
    const top = entries[0]?.name.split("/")[0];
    const wrapped = entries.every((e) => e.name.includes("/") && e.name.split("/")[0] === top);
    const wanted = new Map<string, Entry>();
    for (const entry of entries) {
      const parts = entry.name.split("/");
      if (
        entry.name.startsWith("/") ||
        entry.name.includes("\0") ||
        parts.includes("..") ||
        /^[a-z]:/i.test(entry.name)
      ) {
        throw new Error("The zip holds a file that would land outside its own folder, so nothing was unpacked");
      }
      result.seen++;
      const path = safePath(wrapped ? entry.name : `top/${entry.name}`, "");
      if (!path) continue;
      if (holdsSettings(path)) {
        result.left.push(path);
        continue;
      }
      if (wanted.has(path)) throw new Error(DAMAGED);
      if (entry.bytes > limits.fileBytes) {
        result.skipped.push(path);
        continue;
      }
      // What deflate adds to a file that can't be made smaller is far less than this.
      if (entry.packed > entry.bytes + 65_536) throw new Error(DAMAGED);
      wanted.set(path, entry);
      result.bytes += entry.bytes;
      if (wanted.size > limits.files) throw new Error("The code has too many files to scan");
      if (result.bytes > limits.totalBytes) throw new Error("The code is too large to scan");
    }

    for (const [path, entry] of wanted) {
      const header = await read(entry.at, 30);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error(DAMAGED);
      const packed = await read(entry.at + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.packed);
      let body = packed;
      if (entry.method === 8) {
        try {
          // Stops at the size the list promised, so a bomb can't unpack to more.
          body = inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.bytes) });
        } catch {
          throw new Error(DAMAGED);
        }
      }
      if (body.length !== entry.bytes || crc32(body) !== entry.crc) throw new Error(DAMAGED);
      const to = join(target, path);
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, body, { mode: 0o444, flag: "wx" });
      result.files++;
    }
    if (!result.files) throw new Error("There's no code in the zip");
    return result;
  } finally {
    await file.close();
  }
}
