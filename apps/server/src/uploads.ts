import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AppError } from "@palouse/core";
import { MAX_ARCHIVE } from "./scanner.ts";

/** Each can be 200 MB, so this is what the disk has to have room for. */
const MOST = 5;
/** Longer than a slow connection needs for the largest upload. */
export const UPLOAD_TIME = 15 * 60_000;

/**
 * Keeps an uploaded zip on disk until its scan has read it, and no longer. It goes straight from the network to a
 * file, because the hosted server has 512 MB of memory. A server that restarts forgets what it held.
 */
export function createUploads(dir: string) {
  const held = new Map<string, string>();
  let arriving = 0;
  const ready = (async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // What an earlier server left behind.
    await Promise.all((await readdir(dir)).map((name) => rm(join(dir, name), { recursive: true, force: true })));
  })();
  // Whoever uploads first finds out. Nobody else has to.
  ready.catch(() => {});

  return {
    /** Whether something is on its way in. */
    busy: () => arriving > 0,
    /** Saves an upload, then passes on the hash of exactly what was saved. If that fails, the file goes. */
    async receive<T>(
      body: ReadableStream<Uint8Array> | null,
      length: number | null,
      then: (upload: { id: string; uploadHash: string }) => Promise<T>,
    ): Promise<T> {
      const tooLarge = new AppError(413, "The zip is over 200 MB, which is too large to scan");
      if (!body) throw new AppError(400, "Send the zip as the body of the request");
      if (length !== null && length > MAX_ARCHIVE) throw tooLarge;
      if (held.size + arriving >= MOST) throw new AppError(503, "Too much is waiting to be scanned. Try again soon.");
      arriving++;
      const id = randomUUID();
      const path = join(dir, `${id}.zip`);
      try {
        await ready;
        const hash = createHash("sha256");
        let bytes = 0;
        let start = Buffer.alloc(0);
        await pipeline(
          Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>),
          async function* (source: AsyncIterable<Uint8Array>) {
            for await (const chunk of source) {
              bytes += chunk.length;
              if (bytes > MAX_ARCHIVE) throw tooLarge;
              if (start.length < 4) start = Buffer.concat([start, chunk.subarray(0, 4)]);
              hash.update(chunk);
              yield chunk;
            }
          },
          createWriteStream(path, { flags: "wx", mode: 0o600 }),
          { signal: AbortSignal.timeout(UPLOAD_TIME) },
        );
        if (start.toString("latin1", 0, 4) !== "PK\x03\x04")
          throw new AppError(400, "Choose a zip file with code in it");
        // Before anyone can see the scan, because a worker may take it at once.
        held.set(id, path);
        return await then({ id, uploadHash: hash.digest("hex") });
      } catch (error) {
        held.delete(id);
        await rm(path, { force: true });
        throw error;
      } finally {
        arriving--;
      }
    },
    /** The code for this scan, or null when this server doesn't have it. */
    read(scanId: string) {
      const path = held.get(scanId);
      return path ? createReadStream(path) : null;
    },
    async drop(scanId: string) {
      const path = held.get(scanId);
      held.delete(scanId);
      if (path) await rm(path, { force: true });
    },
  };
}
export type Uploads = ReturnType<typeof createUploads>;
