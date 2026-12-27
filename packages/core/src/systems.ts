import { schema, type Tx } from "@palouse/db";
import {
  type AppSystemInput,
  CLASSIFICATIONS,
  type Classification,
  moduleOn,
  type System,
  systemKey,
  type UpdateSystemInput,
} from "@palouse/schemas";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { checkTeam } from "./directory.ts";
import { AppError, notFound } from "./errors.ts";

const { app, appSystem, person, system, systemOwner, team } = schema;
type Row = typeof system.$inferSelect;

const moreSensitive = (a: Classification, b: Classification) =>
  CLASSIFICATIONS.indexOf(a) >= CLASSIFICATIONS.indexOf(b) ? a : b;

/**
 * The systems this person is named as an owner of. A permission for those systems, and not a role: it ends when they're
 * taken off the list, or leave and lose their sign-in. Nobody has it while the Systems module is off.
 */
export async function ownedSystemIds(tx: Tx, ctx: Context): Promise<Set<string>> {
  if (!moduleOn(ctx.modules, "systems")) return new Set();
  const rows = await tx
    .selectDistinct({ id: systemOwner.systemId })
    .from(systemOwner)
    .innerJoin(person, and(eq(person.organizationId, systemOwner.organizationId), eq(person.id, systemOwner.personId)))
    .where(and(eq(systemOwner.organizationId, ctx.organizationId), eq(person.userId, ctx.user.id)));
  return new Set(rows.map((r) => r.id));
}

