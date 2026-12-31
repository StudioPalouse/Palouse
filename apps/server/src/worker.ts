import { Readable } from "node:stream";
import {
  claimScan,
  failScan,
  finishScan,
  releaseScan,
  reviewedBefore,
  type ScanJob,
  saveCommit,
  setScanStep,
} from "@palouse/core";
import type { Db } from "@palouse/db";
import { type GitHub, GitHubError } from "@palouse/ingest";
import { type Ask, ReviewError, review, withoutReview } from "@palouse/review";
import { readScan, type ScanReport } from "@palouse/sarif";
import type { ScanStep } from "@palouse/schemas";
import { logError } from "./log.ts";
import { createQueue } from "./queue.ts";
import { ScanError, type Scanner } from "./scanner.ts";
import type { Uploads } from "./uploads.ts";

/** Shorter than the lease in packages/core, so a scan is never run twice at once. */
const MAX_TIME = 20 * 60_000;
const MAX_REVIEW = 10 * 60_000;

/** Runs waiting scans, one at a time, inside the server. */
export function createWorker(deps: {
  db: Db;
  github: GitHub;
  scanner: Scanner;
  uploads: Uploads;
  /** Only when whoever runs Palouse has set it up. */
  reviewer?: { model: string; ask: Ask } | null;
  /** Called when there's something to show on GitHub. */
  onReport?: () => void;
}) {
  const { db, github, scanner, uploads, reviewer, onReport = () => {} } = deps;

  /** Asks a model to go over the results. If that fails, what the scanners found is kept and the scan says so. */
  async function reviewed(
    job: ScanJob,
    report: ScanReport,
    before: number,
    stopping: AbortSignal,
  ): Promise<ScanReport> {
    if (!reviewer || report.error) return report;
    const start = Date.now();
    // Ends before the scan as a whole does, so there's always time left to save.
    const time = Math.max(1_000, Math.min(MAX_REVIEW, before - 30_000 - start));
    const signal = AbortSignal.any([stopping, AbortSignal.timeout(time)]);
    try {
      const [known, checks] = await Promise.all([
        reviewedBefore(db, job),
        job.repo ? github.safeguards(job.repo, job.repo.installationId) : [],
      ]);
      return await review(reviewer.ask, reviewer.model, { report, known, checks, signal });
    } catch (error) {
      stopping.throwIfAborted();
      const known = error instanceof ReviewError;
      // Only the kind of error. Its text can hold code.
      if (!known && !signal.aborted) logError("review", error instanceof Error ? error.name : "unknown");
      const why = known ? error.message : signal.aborted ? "It ran out of time" : "It stopped with an error";
      return withoutReview(report, reviewer.model, Date.now() - start, why);
    }
  }

  /** Where the code comes from, and what's known about it before the scanner has seen it. */
  async function codeOf({ id, repo }: ScanJob, signal: AbortSignal) {
    if (repo) {
      const { download, ...code } = await github.archive(repo, repo.installationId, signal);
      return { download, code };
    }
    const uploaded = uploads.read(id);
    if (!uploaded) throw new ScanError("Palouse restarted before it could scan this upload. Upload it again.");
    // The scanner counts the files itself. There's no list from GitHub to compare that with.
    return {
      download: async () => Readable.toWeb(uploaded) as ReadableStream<Uint8Array>,
      code: { commit: null, files: 0 },
    };
  }

  async function run(job: ScanJob, stopping: AbortSignal) {
    const before = Date.now() + MAX_TIME;
    const wanted = job.aiReview && !!reviewer;
    const standards = job.checks.map(({ kind, names }) => ({ kind, names }));
    const settings = { review: wanted, baseImages: job.baseImages, standards };
    const signal = AbortSignal.any([stopping, AbortSignal.timeout(MAX_TIME)]);
    let body: ReadableStream<Uint8Array> | undefined;
    // One after another, so a slow one can't overwrite the next. Not knowing the step never stops a scan.
    let told = Promise.resolve();
    const onStep = (step: ScanStep) => {
      told = told.then(() => setScanStep(db, job, step)).catch((error) => logError("scan-step", error));
    };
    try {
      const { download, code } = await codeOf(job, signal);
      if (code.commit && !signal.aborted) {
        await saveCommit(db, job, code.commit);
        onReport();
      }
      // The server may have been told to stop while GitHub or the database was answering. A scanner that starts after
      // that would never hear about it.
      signal.throwIfAborted();
      const archive = async () => {
        body = await download();
        return body;
      };
      const raw = await scanner({ archive, folder: job.folder, settings, signal, onStep }).finally(() =>
        body?.locked ? undefined : body?.cancel(),
      );
      let report = readScan(raw, job.checks);
      if (wanted) {
        onStep("reviewing");
        report = await reviewed(job, report, before, stopping);
      }
      onStep("saving");
      await told;
      await finishScan(db, job, code, report);
    } catch (error) {
      if (stopping.aborted) return releaseScan(db, job);
      const known = error instanceof ScanError || error instanceof GitHubError;
      if (!known) logError("scan", error);
      const message = known
        ? error.message
        : signal.aborted
          ? "The scan took too long. Try again with less code, such as only the app's own folder."
          : "The scan stopped before it finished. Try again.";
      await failScan(db, job, message);
    } finally {
      onReport();
      await uploads.drop(job.id).catch((error) => logError("upload", error));
    }
  }
  return createQueue({ name: "scan-queue", claim: () => claimScan(db), run });
}
