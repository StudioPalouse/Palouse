import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { crc32, deflateRaw } from "node:zlib";
import { Problem } from "./problem.ts";

/** The same as the server allows. */
export const MAX_ZIP = 200_000_000;
export const MAX_FILES = 50_000;
const pack = promisify(deflateRaw);

/** Writes an ordinary zip. It holds no times or owners, so the same code always gives the same file and hash. */
export async function writeZip(folder: string, paths: string[], to: string): Promise<number> {
  const out = await open(to, "wx", 0o600);
  try {
    const list: Buffer[] = [];
    let at = 0;
    for (const path of paths) {
      const body = await readFile(join(folder, path));
      const packed = await pack(body);
      const name = Buffer.from(path);
      if (at + packed.length + name.length > MAX_ZIP) {
        throw new Problem("The code is over 200 MB, which is too large to scan. Push only the app's own folder.");
      }
      const about = Buffer.alloc(26);
      about.writeUInt16LE(20, 0);
      // The name is UTF-8.
      about.writeUInt16LE(0x0800, 2);
      about.writeUInt16LE(8, 4);
      // January 1st, 1980, where a zip's calendar starts.
      about.writeUInt16LE(0x21, 8);
      about.writeUInt32LE(crc32(body), 10);
      about.writeUInt32LE(packed.length, 14);
      about.writeUInt32LE(body.length, 18);
      about.writeUInt16LE(name.length, 22);
      const rest = Buffer.alloc(14);
      // An ordinary file that its owner can write.
      rest.writeUInt32LE((0o100644 << 16) >>> 0, 6);
      rest.writeUInt32LE(at, 10);
      list.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), about, rest, name);
      const entry = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), about, name, packed]);
      await out.write(entry);
      at += entry.length;
    }
    const listed = Buffer.concat(list);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(paths.length, 8);
    end.writeUInt16LE(paths.length, 10);
    end.writeUInt32LE(listed.length, 12);
    end.writeUInt32LE(at, 16);
    await out.write(Buffer.concat([listed, end]));
    return at + listed.length + end.length;
  } finally {
    await out.close();
  }
}
