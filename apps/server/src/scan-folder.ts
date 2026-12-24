import { createWriteStream } from "node:fs";
import { access, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { capped, MAX_RESULT, ScanError, type Scanner } from "./scanner.ts";

/**
 * Self-hosted: hands code to the scanner container through a folder both can see, because that
 * container has no network. See scanner/src/watch.ts for the other side.
 */
export function folderScanner(root: string, opts = { startWithin: 120_000, every: 500 }): Scanner {
  return async ({ id, archive, folder, signal }) => {
    const input = (name: string) => join(root, "in", `${id}${name}`);
    const output = join(root, "out", `${id}.json`);
    const there = (path: string) =>
      access(path).then(
        () => true,
        () => false,
      );
    try {
      await pipeline(Readable.from(capped(archive)), createWriteStream(input(".tar.gz")), { signal });
      // Written under another name first, so the scanner never sees half a job.
      await writeFile(input(".new"), JSON.stringify({ folder }));
      await rename(input(".new"), input(".json"));
      const deadline = Date.now() + opts.startWithin;
      while (!(await there(output))) {
        if (Date.now() > deadline && (await there(input(".json")))) {
          throw new ScanError("The scanner isn't running. Check that its container is up, then try again.");
        }
        await sleep(opts.every, undefined, { signal });
      }
      const file = await open(output, "r");
      try {
        if ((await file.stat()).size > MAX_RESULT) throw new ScanError("The scanner found more than Palouse can read");
        return JSON.parse(await file.readFile("utf8"));
      } finally {
        await file.close();
      }
    } finally {
      // The code is only kept while it's being scanned.
      await Promise.all(
        [input(".tar.gz"), input(".new"), input(".json"), input(".taken"), output].map((f) => rm(f, { force: true })),
      );
    }
  };
}
