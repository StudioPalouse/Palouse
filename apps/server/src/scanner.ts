import type { ScanStep, StandardCheck } from "@palouse/schemas";

/** What to do with the code. Kept small, because a hosted scan gets it in a header. */
export type ScanSettings = {
  /** Whether to send the code back too, without its secrets, for the AI review. */
  review: boolean;
  /** The base images an admin approved. With none, nobody checks them. */
  baseImages: string[];
  /** What the organization's policies look for in this app. Which policy each one is from stays here. */
  standards: Pick<StandardCheck, "kind" | "names">[];
};

/** Runs the scanner on one archive, somewhere it can't reach anything. Gives back its answer, unread. */
export type Scanner = (job: {
  /**
   * Starts the download. Call it when there's somewhere to put the code: GitHub cuts off a download that
   * nobody reads, and getting a scanner ready can take minutes.
   */
  archive: () => Promise<AsyncIterable<Uint8Array>>;
  /** Tells the person waiting what's happening. */
  onStep: (step: ScanStep) => void;
  folder: string;
  settings: ScanSettings;
  signal: AbortSignal;
}) => Promise<unknown>;

/** A message that's safe to show to the person looking at the scan. */
export class ScanError extends Error {}

export const MAX_ARCHIVE = 200_000_000;
/** The hosted server has 512MB of memory, and reading JSON takes many times its size. */
export const MAX_RESULT = 10_000_000;

export async function* capped(source: AsyncIterable<Uint8Array>, max = MAX_ARCHIVE) {
  let bytes = 0;
  for await (const chunk of source) {
    bytes += chunk.length;
    if (bytes > max) throw new ScanError("The repo is too large to scan");
    yield chunk;
  }
}
