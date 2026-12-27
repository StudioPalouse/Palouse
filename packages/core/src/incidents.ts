import { schema, type Tx } from "@palouse/db";
import type {
  CreateIncidentInput,
  Incident,
  IncidentImpactInput,
  IncidentPage,
  IncidentRef,
  UpdateIncidentInput,
} from "@palouse/schemas";
import { and, asc, desc, eq, ne, type SQL, sql } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { refuseSecrets } from "./secrets.ts";
import { reviewerFor, seenIncidents } from "./submission-access.ts";
import { shownSystems, systemToEdit } from "./system-access.ts";

const { incident, incidentImpact, system, vendor } = schema;
type Row = typeof incident.$inferSelect;
const WRITTEN = ["title", "description", "sourceUrl", "references"];

const one = (ctx: Context, id: string) => and(eq(incident.organizationId, ctx.organizationId), eq(incident.id, id));
const newestFirst = [sql`${incident.occurredOn} desc nulls last`, desc(incident.createdAt), desc(incident.id)];

/** The impacts on systems that are shown now, for every incident or one. */
const impactsOf = (tx: Tx, ctx: Context, id?: string) =>
  tx
    .select({
      row: incidentImpact,
      system: { id: system.id, name: system.name, kind: system.kind, criticality: system.criticality },
    })
    .from(incidentImpact)
    .innerJoin(
      system,
      and(eq(system.organizationId, incidentImpact.organizationId), eq(system.id, incidentImpact.systemId)),
    )
    .where(and(shownSystems(ctx), id ? eq(incidentImpact.incidentId, id) : undefined))
    .orderBy(asc(system.name));

async function load(tx: Tx, ctx: Context, id?: string) {
  const rows = await tx
    .select({ row: incident, vendor })
    .from(incident)
    .leftJoin(vendor, and(eq(vendor.organizationId, incident.organizationId), eq(vendor.id, incident.vendorId)))
    .where(and(seenIncidents(ctx), id ? eq(incident.id, id) : undefined))
    .orderBy(...newestFirst);
  const impacts = await impactsOf(tx, ctx, id);
  return rows.map(({ row, vendor: theirs }) => {
    const on = impacts.filter((i) => i.row.incidentId === row.id);
    const n = (impact: string) => on.filter((i) => i.row.impact === impact).length;
    const view: Incident = {
      id: row.id,
      title: row.title,
      description: row.description,
      severity: row.severity,
      status: row.status,
      occurredOn: row.occurredOn,
      vendor: theirs && { id: theirs.id, name: theirs.name },
      sourceUrl: row.sourceUrl,
      references: row.references,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      systems: on.length,
      affected: n("affected"),
      unknown: n("unknown"),
      canEdit: ctx.role === "admin",
    };
    return { view, vendor: theirs, impacts: on };
  });
}

export function listIncidents(ctx: Context): Promise<Incident[]> {
  requireModule(ctx, "incidents");
  return inTenant(ctx, async (tx) => (await load(tx, ctx)).map((i) => i.view));
}

async function detail(tx: Tx, ctx: Context, id: string): Promise<IncidentPage> {
  const [found] = await load(tx, ctx, id);
  if (!found) throw notFound("Incident");
  const mayEdit = await reviewerFor(tx, ctx);
  return {
    ...found.view,
    vendorPages: found.vendor && { statusPageUrl: found.vendor.statusPageUrl, securityUrl: found.vendor.securityUrl },
    impacts: found.impacts.map(({ row, system: on }) => ({
      system: on,
      impact: row.impact,
      vendorResponse: row.vendorResponse,
      notes: row.notes,
      updatedAt: row.updatedAt.toISOString(),
      canEdit: mayEdit([on]),
    })),
  };
}

export function getIncident(ctx: Context, id: string): Promise<IncidentPage> {
  requireModule(ctx, "incidents");
  return inTenant(ctx, (tx) => detail(tx, ctx, id));
}

const ref = {
  id: incident.id,
  name: incident.title,
  severity: incident.severity,
  status: incident.status,
  occurredOn: incident.occurredOn,
};
export const incidentRefs = (tx: Tx, ctx: Context, where: SQL): Promise<IncidentRef[]> =>
  tx
    .select(ref)
    .from(incident)
    .where(and(seenIncidents(ctx), where))
    .orderBy(...newestFirst);

export const incidentsOn = (tx: Tx, ctx: Context, systemId: string) =>
  tx
    .select({ ...ref, impact: incidentImpact.impact, vendorResponse: incidentImpact.vendorResponse })
    .from(incidentImpact)
    .innerJoin(
      incident,
      and(eq(incident.organizationId, incidentImpact.organizationId), eq(incident.id, incidentImpact.incidentId)),
    )
    .where(and(seenIncidents(ctx), eq(incidentImpact.systemId, systemId)))
    .orderBy(...newestFirst);

async function holdVendor(tx: Tx, ctx: Context, id: string | null | undefined) {
  if (!id) return;
  const [found] = await tx
    .select({ id: vendor.id })
    .from(vendor)
    .where(and(eq(vendor.organizationId, ctx.organizationId), eq(vendor.id, id)))
    .for("key share");
  if (!found) throw new AppError(400, "Choose a vendor from the list");
}