/** Every system, with the apps in use that depend on it. */
export function listSystems(ctx: Context): Promise<System[]> {
  return inTenant(ctx, async (tx) => {
    const systems = await tx
      .select({ system, supportTeam: { id: team.id, name: team.name } })
      .from(system)
      .leftJoin(team, and(eq(team.organizationId, system.organizationId), eq(team.id, system.supportTeamId)))
      .where(eq(system.organizationId, ctx.organizationId))
      .orderBy(asc(system.name));
    const links = await tx
      .select({ link: appSystem, name: app.name, riskTier: app.riskTier })
      .from(appSystem)
      .innerJoin(app, and(eq(app.organizationId, appSystem.organizationId), eq(app.id, appSystem.appId)))
      .where(and(eq(appSystem.organizationId, ctx.organizationId), isNull(app.retiredAt)))
      .orderBy(asc(app.name));
    const on = moduleOn(ctx.modules, "systems");
    const mine = await ownedSystemIds(tx, ctx);
    const owners = on
      ? await tx
          .select({ systemId: systemOwner.systemId, id: person.id, name: person.name, kind: systemOwner.kind })
          .from(systemOwner)
          .innerJoin(
            person,
            and(eq(person.organizationId, systemOwner.organizationId), eq(person.id, systemOwner.personId)),
          )
          .where(eq(systemOwner.organizationId, ctx.organizationId))
          .orderBy(asc(person.name), asc(systemOwner.kind))
      : [];
    return systems.map(({ system: s, supportTeam }) => ({
      id: s.id,
      name: s.name,
      canRename: ctx.role !== "member" || mine.has(s.id),
      details: on
        ? {
            kind: s.kind,
            description: s.description,
            category: s.category,
            vendorName: s.vendorName,
            url: s.url,
            statusPageUrl: s.statusPageUrl,
            lifecycle: s.lifecycle,
            criticality: s.criticality,
            isPlatform: s.isPlatform,
            support: s.supportKind && s.supportContact ? { kind: s.supportKind, contact: s.supportContact } : null,
            supportTeam,
            owners: owners.filter((o) => o.systemId === s.id).map(({ systemId, ...o }) => o),
            canEdit: ctx.role === "admin" || mine.has(s.id),
          }
        : null,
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

/** What the activity log keeps about a system's details. */
const facts = ({ id, organizationId, name, nameKey, externalRefs, createdAt, ...details }: Row) => details;
const WRITTEN = ["description", "category", "vendorName", "url", "statusPageUrl", "supportContact"];

/** Reviewers can rename and combine any system. A system's owners can change everything about it, except combine it. */
async function checkMayChange(tx: Tx, ctx: Context, id: string, input: UpdateSystemInput) {
  const { name, combine, ...details } = input;
  const owns = (await ownedSystemIds(tx, ctx)).has(id);
  if (Object.keys(details).length && ctx.role !== "admin" && !owns) {
    throw new AppError(403, "Only admins and this system's owners can change its details");
  }
  if (ctx.role !== "member") return;
  if (!owns) throw new AppError(403, "Only admins, reviewers and this system's owners can rename it");
  if (combine) throw new AppError(403, "Only admins and reviewers can combine systems");
}

async function updateDetails(tx: Tx, ctx: Context, current: Row, input: UpdateSystemInput) {
  const { name, combine, support, ...details } = input;
  if (support === undefined && !Object.keys(details).length) return;
  await checkTeam(tx, ctx, details.supportTeamId);
  const [updated] = await tx
    .update(system)
    .set({
      ...details,
      ...(support === undefined
        ? {}
        : { supportKind: support?.kind ?? null, supportContact: support?.contact ?? null }),
    })
    .where(and(eq(system.organizationId, ctx.organizationId), eq(system.id, current.id)))
    .returning();
  if (!updated) throw notFound("System");
  const change = changesTo(facts(current), facts(updated), WRITTEN);
  if (change) {
    await audit(tx, ctx, {
      action: "system.updated",
      entity: { type: "system", id: current.id, name: updated.name },
      ...change,
    });
  }
}

/** Moves the owners, and fills in what the system that stays doesn't have. Where both have something, it keeps its own. */
async function moveDetails(tx: Tx, ctx: Context, from: Row, to: Row) {
  const support = to.supportKind ? to : from;
  await tx
    .update(system)
    .set({
      description: to.description || from.description,
      category: to.category ?? from.category,
      vendorName: to.vendorName ?? from.vendorName,
      url: to.url ?? from.url,
      statusPageUrl: to.statusPageUrl ?? from.statusPageUrl,
      isPlatform: to.isPlatform || from.isPlatform,
      supportKind: support.supportKind,
      supportContact: support.supportContact,
      supportTeamId: to.supportTeamId ?? from.supportTeamId,
    })
    .where(and(eq(system.organizationId, ctx.organizationId), eq(system.id, to.id)));
  const theirs = and(eq(systemOwner.organizationId, ctx.organizationId), eq(systemOwner.systemId, from.id));
  const owners = await tx.delete(systemOwner).where(theirs).returning();
  if (!owners.length) return;
  await tx
    .insert(systemOwner)
    .values(owners.map((o) => ({ ...o, systemId: to.id })))
    .onConflictDoNothing();
}

/** Change a system. If a new name belongs to another one, the two can be combined. */
export function updateSystem(ctx: Context, id: string, input: UpdateSystemInput): Promise<{ id: string }> {
  const { name, combine, ...details } = input;
  if (Object.keys(details).length) requireModule(ctx, "systems");
  if (details.kind === "service") requireModule(ctx, "services");
  if (!moduleOn(ctx.modules, "systems")) requireRole(ctx, "admin", "reviewer");
  const mine = eq(system.organizationId, ctx.organizationId);
  return inTenant(ctx, async (tx) => {
    // Lock in one order, so two people combining the same pair can't block each other.
    const all = await tx.select().from(system).where(mine).orderBy(asc(system.id)).for("update");
    const current = all.find((s) => s.id === id);
    if (!current) throw notFound("System");
    await checkMayChange(tx, ctx, id, input);
    const key = name === undefined ? current.nameKey : systemKey(name);
    const other = all.find((s) => s.nameKey === key && s.id !== id);
    if (!other) {
      if (name !== undefined && current.name !== name) {
        await tx
          .update(system)
          .set({ name, nameKey: key })
          .where(and(mine, eq(system.id, id)));
        await audit(tx, ctx, {
          action: "system.renamed",
          entity: { type: "system", id, name },
          before: { name: current.name },
          after: { name },
        });
      }
      await updateDetails(tx, ctx, current, input);
      return { id };
    }
    if (!combine) throw new AppError(409, `There's already a system called ${other.name}`);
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
    await moveDetails(tx, ctx, current, other);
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
