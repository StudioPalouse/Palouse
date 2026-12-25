import type { Tx } from "@palouse/db";
import { RESERVED_SLUGS } from "@palouse/schemas";

export function slugify(name: string) {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "app"
  );
}

/** Adds -2, -3 and so on until the slug is free. */
export function freeSlug(name: string, taken: Iterable<string>) {
  const used = new Set(taken);
  const base = slugify(name);
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

const TRIES = 5;
const isTaken = (error: unknown): boolean =>
  error instanceof Error &&
  (((error as { code?: string }).code === "23505" &&
    (error as { constraint_name?: string }).constraint_name === "organization_slug_unique") ||
    isTaken(error.cause));

/**
 * An organization's part of its web address: "ridgeline", or "ridgeline-2" when another company has that.
 * Nobody may read other organizations, so this finds out by trying.
 */
export async function claimAddress(tx: Tx, org: { id: string; name: string }, save: (tx: Tx, slug: string) => unknown) {
  const base = slugify(org.name);
  for (let n = RESERVED_SLUGS.has(base) ? 2 : 1; ; n++) {
    const slug = n === 1 ? base : n <= TRIES ? `${base}-${n}` : `${base}-${org.id.slice(0, 8)}`;
    try {
      await tx.transaction(async (step) => save(step, slug));
      return slug;
    } catch (error) {
      if (n > TRIES || !isTaken(error)) throw error;
    }
  }
}
