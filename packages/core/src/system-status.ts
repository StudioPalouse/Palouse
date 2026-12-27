import { schema, type Tx } from "@palouse/db";
import type { SystemUpdate, SystemUpdateInput } from "@palouse/schemas";
import { and, desc, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { notFound } from "./errors.ts";
import { shownSystems, systemToEdit } from "./system-access.ts";

const { system, systemUpdate, user } = schema;
const fields = {
  id: systemUpdate.id,
  systemId: systemUpdate.systemId,
  status: systemUpdate.status,
  message: systemUpdate.message,
  author: user.name,
  createdAt: systemUpdate.createdAt,
};
type Found = Omit<SystemUpdate, "author" | "createdAt"> & { systemId: string; author: string | null; createdAt: Date };
const shown = ({ systemId, author, createdAt, ...rest }: Found): SystemUpdate => ({
  ...rest,
  author: author ?? "Someone who left",
  createdAt: createdAt.toISOString(),
});

/** The newest update of each system that has one, unless it says the system is working again. */
export async function openProblems(tx: Tx, ctx: Context): Promise<Map<string, SystemUpdate>> {
  const rows = await tx
    .selectDistinctOn([systemUpdate.systemId], fields)
    .from(systemUpdate)
    .leftJoin(user, eq(user.id, systemUpdate.userId))
    .where(eq(systemUpdate.organizationId, ctx.organizationId))
    .orderBy(systemUpdate.systemId, desc(systemUpdate.createdAt), desc(systemUpdate.id));
  return new Map(rows.filter((r) => r.status !== "operational").map((r) => [r.systemId, shown(r)]));
}

export async function updatesOf(tx: Tx, ctx: Context, systemId: string, limit: number): Promise<SystemUpdate[]> {
  const rows = await tx
    .select(fields)
    .from(systemUpdate)
    .leftJoin(user, eq(user.id, systemUpdate.userId))
    .where(and(eq(systemUpdate.organizationId, ctx.organizationId), eq(systemUpdate.systemId, systemId)))
    .orderBy(desc(systemUpdate.createdAt), desc(systemUpdate.id))
    .limit(limit);
  return rows.map(shown);
}

export function listSystemUpdates(ctx: Context, systemId: string, limit: number): Promise<SystemUpdate[]> {
  requireModule(ctx, "systems");
  return inTenant(ctx, async (tx) => {
    const [found] = await tx
      .select({ id: system.id })
      .from(system)
      .where(and(shownSystems(ctx), eq(system.id, systemId)));
    if (!found) throw notFound("System");
    return updatesOf(tx, ctx, systemId, limit);
  });
}

export function postSystemUpdate(ctx: Context, systemId: string, input: SystemUpdateInput): Promise<{ id: string }> {
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, systemId, "post updates");
    const [row] = await tx
      .insert(systemUpdate)
      .values({ ...input, systemId, userId: ctx.user.id, organizationId: ctx.organizationId })
      .returning({ id: systemUpdate.id });
    if (!row) throw new Error("No update was saved");
    await audit(tx, ctx, {
      action: "system.status_posted",
      entity: { type: "system", id: systemId, name },
      after: { updateId: row.id, status: input.status },
    });
    return row;
  });
}

/** For one that was posted by mistake. The one before it says how the system is again. */
export function deleteSystemUpdate(ctx: Context, systemId: string, updateId: string): Promise<void> {
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, systemId, "remove updates");
    const [gone] = await tx
      .delete(systemUpdate)
      .where(
        and(
          eq(systemUpdate.organizationId, ctx.organizationId),
          eq(systemUpdate.systemId, systemId),
          eq(systemUpdate.id, updateId),
        ),
      )
      .returning();
    if (!gone) throw notFound("Update");
    await audit(tx, ctx, {
      action: "system.status_removed",
      entity: { type: "system", id: systemId, name },
      before: { updateId, status: gone.status },
    });
  });
}
