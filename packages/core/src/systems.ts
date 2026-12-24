import { schema, type Tx } from "@palouse/db";
import {
  type AppSystemInput,
  CLASSIFICATIONS,
  type Classification,
  type System,
  systemKey,
  type UpdateSystemInput,
} from "@palouse/schemas";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";

const { app, appSystem, system } = schema;

const moreSensitive = (a: Classification, b: Classification) =>
  CLASSIFICATIONS.indexOf(a) >= CLASSIFICATIONS.indexOf(b) ? a : b;

/** Every system, with the apps in use that depend on it. */
export function listSystems(ctx: Context): Promise<System[]> {
  return inTenant(ctx, async (tx) => {
    const systems = await tx
      .select({ id: system.id, name: system.name })
      .from(system)
      .where(eq(system.organizationId, ctx.organizationId))
      .orderBy(asc(system.name));
    const links = await tx
      .select({ link: appSystem, name: app.name, riskTier: app.riskTier })
      .from(appSystem)
      .innerJoin(app, and(eq(app.organizationId, appSystem.organizationId), eq(app.id, appSystem.appId)))
      .where(and(eq(appSystem.organizationId, ctx.organizationId), isNull(app.retiredAt)))
      .orderBy(asc(app.name));
    return systems.map((s) => ({
      ...s,
      apps: links
        .filter(({ link }) => link.systemId === s.id)
        .map(({ link, name, riskTier }) => ({
          id: link.appId,
          name,
          riskTier,
          classification: link.classification,
          detected: link.evidence.length > 0,
        })),
    }));
  });
}

/** Rename a system. If the new name belongs to another one, the two can be combined. */
export function updateSystem(ctx: Context, id: string, input: UpdateSystemInput): Promise<{ id: string }> {
  requireRole(ctx, "admin", "reviewer");
  const mine = eq(system.organizationId, ctx.organizationId);
  return inTenant(ctx, async (tx) => {
    // Lock in one order, so two people combining the same pair can't block each other.
    const key = systemKey(input.name);
    const all = await tx.select().from(system).where(mine).orderBy(asc(system.id)).for("update");
    const current = all.find((s) => s.id === id);
    if (!current) throw notFound("System");
    const other = all.find((s) => s.nameKey === key && s.id !== id);
    if (!other) {
      if (current.name === input.name) return { id };
      await tx
        .update(system)
        .set({ name: input.name, nameKey: key })
        .where(and(mine, eq(system.id, id)));
      await audit(tx, ctx, {
        action: "system.renamed",
        entity: { type: "system", id, name: input.name },
        before: { name: current.name },
        after: { name: input.name },
      });
      return { id };
    }
    if (!input.combine) throw new AppError(409, `There's already a system called ${other.name}`);
    const links = await tx
      .select()
      .from(appSystem)
      .where(and(eq(appSystem.organizationId, ctx.organizationId), inArray(appSystem.systemId, [id, other.id])));
    for (const link of links.filter((l) => l.systemId === id)) {
      const twin = links.find((l) => l.systemId === other.id && l.appId === link.appId);
      const merged = {
        classification: twin ? moreSensitive(twin.classification, link.classification) : link.classification,
        evidence: [...new Set([...(twin?.evidence ?? []), ...link.evidence])],
      };
      await tx
        .insert(appSystem)
        .values({ organizationId: ctx.organizationId, appId: link.appId, systemId: other.id, ...merged })
        .onConflictDoUpdate({ target: [appSystem.organizationId, appSystem.appId, appSystem.systemId], set: merged });
    }
    await tx.delete(appSystem).where(and(eq(appSystem.organizationId, ctx.organizationId), eq(appSystem.systemId, id)));
    await tx.delete(system).where(and(mine, eq(system.id, id)));
    await audit(tx, ctx, {
      action: "system.combined",
      entity: { type: "system", id: other.id, name: other.name },
      before: { name: current.name },
      after: { name: other.name },
    });
    return { id: other.id };
  });
}

/**
 * Replace an app's systems with this list, adding any system that's new here.
 * `found` holds the evidence from reading the app's code, by system key.
 */
export async function setSystems(
  tx: Tx,
  ctx: Context,
  appId: string,
  input: AppSystemInput[],
  found: Map<string, string[]> | null,
) {
  const mine = and(eq(appSystem.organizationId, ctx.organizationId), eq(appSystem.appId, appId));
  const wanted = new Map<string, AppSystemInput>();
  for (const s of input) {
    const key = systemKey(s.name);
    const seen = wanted.get(key);
    wanted.set(key, seen ? { ...seen, classification: moreSensitive(seen.classification, s.classification) } : s);
  }
  const before = await tx.select().from(appSystem).where(mine);
  await tx.delete(appSystem).where(mine);
  if (!wanted.size) return;
  const keys = [...wanted.keys()].sort();
  await tx
    .insert(system)
    .values(
      keys.map((nameKey) => ({ organizationId: ctx.organizationId, nameKey, name: wanted.get(nameKey)?.name ?? "" })),
    )
    .onConflictDoNothing();
  // Hold these rows, so one can't be combined into another before the links are saved.
  const systems = await tx
    .select()
    .from(system)
    .where(and(eq(system.organizationId, ctx.organizationId), inArray(system.nameKey, keys)))
    .orderBy(asc(system.id))
    .for("share");
  if (systems.length < keys.length) throw new AppError(409, "Someone just changed the list of systems. Try again.");
  await tx.insert(appSystem).values(
    systems.map((s) => ({
      organizationId: ctx.organizationId,
      appId,
      systemId: s.id,
      classification: wanted.get(s.nameKey)?.classification ?? "internal",
      evidence: found ? (found.get(s.nameKey) ?? []) : (before.find((b) => b.systemId === s.id)?.evidence ?? []),
    })),
  );
}
