import { schema, type Tx } from "@palouse/db";
import { anyModuleOn, moduleOn } from "@palouse/schemas";
import { and, eq, ne, notExists } from "drizzle-orm";
import { type Context, requireAnyModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";

const { person, system, systemOwner } = schema;

/** Systems that are there for people now. Services are out of sight while modules are in use and Services is off. */
export const shownSystems = (ctx: Context) =>
  and(
    eq(system.organizationId, ctx.organizationId),
    anyModuleOn(ctx.modules) && !moduleOn(ctx.modules, "services") ? eq(system.kind, "system") : undefined,
  );

/**
 * What goes in lists, counts and search. With Systems off, a system still has a page, because an artifact or an AI tool
 * can be linked to it, but nobody is keeping the list.
 */
export const listedSystems = (ctx: Context) =>
  and(shownSystems(ctx), moduleOn(ctx.modules, "systems") ? undefined : eq(system.kind, "service"));

/** In use, and nobody's named as an owner. */
export const withoutOwner = (tx: Tx) =>
  and(
    ne(system.lifecycle, "retired"),
    notExists(
      tx
        .select({ id: systemOwner.id })
        .from(systemOwner)
        .where(and(eq(systemOwner.organizationId, system.organizationId), eq(systemOwner.systemId, system.id))),
    ),
  );

/**
 * The systems this person is named as an owner of. A permission for those systems, and not a role: it ends when they're
 * taken off the list, or leave and lose their sign-in. Nobody has it while every module is off.
 */
export async function ownedSystemIds(tx: Tx, ctx: Context): Promise<Set<string>> {
  if (!anyModuleOn(ctx.modules)) return new Set();
  const rows = await tx
    .selectDistinct({ id: systemOwner.systemId })
    .from(systemOwner)
    .innerJoin(person, and(eq(person.organizationId, systemOwner.organizationId), eq(person.id, systemOwner.personId)))
    .where(and(eq(systemOwner.organizationId, ctx.organizationId), eq(person.userId, ctx.user.id)));
  return new Set(rows.map((r) => r.id));
}

/** Holds a system for a change that only admins and its owners can make. `what` finishes the sentence if they can't. */
export async function systemToEdit(tx: Tx, ctx: Context, id: string, what: string) {
  requireAnyModule(ctx);
  const [row] = await tx
    .select()
    .from(system)
    .where(and(shownSystems(ctx), eq(system.id, id)))
    .for("update");
  if (!row) throw notFound("System");
  if (ctx.role !== "admin" && !(await ownedSystemIds(tx, ctx)).has(id)) {
    throw new AppError(403, `Only admins and this ${row.kind}'s owners can ${what}`);
  }
  return row;
}
