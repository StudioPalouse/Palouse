import { schema, type Tx } from "@palouse/db";
import {
  type CreateVendorInput,
  matchVendor,
  moduleOn,
  type UpdateVendorInput,
  type Vendor,
  type VendorPage,
  vendorKey,
} from "@palouse/schemas";
import { STARTER_VENDORS } from "@palouse/schemas/starter-catalog";
import { and, asc, count, eq, isNotNull } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { AppError, isDuplicate, notFound } from "./errors.ts";
import { incidentRefs } from "./incidents.ts";
import { shownSystems } from "./system-access.ts";
import { openProblems } from "./system-status.ts";

const { incident, system, vendor } = schema;
export type VendorRow = typeof vendor.$inferSelect;
type Row = VendorRow;
const NAME_TAKEN = "There's already a vendor with that name";
const STARTERS = STARTER_VENDORS.map((name) => ({ name }));

const shown = ({ organizationId, nameKey, createdAt, ...rest }: Row) => rest;
const one = (ctx: Context, id: string) => and(eq(vendor.organizationId, ctx.organizationId), eq(vendor.id, id));

export function listVendors(ctx: Context): Promise<Vendor[]> {
  requireModule(ctx, "vendors");
  return inTenant(ctx, async (tx) => {
    const rows = await tx
      .select()
      .from(vendor)
      .where(eq(vendor.organizationId, ctx.organizationId))
      .orderBy(asc(vendor.name));
    const counts = await systemsByVendor(tx, ctx);
    return rows.map((v) => ({ ...shown(v), systems: counts.get(v.id) ?? 0 }));
  });
}

export async function systemsByVendor(tx: Tx, ctx: Context): Promise<Map<string | null, number>> {
  const rows = await tx
    .select({ id: system.vendorId, n: count() })
    .from(system)
    .where(and(shownSystems(ctx), isNotNull(system.vendorId)))
    .groupBy(system.vendorId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

export function getVendor(ctx: Context, id: string): Promise<VendorPage> {
  requireModule(ctx, "vendors");
  return inTenant(ctx, async (tx) => {
    const [row] = await tx.select().from(vendor).where(one(ctx, id));
    if (!row) throw notFound("Vendor");
    const systems = await tx
      .select({ id: system.id, name: system.name, kind: system.kind, lifecycle: system.lifecycle })
      .from(system)
      .where(and(shownSystems(ctx), eq(system.vendorId, id)))
      .orderBy(asc(system.name));
    const problems = await openProblems(tx, ctx);
    return {
      ...shown(row),
      systems: systems.map((s) => ({ ...s, problem: problems.get(s.id) ?? null })),
      incidents: moduleOn(ctx.modules, "incidents") ? await incidentRefs(tx, ctx, eq(incident.vendorId, id)) : null,
    };
  });
}

export async function createVendor(ctx: Context, input: CreateVendorInput): Promise<{ id: string }> {
  requireModule(ctx, "vendors");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const added = await addVendor(tx, ctx, input);
    if (!added) throw new AppError(409, NAME_TAKEN);
    return { id: added.id };
  });
}

export async function addVendor(tx: Tx, ctx: Context, input: CreateVendorInput) {
  const [row] = await tx
    .insert(vendor)
    .values({ ...input, nameKey: vendorKey(input.name), organizationId: ctx.organizationId })
    .onConflictDoNothing()
    .returning();
  if (row) await audit(tx, ctx, { action: "vendor.created", entity: { type: "vendor", id: row.id } });
  return row;
}

/** Holds every system first, as changing a system does, so the two can't wait for each other. */
async function lockVendor(tx: Tx, ctx: Context, id: string) {
  await tx
    .select({ id: system.id })
    .from(system)
    .where(eq(system.organizationId, ctx.organizationId))
    .orderBy(asc(system.id))
    .for("update");
  const [row] = await tx.select().from(vendor).where(one(ctx, id)).for("update");
  if (!row) throw notFound("Vendor");
  return row;
}

