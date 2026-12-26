import type { SecurityEvent } from "@palouse/core";

/** In memory: this only has to stop a runaway script or a flood, not count exactly. */
export function atMost(max: number, minutes = 1) {
  let window = 0;
  let counts = new Map<string, number>();
  /** `add` is 0 to look without counting. */
  return (key: string, add = 1) => {
    const now = Math.floor(Date.now() / (minutes * 60_000));
    if (now !== window) {
      window = now;
      counts = new Map();
    }
    const count = (counts.get(key) ?? 0) + add;
    if (add) counts.set(key, count);
    return count <= max;
  };
}

/** One connection often has countless IPv6 addresses, all with the same first half. */
export function networkOf(ip: string | undefined) {
  if (!ip) return "unknown";
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return v4;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const groups = (part: string) => (part ? part.split(":") : []);
  const [first, last] = [groups(head), groups(tail ?? "")];
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - first.length - last.length)).fill("0");
  return [...first, ...zeros, ...last].slice(0, 4).join(":");
}

/**
 * Decides which security events to save, so that a flood can't fill the database. What someone really did is
 * always saved. Refusals, and requests from nobody we know, are saved up to a number an hour.
 */
export function worthRecording() {
  const each = atMost(60, 60);
  const strangers = atMost(500, 60);
  const tell = atMost(1, 60);
  return ({ type, ok, userId, ip }: SecurityEvent) => {
    // Anyone can ask for a reset link, and the answer is always yes.
    if (ok && type !== "password_reset_requested") return true;
    if (!each(userId ? `user:${userId}` : networkOf(ip))) return false;
    if (userId || strangers("all")) return true;
    if (tell("all"))
      console.error("[security] Too many refused requests to save. The rest of this hour's are left out.");
    return false;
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
