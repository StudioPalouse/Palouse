/** Endings that say what kind of company it is, and not which one. */
const LEGAL = new Set(
  "inc incorporated llc ltd limited corp corporation co company plc gmbh ag sa bv pty lp llp".split(" "),
);

/** The same for every way of writing one vendor: "Microsoft", "Microsoft Corporation" and "microsoft, inc.". */
export function vendorKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("&", " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  while (words.length > 1 && LEGAL.has(words.at(-1) ?? "")) words.pop();
  return words.join(" ");
}

/** How many letters to add, take out or change to get from one to the other. */
function distance(a: string, b: string): number {
  let above = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = (above[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min((above[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, swap));
    }
    above = row;
  }
  return above[b.length] ?? 0;
}

/** The vendor that a name means, or up to three that it could be a typo of, closest first. */
export function matchVendor<T extends { name: string }>(name: string, known: T[]): { exact?: T; similar: T[] } {
  const key = vendorKey(name);
  if (!key) return { similar: [] };
  const exact = known.find((k) => vendorKey(k.name) === key);
  if (exact) return { exact, similar: [] };
  // One slip for every five letters, as in "Microsft" or "Salesfroce".
  const allowed = Math.max(1, Math.floor(key.length / 5));
  return {
    similar: known
      .map((vendor) => ({ vendor, slips: distance(key, vendorKey(vendor.name)) }))
      .filter(({ slips }) => slips <= allowed)
      .sort((a, b) => a.slips - b.slips)
      .slice(0, 3)
      .map(({ vendor }) => vendor),
  };
}
