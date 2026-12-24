/** Per person and in memory: this only has to stop a runaway script, not count exactly. */
export function perMinute(max: number) {
  let window = 0;
  let counts = new Map<string, number>();
  return (key: string) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== window) {
      window = now;
      counts = new Map();
    }
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= max;
  };
}

/** Runs jobs one after another. Returns null at once when too many are already waiting. */
export function oneAtATime(maxWaiting: number) {
  let waiting = 0;
  let last: Promise<unknown> = Promise.resolve();
  return async <T>(job: () => Promise<T>): Promise<T | null> => {
    if (waiting > maxWaiting) return null;
    waiting++;
    const mine = last.then(job);
    last = mine.catch(() => {});
    try {
      return await mine;
    } finally {
      waiting--;
    }
  };
}
