import { claimScan, failScan, finishScan, releaseScan, type ScanJob } from "@palouse/core";
import type { Db } from "@palouse/db";
import { readUrlCheck } from "@palouse/sarif";
import type { Checker } from "./check-process.ts";
import { logError } from "./log.ts";
import { createQueue } from "./queue.ts";

/** Much shorter than the lease in packages/core, so a check is never run twice at once. */
const MAX_TIME = 3 * 60_000;

/** Runs waiting checks of live addresses. They have a queue of their own, so they don't wait for long scans. */
export function createCheckWorker({ db, check, maxTime = MAX_TIME }: { db: Db; check: Checker; maxTime?: number }) {
  async function run(job: ScanJob, stopping: AbortSignal) {
    const signal = AbortSignal.any([stopping, AbortSignal.timeout(maxTime)]);
    try {
      signal.throwIfAborted();
      const report = readUrlCheck(await check(job.url ?? "", signal));
      await finishScan(db, job, { commit: null, files: 0 }, report);
    } catch (error) {
      if (stopping.aborted) return releaseScan(db, job);
      if (!signal.aborted) logError("url-check", error);
      await failScan(
        db,
        job,
        signal.aborted
          ? "The check took too long, so it wasn't finished. Try again when the app answers faster."
          : "The check stopped before it finished. Try again.",
      );
    }
  }
  return createQueue({ name: "url-check-queue", claim: () => claimScan(db, "url"), run });
}
