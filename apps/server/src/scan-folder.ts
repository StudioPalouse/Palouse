import { randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { access, open, readdir, rename, rm, writeFile } from "node:fs/promises";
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
  /** Clears out what an earlier server left behind, such as code or a result nobody is waiting for. Scans run one at a time. */
  const sweep = async () => {
    for (const dir of ["in", "out"]) {
      const names = await readdir(join(root, dir)).catch(() => []);
      await Promise.all(names.map((name) => rm(join(root, dir, name), { force: true })));
    }
  };
  const swept = sweep();
  return async ({ archive, folder, settings, signal, onStep }) => {
    await swept;
    await sweep();
    // New for every try, so an old result can't be taken for this one.
    const id = randomUUID();
    const input = (name: string) => join(root, "in", `${id}${name}`);
    const output = join(root, "out", `${id}.json`);
    const there = (path: string) =>
      access(path).then(
        () => true,
        () => false,
      );
    try {
      onStep("reading");
      await pipeline(Readable.from(capped(await archive())), createWriteStream(input(".tar.gz")), { signal });
      // Written under another name first, so the scanner never sees half a job.
      await writeFile(input(".new"), JSON.stringify({ ...settings, folder }));
      await rename(input(".new"), input(".json"));
      onStep("checking");
      const deadline = Date.now() + opts.startWithin;
      while (!(await there(output))) {
        if (Date.now() > deadline && (await there(input(".json")))) {
          throw new ScanError("The scanner isn't running. Check that its container is up, then try again.");
        }
        await sleep(opts.every, undefined, { signal });
      }
      // The scanner read hostile code, so what it left here may not be an ordinary file.
      const file = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => {
        throw new ScanError("The scanner's results couldn't be read");
      });
      try {
        const info = await file.stat();
        if (!info.isFile()) throw new ScanError("The scanner's results couldn't be read");
        if (info.size > MAX_RESULT) throw new ScanError("The scanner found more than Palouse can read");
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