export function updateVendor(ctx: Context, id: string, input: UpdateVendorInput): Promise<{ id: string }> {
  requireModule(ctx, "vendors");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    await changeVendor(tx, ctx, await lockVendor(tx, ctx, id), input);
    return { id };
  }).catch((error) => {
    throw isDuplicate(error, "vendor_organization_id_name_key_unique") ? new AppError(409, NAME_TAKEN) : error;
  });
}

/** Only call with a vendor that's held, and its systems too. */
export async function changeVendor(tx: Tx, ctx: Context, current: Row, input: UpdateVendorInput): Promise<Row> {
  const { id } = current;
  const [row] = await tx
    .update(vendor)
    .set({ ...input, ...(input.name === undefined ? {} : { nameKey: vendorKey(input.name) }) })
    .where(one(ctx, id))
    .returning();
  if (!row) throw notFound("Vendor");
  if (row.name !== current.name) {
    await tx
      .update(system)
      .set({ vendorName: row.name })
      .where(and(eq(system.organizationId, ctx.organizationId), eq(system.vendorId, id)));
  }
  // Someone typed all of it, and most of it is about a person who works there.
  const change = changesTo(shown(current), shown(row), Object.keys(shown(row)));
  if (change) await audit(tx, ctx, { action: "vendor.updated", entity: { type: "vendor", id }, ...change });
  return row;
}

/** Its systems and incidents stay, without a vendor. */
export function deleteVendor(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "vendors");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    await lockVendor(tx, ctx, id);
    const systems = await tx
      .update(system)
      .set({ vendorId: null, vendorName: null })
      .where(and(eq(system.organizationId, ctx.organizationId), eq(system.vendorId, id)))
      .returning({ id: system.id, name: system.name });
    for (const s of systems) {
      await audit(tx, ctx, {
        action: "system.updated",
        entity: { type: "system", ...s },
        before: { vendorId: id },
        after: { vendorId: null },
      });
    }
    const incidents = await tx
      .update(incident)
      .set({ vendorId: null })
      .where(and(eq(incident.organizationId, ctx.organizationId), eq(incident.vendorId, id)))
      .returning({ id: incident.id });
    for (const { id: incidentId } of incidents) {
      await audit(tx, ctx, {
        action: "incident.updated",
        entity: { type: "incident", id: incidentId },
        before: { vendorId: id },
        after: { vendorId: null },
      });
    }
    await tx.delete(vendor).where(one(ctx, id));
    await audit(tx, ctx, { action: "vendor.deleted", entity: { type: "vendor", id } });
  });
}

/**
 * The vendor that a name means, for a system. Admins add one that isn't listed yet just by naming it, spelled as in
 * the starter catalog if it's there. Works while the Vendors module is off too, so the list is ready when it's on.
 * `mayAdd` is for a decision that already says it may be added, whoever made it.
 */
export async function vendorNamed(tx: Tx, ctx: Context, name: string | null, { mayAdd = ctx.role === "admin" } = {}) {
  if (name === null) return { vendorId: null, vendorName: null };
  const find = async () => {
    const [row] = await tx
      .select({ vendorId: vendor.id, vendorName: vendor.name })
      .from(vendor)
      .where(and(eq(vendor.organizationId, ctx.organizationId), eq(vendor.nameKey, vendorKey(name))))
      // So it can't be renamed or deleted before the system is saved.
      .for("share");
    return row;
  };
  const known = await find();
  if (known) return known;
  if (!mayAdd) {
    const choose = moduleOn(ctx.modules, "vendors") ? "Choose one from the list" : "Use one that another system has";
    throw new AppError(400, `${name} isn't one of your vendors yet. ${choose}, or ask an admin to add it.`);
  }
  const added = await addVendor(tx, ctx, { name: matchVendor(name, STARTERS).exact?.name ?? name });
  if (added) return { vendorId: added.id, vendorName: added.name };
  const theirs = await find();
  if (!theirs) throw new AppError(409, "Someone just changed the list of vendors. Try again.");
  return theirs;
}
