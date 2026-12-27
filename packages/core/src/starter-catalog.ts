import { schema } from "@palouse/db";
import { type StarterCatalog, systemKey, vendorKey } from "@palouse/schemas";
import { STARTER_CATEGORIES, STARTER_SYSTEMS, STARTER_VENDORS } from "@palouse/schemas/starter-catalog";
import { asc, eq } from "drizzle-orm";
import { type Context, inTenant, requireModule } from "./context.ts";
import { systemsByVendor } from "./vendors.ts";

const { system, vendor } = schema;

/** Well-known systems and vendors, and which of them this organization already has. */
export function getStarterCatalog(ctx: Context): Promise<StarterCatalog> {
  requireModule(ctx, "systems");
  return inTenant(ctx, async (tx) => {
    const systems = await tx
      .select({ key: system.nameKey })
      .from(system)
      .where(eq(system.organizationId, ctx.organizationId));
    const vendors = await tx
      .select({ id: vendor.id, name: vendor.name, key: vendor.nameKey })
      .from(vendor)
      .where(eq(vendor.organizationId, ctx.organizationId))
      .orderBy(asc(vendor.name));
    const counts = await systemsByVendor(tx, ctx);
    const [have, known] = [new Set(systems.map((s) => s.key)), new Set(vendors.map((v) => v.key))];
    return {
      categories: STARTER_CATEGORIES,
      systems: STARTER_SYSTEMS.map((s) => ({ ...s, listed: have.has(systemKey(s.name)) })),
      vendors: [
        ...vendors.map((v) => ({ name: v.name, yours: true, systems: counts.get(v.id) ?? 0 })),
        ...STARTER_VENDORS.filter((name) => !known.has(vendorKey(name))).map((name) => ({
          name,
          yours: false,
          systems: 0,
        })),
      ],
    };
  });
}
