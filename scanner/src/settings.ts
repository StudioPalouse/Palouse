/** What the server asks of one scan, besides the code. It's the customer's data, so it goes when the job does. */
export type ScanSettings = {
  /** Whether to send the code back too, for the AI review. */
  review: boolean;
  /** The base images an admin approved. With none, nobody checks them. */
  baseImages: string[];
};

/** Anything missing or odd counts as not asked for. */
export function readSettings(text: string | undefined): ScanSettings {
  let given: Partial<Record<keyof ScanSettings, unknown>> = {};
  try {
    given = JSON.parse(text || "{}") ?? {};
  } catch {}
  return {
    review: given.review === true,
    baseImages: Array.isArray(given.baseImages)
      ? given.baseImages.filter((i): i is string => typeof i === "string" && i.length <= 200).slice(0, 50)
      : [],
  };
}
