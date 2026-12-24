import { claimScan, failScan, finishScan, type ScanJob } from "@palouse/core";
import type { Db } from "@palouse/db";
import { type GitHub, GitHubError } from "@palouse/ingest";
import { readScan } from "@palouse/sarif";
import { logError } from "./log.ts";
import { ScanError, type Scanner } from "./scanner.ts";

/** Shorter than the lease in packages/core, so a scan is never run twice at once. */
const MAX_TIME = 20 * 60_000;

/** Runs waiting scans, one at a time, inside the server. */
export function createWorker(deps: { db: Db; github: GitHub; scanner: Scanner }) {
  const { db, github, scanner } = deps;
  let running: Promise<void> | null = null;
  let stopped = false;

  async function run(job: ScanJob) {
    const signal = AbortSignal.timeout(MAX_TIME);
    try {
      const { commit, body } = await github.archive(job, job.installationId, signal);
      const raw = await scanner({ id: job.id, archive: body, folder: job.folder, signal }).finally(() =>
        body.locked ? undefined : body.cancel(),
      );
      await finishScan(db, job, commit, readScan(raw));
    } catch (error) {
      const known = error instanceof ScanError || error instanceof GitHubError;
      if (!known) logError("scan", error);
      const message = known
        ? error.message
        : signal.aborted
          ? "The scan took too long. Try again, or link a smaller folder."
          : "The scan stopped before it finished. Try again.";
      await failScan(db, job, message);
    }
  }
  async function drain() {
    while (!stopped) {
      const job = await claimScan(db);
      if (!job) return;
      await run(job);
    }
  }
  /** Starts on whatever is waiting. Call it when a scan is added. */
  function wake() {
    if (stopped) return;
    running ??= drain()
      .catch((error) => logError("scan-queue", error))
      .finally(() => {
        running = null;
      });
  }
  return {
    wake,
    /** Resolves when there's nothing left to do. */
    idle: async () => {
      while (running) await running;
    },
    start() {
      wake();
      // Picks up scans left behind by a server that stopped.
      setInterval(wake, 60_000).unref();
    },
    /** Takes no more scans, and waits for the one that's running. */
    async stop() {
      stopped = true;
      await running;
    },
  };
}
