import {
  AI_REQUEST_EMAIL,
  APP_REVIEW,
  addScheduled,
  aiRequestEmail,
  askAboutApp,
  CHECK_ADDRESS,
  CHECK_CONNECTION,
  CHECK_REPO,
  checkConnection,
  checkRepo,
  claimJob,
  deleteExpired,
  failJob,
  finishJob,
  type Job,
  nextJobAt,
  REPORT_CHECK,
  releaseJob,
  repeatCheck,
  reportCheck,
  SCAN_AGAIN,
  SCAN_NIGHTLY,
  SCAN_PULL,
  SCAN_PUSH,
  SUBMISSION_EMAIL,
  scanAgain,
  scanNightly,
  scanPull,
  scanPushed,
  submissionEmail,
} from "@palouse/core";
import type { Db, Tx } from "@palouse/db";
import { type GitHub, GitHubError } from "@palouse/ingest";
import { logError } from "./log.ts";
import { aiRequestMail, type MailConfig, sendMail, submissionMail } from "./mail.ts";

/** Shorter than the lease in packages/core. */
const MAX_TIME = 5 * 60_000;
/** The server stays up for work that's due within this time, instead of stopping just before it. */
const SOON = 5 * 60_000;

/** Why a job failed, in words that staff can read. Anything else that's thrown only goes to the log. */
export class JobError extends Error {}

/**
 * Does the work. A job can run again after a stop, so changes to the database go in the function it returns:
 * those are saved together with the job being done, once. Whatever it does outside the database can happen twice,
 * so give the other side something to recognize it by, such as the job's id.
 */
export type Handler = (job: Job, signal: AbortSignal) => Promise<((tx: Tx) => Promise<unknown>) | undefined>;
export type Schedule = { type: string; everyMinutes: number /** Minutes after midnight UTC. */; from: number };

/** GitHub being down or busy is ordinary. The job tries again later. */
function askAgain(error: unknown): never {
  throw error instanceof GitHubError ? new JobError("GitHub didn't answer") : error;
}

/** Every kind of job. The kinds that features need are added here. */
export const handlers = (
  db: Db,
  config: MailConfig & { baseUrl: string },
  github: GitHub,
  /** Called when a check of an address is waiting. */
  onCheck: () => void = () => {},
  /** Called when a scan is waiting. Without a scanner, this server leaves those jobs alone. */
  onScan?: () => void,
): Record<string, Handler> => ({
  [CHECK_CONNECTION]: (job) => checkConnection(db, github, job).catch(askAgain),
  [CHECK_REPO]: (job) => checkRepo(db, github, job).catch(askAgain),
  [REPORT_CHECK]: (job) => reportCheck(db, github, config.baseUrl, job).catch(askAgain),
  // Saves by itself, so that the check is there when the worker looks. Running twice adds nothing.
  [CHECK_ADDRESS]: async (job) => {
    if (await repeatCheck(db, job)) onCheck();
    return undefined;
  },
  // These save by themselves too. Running twice gives one extra scan at most.
  ...(onScan && {
    [SCAN_PUSH]: async (job: Job) => {
      if (await scanPushed(db, job)) onScan();
      return undefined;
    },
    [SCAN_PULL]: async (job: Job) => {
      if (await scanPull(db, job)) onScan();
      return undefined;
    },
    [SCAN_AGAIN]: async (job: Job) => {
      if (await scanAgain(db, job)) onScan();
      return undefined;
    },
    [SCAN_NIGHTLY]: async (job: Job) => {
      if (await scanNightly(db, github, job).catch(askAgain)) onScan();
      return undefined;
    },
  }),
  // Saved together with the job, so nobody is asked twice.
  [APP_REVIEW]: async (job) => (tx) => askAboutApp(tx, job),
  clean_up: async () => {
    await deleteExpired(db);
    return undefined;
  },
  [SUBMISSION_EMAIL]: async ({ id, organizationId, payload }) => {
    const about = await submissionEmail(db, organizationId ?? "", payload.notificationId ?? "");
    if (!about) return undefined;
    // If this runs twice, the mail service knows the second one by its id.
    await sendMail(submissionMail({ ...about, url: `${config.baseUrl}${about.path}` }), config, id).catch(() => {
      throw new JobError("The email service didn't take the message");
    });
    return undefined;
  },
  [AI_REQUEST_EMAIL]: async ({ id, organizationId, payload }) => {
    const about = await aiRequestEmail(db, organizationId ?? "", payload.notificationId ?? "");
    if (!about) return undefined;
    await sendMail(aiRequestMail({ ...about, url: `${config.baseUrl}${about.path}` }), config, id).catch(() => {
      throw new JobError("The email service didn't take the message");
    });
    return undefined;
  },
});
/** Night in the US. */
export const SCHEDULES: Schedule[] = [{ type: "clean_up", everyMinutes: 24 * 60, from: 9 * 60 }];

/** The last time it was due. A server that was off then still finds it when it starts. */
export function lastDue({ everyMinutes, from }: Schedule, now: Date): Date {
  const every = everyMinutes * 60_000;
  const start = from * 60_000;
  return new Date(Math.floor((now.getTime() - start) / every) * every + start);
}

/** Runs jobs that are due, one at a time, inside the server. */
export function createJobs(deps: { db: Db; handlers: Record<string, Handler>; schedules?: Schedule[] }) {
  const { db, handlers, schedules = [] } = deps;
  const types = Object.keys(handlers);
  let running: Promise<void> | null = null;
  let next: Date | null = null;
  const stopping = new AbortController();

  async function run(job: Job) {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(MAX_TIME)]);
    try {
      signal.throwIfAborted();
      const work = handlers[job.type]?.(job, signal);
      // Doesn't wait for one that ignores the signal. If it finishes anyway, it can't save anything.
      const stopped = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
      const save = await Promise.race([work, stopped]);
      await finishJob(db, job, save);
    } catch (error) {
      if (stopping.signal.aborted) return void (await releaseJob(db, job));
      const known = error instanceof JobError;
      if (!known && !signal.aborted) logError(`job ${job.type}`, error);
      const why = known ? error.message : signal.aborted ? "It took too long" : "It stopped with an error";
      await failJob(db, job, why);
    }
  }
  async function drain() {
    next = null;
    for (const s of schedules) await addScheduled(db, s.type, lastDue(s, new Date()));
    while (!stopping.signal.aborted) {
      const job = await claimJob(db, types);
      if (!job) break;
      await run(job);
    }
    next = await nextJobAt(db, types);
  }
  /** Starts on whatever is due. Call it after adding a job that shouldn't wait for the next minute. */
  function wake() {
    if (stopping.signal.aborted) return;
    running ??= drain()
      .catch((error) => logError("jobs", error))
      .finally(() => {
        running = null;
      });
  }
  return {
    wake,
    busy: () => running !== null || (next !== null && next.getTime() - Date.now() < SOON),
    /** Resolves when nothing more is due. */
    idle: async () => {
      while (running) await running;
    },
    start() {
      wake();
      setInterval(wake, 60_000).unref();
    },
    /** Gives up the job that's running, so the next server can start it again. */
    async stop() {
      stopping.abort();
      await running;
    },
  };
}
