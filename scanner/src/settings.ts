const KINDS = [
  "forbid_package",
  "require_package",
  "forbid_import",
  "require_import",
  "forbid_host",
  "require_host",
] as const;
/** One check from the organization's policies. Which policy it belongs to stays on the server. */
export type Asked = { kind: (typeof KINDS)[number]; names: string[] };

/** What the server asks of one scan, besides the code. It's the customer's data, so it goes when the job does. */
export type ScanSettings = {
  /** Whether to send the code back too, for the AI review. */
  review: boolean;
  /** The base images an admin approved. With none, nobody checks them. */
  baseImages: string[];
  /** Null when something about them is odd, because leaving one out would look as if it was followed. */
  standards: Asked[] | null;
};

const isText = (max: number) => (i: unknown) => typeof i === "string" && !!i && i.length <= max;
function readStandards(given: unknown): Asked[] | null {
  if (given === undefined) return [];
  const isAsked = (c: Partial<Asked> | null) =>
    !!c && KINDS.some((k) => k === c.kind) && Array.isArray(c.names) && c.names.every(isText(100)) && !!c.names.length;
  return Array.isArray(given) && given.length <= 1_000 && given.every(isAsked)
    ? given.map(({ kind, names }) => ({ kind, names }))
    : null;
}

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
    standards: readStandards(given.standards),
  };
}
