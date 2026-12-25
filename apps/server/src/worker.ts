import { claimScan, failScan, finishScan, releaseScan, type ScanJob, setScanStep } from "@palouse/core";
import type { Db } from "@palouse/db";
import { type GitHub, GitHubError } from "@palouse/ingest";
import { readScan } from "@palouse/sarif";
import type { ScanStep } from "@palouse/schemas";
import { logError } from "./log.ts";
import { ScanError, type Scanner } from "./scanner.ts";

/** Shorter than the lease in packages/core, so a scan is never run twice at once. */
const MAX_TIME = 20 * 60_000;

/** Runs waiting scans, one at a time, inside the server. */
export function createWorker(deps: { db: Db; github: GitHub; scanner: Scanner }) {
  const { db, github, scanner } = deps;
  let running: Promise<void> | null = null;
  const stopping = new AbortController();

  async function run(job: ScanJob) {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(MAX_TIME)]);
    let body: ReadableStream<Uint8Array> | undefined;
    // One after another, so a slow one can't overwrite the next. Not knowing the step never stops a scan.
    let told = Promise.resolve();
    const onStep = (step: ScanStep) => {
      told = told.then(() => setScanStep(db, job, step)).catch((error) => logError("scan-step", error));
    };
    try {
      const { download, ...code } = await github.archive(job, job.installationId, signal);
      // The server may have been told to stop while GitHub was answering.
      signal.throwIfAborted();
      const archive = async () => {
        body = await download();
        return body;
      };
      const raw = await scanner({ archive, folder: job.folder, signal, onStep }).finally(() =>
        body?.locked ? undefined : body?.cancel(),
      );
      onStep("saving");
      await told;
      await finishScan(db, job, code, readScan(raw));
    } catch (error) {
      if (stopping.signal.aborted) return releaseScan(db, job);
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
    while (!stopping.signal.aborted) {
      const job = await claimScan(db);
      if (!job) return;
      await run(job);
    }
  }
  /** Starts on whatever is waiting. Call it when a scan is added. */
  function wake() {
    if (stopping.signal.aborted) return;
    running ??= drain()
      .catch((error) => logError("scan-queue", error))
      .finally(() => {
        running = null;
      });
  }
  return {
    wake,
    busy: () => running !== null,
    /** Resolves when there's nothing left to do. */
    idle: async () => {
      while (running) await running;
    },
    start() {
      wake();
      // Picks up scans left behind by a server that stopped.
      setInterval(wake, 60_000).unref();
    },
    /** Gives up the scan that's running, so the next server can start it again. */
    async stop() {
      stopping.abort();
      await running;
    },
  };
}
