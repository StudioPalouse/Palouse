/** Runs the scanner on one archive, somewhere it can't reach anything. Gives back its answer, unread. */
export type Scanner = (job: {
  archive: AsyncIterable<Uint8Array>;
  folder: string;
  signal: AbortSignal;
}) => Promise<unknown>;

/** A message that's safe to show to the person looking at the scan. */
export class ScanError extends Error {}

export const MAX_ARCHIVE = 200_000_000;
/** The hosted server has 256MB of memory, and reading JSON takes many times its size. */
export const MAX_RESULT = 10_000_000;

export async function* capped(source: AsyncIterable<Uint8Array>, max = MAX_ARCHIVE) {
  let bytes = 0;
  for await (const chunk of source) {
    bytes += chunk.length;
    if (bytes > max) throw new ScanError("The repo is too large to scan");
    yield chunk;
  }
}
