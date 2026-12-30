import { logError } from "./log.ts";

/** Works through a queue in the database, one at a time, inside the server. */
export function createQueue<Job>(deps: {
  /** For the log. */
  name: string;
  claim: () => Promise<Job | null>;
  /** Must not throw. It gives the job back when `stopping` fires. */
  run: (job: Job, stopping: AbortSignal) => Promise<unknown>;
}) {
  let running: Promise<void> | null = null;
  const stopping = new AbortController();
  async function drain() {
    while (!stopping.signal.aborted) {
      const job = await deps.claim();
      if (!job) return;
      await deps.run(job, stopping.signal);
    }
  }
  /** Starts on whatever is waiting. Call it when something is added. */
  function wake() {
    if (stopping.signal.aborted) return;
    running ??= drain()
      .catch((error) => logError(deps.name, error))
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
      // Picks up what a server that stopped has left behind.
      setInterval(wake, 60_000).unref();
    },
    /** Gives up what's running, so the next server can start it again. */
    async stop() {
      stopping.abort();
      await running;
    },
  };
}