const check = (input: UpdateIncidentInput) =>
  refuseSecrets(input.title, input.description, input.sourceUrl, input.references);

/** One for a vendor starts with each of its systems that's in use, so somebody checks them all. */
export function createIncident(ctx: Context, input: CreateIncidentInput): Promise<IncidentPage> {
  requireModule(ctx, "incidents");
  requireRole(ctx, "admin");
  check(input);
  return inTenant(ctx, async (tx) => {
    // Systems before their vendor, in the order that changing a vendor holds them.
    const systems = input.vendorId
      ? await tx
          .select({ id: system.id })
          .from(system)
          .where(and(shownSystems(ctx), eq(system.vendorId, input.vendorId), ne(system.lifecycle, "retired")))
          .orderBy(asc(system.id))
          .for("share")
      : [];
    await holdVendor(tx, ctx, input.vendorId);
    const [row] = await tx
      .insert(incident)
      .values({
        ...input,
        organizationId: ctx.organizationId,
        resolvedAt: input.status === "resolved" ? new Date() : null,
      })
      .returning();
    if (!row) throw new Error("The incident was not created");
    if (systems.length) {
      await tx
        .insert(incidentImpact)
        .values(systems.map((s) => ({ organizationId: ctx.organizationId, incidentId: row.id, systemId: s.id })));
    }
    await audit(tx, ctx, {
      action: "incident.created",
      entity: { type: "incident", id: row.id },
      after: { severity: row.severity, status: row.status, vendorId: row.vendorId, occurredOn: row.occurredOn },
    });
    return detail(tx, ctx, row.id);
  });
}

async function lock(tx: Tx, ctx: Context, id: string): Promise<Row> {
  const [row] = await tx.select().from(incident).where(one(ctx, id)).for("update");
  if (!row) throw notFound("Incident");
  return row;
}

const facts = ({ id, organizationId, resolvedAt, createdAt, ...rest }: Row) => rest;

export function updateIncident(ctx: Context, id: string, input: UpdateIncidentInput): Promise<IncidentPage> {
  requireModule(ctx, "incidents");
  requireRole(ctx, "admin");
  check(input);
  return inTenant(ctx, async (tx) => {
    await holdVendor(tx, ctx, input.vendorId);
    const current = await lock(tx, ctx, id);
    const resolved = (input.status ?? current.status) === "resolved";
    const [row] = await tx
      .update(incident)
      .set({ ...input, resolvedAt: resolved ? (current.resolvedAt ?? new Date()) : null })
      .where(one(ctx, id))
      .returning();
    if (!row) throw notFound("Incident");
    const change = changesTo(facts(current), facts(row), WRITTEN);
    if (change) await audit(tx, ctx, { action: "incident.updated", entity: { type: "incident", id }, ...change });
    return detail(tx, ctx, id);
  });
}

export function deleteIncident(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "incidents");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx, id);
    await tx.delete(incident).where(one(ctx, id));
    await audit(tx, ctx, { action: "incident.deleted", entity: { type: "incident", id } });
  });
}

const impactOn = (ctx: Context, id: string, systemId: string) =>
  and(
    eq(incidentImpact.organizationId, ctx.organizationId),
    eq(incidentImpact.incidentId, id),
    eq(incidentImpact.systemId, systemId),
  );

/** Adds the system to the incident if it isn't there yet. */
export function setIncidentImpact(
  ctx: Context,
  id: string,
  systemId: string,
  input: Required<IncidentImpactInput>,
): Promise<IncidentPage> {
  requireModule(ctx, "incidents");
  refuseSecrets(input.vendorResponse, input.notes);
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, systemId, "record what an incident means for it");
    await lock(tx, ctx, id);
    const [before] = await tx
      .select()
      .from(incidentImpact)
      .where(impactOn(ctx, id, systemId));
    await tx
      .insert(incidentImpact)
      .values({ ...input, organizationId: ctx.organizationId, incidentId: id, systemId })
      .onConflictDoUpdate({
        target: [incidentImpact.organizationId, incidentImpact.incidentId, incidentImpact.systemId],
        set: { ...input, updatedAt: new Date() },
      });
    const words = (["vendorResponse", "notes"] as const).filter((k) => input[k] !== (before?.[k] ?? ""));
    if (!before || before.impact !== input.impact || words.length) {
      await audit(tx, ctx, {
        action: "incident.impact_set",
        entity: { type: "incident", id },
        before: { system: name, impact: before?.impact ?? null },
        after: { system: name, impact: input.impact, ...(words.length ? { changed: words } : {}) },
      });
    }
    return detail(tx, ctx, id);
  });
}

export function removeIncidentImpact(ctx: Context, id: string, systemId: string): Promise<void> {
  requireModule(ctx, "incidents");
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, systemId, "take it off an incident");
    await lock(tx, ctx, id);
    const [gone] = await tx
      .delete(incidentImpact)
      .where(impactOn(ctx, id, systemId))
      .returning();
    if (!gone) throw notFound("System");
    await audit(tx, ctx, {
      action: "incident.impact_removed",
      entity: { type: "incident", id },
      before: { system: name, impact: gone.impact },
    });
  });
}
