import { schema, type Tx } from "@palouse/db";
import {
  type AppSystemInput,
  anyModuleOn,
  CLASSIFICATIONS,
  type Classification,
  type Cost,
  type CreateSystemInput,
  costText,
  moduleOn,
  type NewSystems,
  type PersonRef,
  RISK_LEVELS,
  type System,
  type SystemOwnerInput,
  type SystemPage,
  type SystemUpdate,
  systemKey,
  type UpdateSystemInput,
} from "@palouse/schemas";
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireAnyModule, requireModule, requireRole } from "./context.ts";
import { checkTeam, listed } from "./directory.ts";
import { AppError, notFound } from "./errors.ts";
import { incidentsOn } from "./incidents.ts";
import { recordReleases } from "./release.ts";
import { dismissSeen, rememberName } from "./seen-systems.ts";
import { artifactRefs, seenArtifacts, useCasesOn } from "./submission-access.ts";
import { ownedSystemIds, shownSystems, systemToEdit } from "./system-access.ts";
import { askSeenAgain, checkMayTakeOff, moveSystemApprovals, syncSystemApprovals, usesOf } from "./system-needs.ts";
import { openProblems, updatesOf } from "./system-status.ts";
import { vendorNamed } from "./vendors.ts";

const { aiCapability, aiProfile, aiRequest, aiRollout, aiUsage } = schema;
const { app, appSystem, artifact, incident, incidentImpact, person, system, systemLogo, systemOwner, systemUpdate } =
  schema;
const { systemAlias, team, useCase, useCaseSystem, vendor } = schema;
export type SystemRow = typeof system.$inferSelect;
type Row = SystemRow;

const moreSensitive = (a: Classification, b: Classification) =>
  CLASSIFICATIONS.indexOf(a) >= CLASSIFICATIONS.indexOf(b) ? a : b;

export const costOf = (s: Row): Cost | null =>
  s.costAmount !== null && s.costCurrency && s.costPeriod
    ? { amount: s.costAmount, currency: s.costCurrency, period: s.costPeriod }
    : null;

/** The one place that reads systems for people, so what someone can't see is left out here for every way of asking. */
async function loadSystems(tx: Tx, ctx: Context, id?: string): Promise<System[]> {
  const on = anyModuleOn(ctx.modules);
  const systems = await tx
    .select({ system, supportTeam: { id: team.id, name: team.name }, logoAt: systemLogo.updatedAt })
    .from(system)
    .leftJoin(team, and(eq(team.organizationId, system.organizationId), eq(team.id, system.supportTeamId)))
    .leftJoin(systemLogo, and(eq(systemLogo.organizationId, system.organizationId), eq(systemLogo.systemId, system.id)))
    .where(and(shownSystems(ctx), id ? eq(system.id, id) : undefined))
    .orderBy(asc(system.name));
  const links = await tx
    .select({ link: appSystem, name: app.name, riskTier: app.riskTier })
    .from(appSystem)
    .innerJoin(app, and(eq(app.organizationId, appSystem.organizationId), eq(app.id, appSystem.appId)))
    .where(
      and(
        eq(appSystem.organizationId, ctx.organizationId),
        isNull(app.retiredAt),
        id ? eq(appSystem.systemId, id) : undefined,
      ),
    )
    .orderBy(asc(app.name));
  const mine = await ownedSystemIds(tx, ctx);
  const problems = on ? await openProblems(tx, ctx) : new Map<string, SystemUpdate>();
  const owners = on
    ? await tx
        .select({
          id: systemOwner.id,
          systemId: systemOwner.systemId,
          personId: person.id,
          name: person.name,
          kind: systemOwner.kind,
          userId: person.userId,
        })
        .from(systemOwner)
        .innerJoin(
          person,
          and(eq(person.organizationId, systemOwner.organizationId), eq(person.id, systemOwner.personId)),
        )
        .where(and(eq(systemOwner.organizationId, ctx.organizationId), id ? eq(systemOwner.systemId, id) : undefined))
        .orderBy(asc(person.name), asc(systemOwner.kind))
    : [];
  return systems.map(({ system: s, supportTeam, logoAt }) => ({
    id: s.id,
    name: s.name,
    canRename: ctx.role !== "member" || mine.has(s.id),
    details: on
      ? {
          kind: s.kind,
          description: s.description,
          category: s.category,
          vendorName: s.vendorName,
          vendorId: moduleOn(ctx.modules, "vendors") ? s.vendorId : null,
          url: s.url,
          statusPageUrl: s.statusPageUrl,
          lifecycle: s.lifecycle,
          criticality: s.criticality,
          isPlatform: s.isPlatform,
          support: s.supportKind && s.supportContact ? { kind: s.supportKind, contact: s.supportContact } : null,
          supportTeam,
          renewalDate: s.renewalDate,
          noticeDays: s.noticeDays,
          contract:
            ctx.role !== "member" || mine.has(s.id) ? { cost: costOf(s), seats: s.seats, url: s.contractUrl } : null,
          owners: owners
            .filter((o) => o.systemId === s.id)
            .map(({ systemId, userId, ...o }) => ({ ...o, canSignIn: !!userId })),
          problem: problems.get(s.id) ?? null,
          logoAt: logoAt?.toISOString() ?? null,
          canEdit: ctx.role === "admin" || mine.has(s.id),
        }
      : null,
    approval: { needed: s.needsApproval, note: s.approvalNote },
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
}

/** Every system, with the apps in use that depend on it. */
export const listSystems = (ctx: Context): Promise<System[]> => inTenant(ctx, (tx) => loadSystems(tx, ctx));

export function getSystem(ctx: Context, id: string): Promise<SystemPage> {
  requireAnyModule(ctx);
  return inTenant(ctx, async (tx) => {
    const [found] = await loadSystems(tx, ctx, id);
    if (!found?.details) throw notFound("System");
    const { details } = found;
    const [theirs] = details.vendorId
      ? await tx
          .select()
          .from(vendor)
          .where(and(eq(vendor.organizationId, ctx.organizationId), eq(vendor.id, details.vendorId)))
      : [];
    const own = details.statusPageUrl;
    const url = own ?? theirs?.statusPageUrl;
    return {
      ...found,
      details,
      updates: await updatesOf(tx, ctx, id, 10),
      statusPage: url ? { url, vendors: !own } : null,
      vendor: theirs
        ? {
            id: theirs.id,
            name: theirs.name,
            website: theirs.website,
            contactName: theirs.contactName,
            contactEmail: theirs.contactEmail,
            contactPhone: theirs.contactPhone,
          }
        : null,
      useCases: moduleOn(ctx.modules, "use_cases") ? await useCasesOn(tx, ctx, id) : null,
      artifacts: moduleOn(ctx.modules, "artifacts") ? await artifactRefs(tx, ctx, eq(artifact.systemId, id)) : null,
      incidents: moduleOn(ctx.modules, "incidents") ? await incidentsOn(tx, ctx, id) : null,
      canDelete: ctx.role === "admin",
    };
  });
}

/** What to save for what someone filled in. */
async function columnsFrom(tx: Tx, ctx: Context, input: Omit<CreateSystemInput, "name">) {
  const { support, vendorName, cost, ...columns } = input;
  await checkTeam(tx, ctx, input.supportTeamId);
  return {
    ...columns,
    ...(support === undefined ? {} : { supportKind: support?.kind ?? null, supportContact: support?.contact ?? null }),
    ...(cost === undefined
      ? {}
      : { costAmount: cost?.amount ?? null, costCurrency: cost?.currency ?? null, costPeriod: cost?.period ?? null }),
    ...(vendorName === undefined ? {} : await vendorNamed(tx, ctx, vendorName)),
  };
}

function checkMayAdd(ctx: Context, inputs: CreateSystemInput[]) {
  requireAnyModule(ctx);
  requireRole(ctx, "admin");
  if (inputs.some((i) => i.kind === "service")) requireModule(ctx, "services");
}

/** Returns null if there's already a system with that name. */
export async function addSystem(tx: Tx, ctx: Context, input: CreateSystemInput) {
  const { name, ...details } = input;
  const [row] = await tx
    .insert(system)
    .values({
      ...(await columnsFrom(tx, ctx, details)),
      name,
      nameKey: systemKey(name),
      organizationId: ctx.organizationId,
    })
    .onConflictDoNothing()
    .returning();
  if (row) await audit(tx, ctx, { action: "system.created", entity: { type: "system", id: row.id, name: row.name } });
  return row ?? null;
}

export async function createSystem(ctx: Context, input: CreateSystemInput): Promise<PersonRef> {
  checkMayAdd(ctx, [input]);
  return inTenant(ctx, async (tx) => {
    const added = await addSystem(tx, ctx, input);
    if (!added) throw new AppError(409, `There's already a system called ${input.name}`);
    return { id: added.id, name: added.name };
  });
}

/** Many at once, as from the starter catalog. Names that are already here are skipped, and any other problem stops it. */
export async function createSystems(ctx: Context, inputs: CreateSystemInput[]): Promise<NewSystems> {
  checkMayAdd(ctx, inputs);
  return inTenant(ctx, async (tx) => {
    const result: NewSystems = { created: [], skipped: [] };
    const here = await tx
      .select({ key: system.nameKey })
      .from(system)
      .where(eq(system.organizationId, ctx.organizationId));
    const taken = new Set(here.map((s) => s.key));
    for (const input of inputs) {
      // Checked first, so skipping one doesn't add its vendor.
      const added = taken.has(systemKey(input.name)) ? null : await addSystem(tx, ctx, input);
      if (added) result.created.push({ id: added.id, name: added.name });
      else result.skipped.push(input.name);
      taken.add(systemKey(input.name));
    }
    return result;
  });
}

/** Artifacts that stop a system from going, or null. Ones that were declined aren't part of the list, so they don't. */
async function builtOn(tx: Tx, ctx: Context, id: string) {
  const here = and(
    eq(artifact.organizationId, ctx.organizationId),
    eq(artifact.systemId, id),
    ne(artifact.reviewStatus, "declined"),
  );
  const artifacts = await tx.select({ id: artifact.id }).from(artifact).where(here);
  if (!artifacts.length) return null;
  const named = await tx
    .select({ name: artifact.name })
    .from(artifact)
    .where(and(here, seenArtifacts(tx, ctx)))
    .orderBy(asc(artifact.name));
  if (!named.length) return "Artifacts are built on it. Turn on the Artifacts module, then move or delete them first.";
  return `${listed(named.map((a) => a.name))} ${named.length === 1 ? "is" : "are"} built on it. Move or delete ${named.length === 1 ? "it" : "them"} first.`;
}

const requestsFor = (ctx: Context, id: string) =>
  and(
    eq(aiRequest.organizationId, ctx.organizationId),
    or(eq(aiRequest.systemId, id), eq(aiRequest.resultSystemId, id)),
  );

/** Requests for AI tools keep what was decided, without the system. */
async function forgetInRequests(tx: Tx, ctx: Context, id: string) {
  const rows = await tx.select().from(aiRequest).where(requestsFor(ctx, id)).orderBy(asc(aiRequest.id)).for("update");
  for (const row of rows) {
    const [about, result] = [row.systemId === id, row.resultSystemId === id];
    const change = { ...(about ? { systemId: null } : {}), ...(result ? { resultSystemId: null } : {}) };
    await tx
      .update(aiRequest)
      .set({ ...change, version: row.version + 1 })
      .where(and(eq(aiRequest.organizationId, ctx.organizationId), eq(aiRequest.id, row.id)));
    await audit(tx, ctx, {
      action: "ai_request.updated",
      entity: { type: "ai_request", id: row.id },
      before: { systemId: id },
      after: { systemId: null },
    });
  }
}

/**
 * Refused while an app names it, even a retired one, because the app would lose what it says about its data. The same
 * goes for artifacts. Use cases, incidents and requests for AI tools stay, without it.
 */
export function deleteSystem(ctx: Context, id: string): Promise<void> {
  requireAnyModule(ctx);
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, id, "delete it");
    // Everyone here can see every app's name.
    const apps = await tx
      .select({ name: app.name })
      .from(appSystem)
      .innerJoin(app, and(eq(app.organizationId, appSystem.organizationId), eq(app.id, appSystem.appId)))
      .where(and(eq(appSystem.organizationId, ctx.organizationId), eq(appSystem.systemId, id)))
      .orderBy(asc(app.name));
    if (apps.length) {
      const names = listed(apps.map((a) => a.name));
      throw new AppError(409, `${names} ${apps.length === 1 ? "uses" : "use"} it. Take it off there first.`);
    }
    const artifacts = await builtOn(tx, ctx, id);
    if (artifacts) throw new AppError(409, artifacts);
    const declined = await tx
      .delete(artifact)
      .where(and(eq(artifact.organizationId, ctx.organizationId), eq(artifact.systemId, id)))
      .returning({ id: artifact.id });
    for (const { id: artifactId } of declined) {
      await audit(tx, ctx, { action: "artifact.deleted", entity: { type: "artifact", id: artifactId } });
    }
    await forgetInRequests(tx, ctx, id);
    const theirs = [systemOwner, systemUpdate, systemLogo, useCaseSystem, incidentImpact];
    for (const table of [...theirs, aiProfile, aiCapability, aiUsage, aiRollout]) {
      await tx.delete(table).where(and(eq(table.organizationId, ctx.organizationId), eq(table.systemId, id)));
    }
    await tx.delete(system).where(and(eq(system.organizationId, ctx.organizationId), eq(system.id, id)));
    await audit(tx, ctx, { action: "system.deleted", entity: { type: "system", id, name } });
  });
}

export function addSystemOwner(ctx: Context, id: string, input: SystemOwnerInput): Promise<{ id: string }> {
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, id, "name its owners");
    const [who] = await tx
      .select({ id: person.id })
      .from(person)
      .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, input.personId)))
      .for("key share");
    if (!who) throw new AppError(400, "Choose a person from the list");
    return addOwner(tx, ctx, { id, name }, input);
  });
}

/** Only call with a system that's held, and a person who's in this organization. */
export async function addOwner(tx: Tx, ctx: Context, { id, name }: PersonRef, input: SystemOwnerInput) {
  const [row] = await tx
    .insert(systemOwner)
    .values({ ...input, systemId: id, organizationId: ctx.organizationId })
    .onConflictDoNothing()
    .returning({ id: systemOwner.id });
  if (!row) throw new AppError(409, "They're already listed as that kind of owner");
  await audit(tx, ctx, {
    action: "system.owner_added",
    entity: { type: "system", id, name },
    after: { ownerId: input.personId, kind: input.kind },
  });
  return row;
}

export function removeSystemOwner(ctx: Context, id: string, ownerId: string): Promise<void> {
  return inTenant(ctx, async (tx) => {
    const { name } = await systemToEdit(tx, ctx, id, "name its owners");
    const [gone] = await tx
      .delete(systemOwner)
      .where(
        and(
          eq(systemOwner.organizationId, ctx.organizationId),
          eq(systemOwner.systemId, id),
          eq(systemOwner.id, ownerId),
        ),
      )
      .returning();
    if (!gone) throw notFound("Owner");
    await audit(tx, ctx, {
      action: "system.owner_removed",
      entity: { type: "system", id, name },
      before: { ownerId: gone.personId, kind: gone.kind },
    });
  });
}

/** What the activity log keeps about a system's details. */
const facts = (row: Row) => {
  const { id, organizationId, name, nameKey, vendorName, externalRefs, createdAt, approvalNote, ...rest } = row;
  const { costAmount, costCurrency, costPeriod, ...details } = rest;
  const cost = costOf(row);
  return { ...details, cost: cost && costText(cost) };
};
const WRITTEN = ["description", "category", "url", "statusPageUrl", "supportContact", "contractUrl"];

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

export async function updateDetails(tx: Tx, ctx: Context, current: Row, input: UpdateSystemInput): Promise<Row> {
  const { name, combine, ...details } = input;
  if (!Object.keys(details).length) return current;
  const [updated] = await tx
    .update(system)
    .set(await columnsFrom(tx, ctx, details))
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
  return updated;
}

/**
 * Moves everything that hangs off a system, and fills in what the one that stays doesn't have. Where both have
 * something, it keeps its own. A new table with a system in it needs a place here.
 */
async function moveDetails(tx: Tx, ctx: Context, from: Row, to: Row) {
  const support = to.supportKind ? to : from;
  const { vendorId, vendorName } = to.vendorName ? to : from;
  const { costAmount, costCurrency, costPeriod } = costOf(to) ? to : from;
  await tx
    .update(system)
    .set({
      // One that's out of sight mustn't take the other with it.
      kind: anyModuleOn(ctx.modules) && !moduleOn(ctx.modules, "services") ? "system" : to.kind,
      description: to.description || from.description,
      category: to.category ?? from.category,
      vendorId,
      vendorName,
      url: to.url ?? from.url,
      statusPageUrl: to.statusPageUrl ?? from.statusPageUrl,
      isPlatform: to.isPlatform || from.isPlatform,
      supportKind: support.supportKind,
      supportContact: support.supportContact,
      supportTeamId: to.supportTeamId ?? from.supportTeamId,
      renewalDate: to.renewalDate ?? from.renewalDate,
      noticeDays: to.noticeDays ?? from.noticeDays,
      costAmount,
      costCurrency,
      costPeriod,
      seats: to.seats ?? from.seats,
      contractUrl: to.contractUrl ?? from.contractUrl,
      // The stricter of the two, with what its admin wanted to hear.
      needsApproval: to.needsApproval || from.needsApproval,
      approvalNote:
        (to.needsApproval ? to.approvalNote : "") || (from.needsApproval ? from.approvalNote : to.approvalNote),
    })
    .where(and(eq(system.organizationId, ctx.organizationId), eq(system.id, to.id)));
  await tx
    .update(artifact)
    .set({ systemId: to.id })
    .where(and(eq(artifact.organizationId, ctx.organizationId), eq(artifact.systemId, from.id)));
  await moveImpacts(tx, ctx, from, to);
  await moveAiRecords(tx, ctx, from, to);
  // Held first, as whoever deletes one does, so the two can't wait for each other.
  await tx
    .select({ id: useCase.id })
    .from(useCase)
    .where(
      and(
        eq(useCase.organizationId, ctx.organizationId),
        inArray(
          useCase.id,
          tx
            .select({ id: useCaseSystem.useCaseId })
            .from(useCaseSystem)
            .where(and(eq(useCaseSystem.organizationId, ctx.organizationId), eq(useCaseSystem.systemId, from.id))),
        ),
      ),
    )
    .orderBy(asc(useCase.id))
    .for("key share");
  // Each keeps its id and date. An owner or a logo that the other system has too isn't added twice.
  for (const table of [systemOwner, systemUpdate, systemLogo, useCaseSystem]) {
    const moved = await tx
      .delete(table)
      .where(and(eq(table.organizationId, ctx.organizationId), eq(table.systemId, from.id)))
      .returning();
    if (!moved.length) continue;
    await tx
      .insert(table)
      .values(moved.map((row) => ({ ...row, systemId: to.id })) as never)
      .onConflictDoNothing();
  }
}

/** What's kept about an AI tool. Where both have some for the same day or team, the one that stays keeps its own. */
async function moveAiRecords(tx: Tx, ctx: Context, from: Row, to: Row) {
  const mine = (table: typeof aiProfile | typeof aiCapability | typeof aiUsage | typeof aiRollout, id: string) =>
    and(eq(table.organizationId, ctx.organizationId), eq(table.systemId, id));
  await tx
    .select({ id: aiRequest.id })
    .from(aiRequest)
    .where(requestsFor(ctx, from.id))
    .orderBy(asc(aiRequest.id))
    .for("update");
  for (const field of ["systemId", "resultSystemId"] as const) {
    await tx
      .update(aiRequest)
      .set({ [field]: to.id })
      .where(and(eq(aiRequest.organizationId, ctx.organizationId), eq(aiRequest[field], from.id)));
  }
  await tx.update(aiCapability).set({ systemId: to.id }).where(mine(aiCapability, from.id));
  for (const table of [aiUsage, aiRollout]) {
    const moved = await tx.delete(table).where(mine(table, from.id)).returning();
    if (!moved.length) continue;
    await tx
      .insert(table)
      .values(moved.map((row) => ({ ...row, systemId: to.id })) as never)
      .onConflictDoNothing();
  }
  const [theirs] = await tx.delete(aiProfile).where(mine(aiProfile, from.id)).returning();
  if (!theirs) return;
  const [kept] = await tx.select().from(aiProfile).where(mine(aiProfile, to.id));
  if (!kept) {
    await tx.insert(aiProfile).values({ ...theirs, systemId: to.id });
    return;
  }
  const [risk] = [...RISK_LEVELS].reverse().filter((l) => l === theirs.riskLevel || l === kept.riskLevel);
  const dates = [theirs.reviewDue, kept.reviewDue].filter((d) => d !== null).sort();
  await tx
    .update(aiProfile)
    .set({
      // The careful answer of the two: more risk, and a review sooner.
      riskLevel: risk ?? kept.riskLevel,
      reviewDue: dates[0] ?? null,
      approvedAt: kept.approvedAt ?? theirs.approvedAt,
      expectedUsers: kept.expectedUsers ?? theirs.expectedUsers,
      conditions: [...new Set([kept.conditions, theirs.conditions].filter(Boolean))].join("\n"),
      notes: kept.notes || theirs.notes,
    })
    .where(mine(aiProfile, to.id));
}

/** Where an incident names both, what's recorded for the one that stays is kept, and its blanks are filled in. */
async function moveImpacts(tx: Tx, ctx: Context, from: Row, to: Row) {
  const mine = eq(incidentImpact.organizationId, ctx.organizationId);
  const on = (systemId: string) => and(mine, eq(incidentImpact.systemId, systemId));
  const incidents = await tx
    .select({ id: incidentImpact.incidentId })
    .from(incidentImpact)
    .where(on(from.id))
    .orderBy(asc(incidentImpact.incidentId));
  if (!incidents.length) return;
  await tx
    .select({ id: incident.id })
    .from(incident)
    .where(
      and(
        eq(incident.organizationId, ctx.organizationId),
        inArray(
          incident.id,
          incidents.map((i) => i.id),
        ),
      ),
    )
    .orderBy(asc(incident.id))
    .for("key share");
  const kept = await tx.select().from(incidentImpact).where(on(to.id));
  for (const row of await tx.delete(incidentImpact).where(on(from.id)).returning()) {
    const twin = kept.find((k) => k.incidentId === row.incidentId);
    if (!twin) await tx.insert(incidentImpact).values({ ...row, systemId: to.id });
    else {
      await tx
        .update(incidentImpact)
        .set({
          impact: twin.impact === "unknown" ? row.impact : twin.impact,
          vendorResponse: twin.vendorResponse || row.vendorResponse,
          notes: twin.notes || row.notes,
        })
        .where(and(mine, eq(incidentImpact.id, twin.id)));
    }
  }
}

/** All of them, always in one order, so two people changing the same ones can't block each other. */
export const holdSystems = (tx: Tx, ctx: Context): Promise<Row[]> =>
  tx.select().from(system).where(eq(system.organizationId, ctx.organizationId)).orderBy(asc(system.id)).for("update");

/** Change a system. If a new name belongs to another one, the two can be combined. */
export function updateSystem(ctx: Context, id: string, input: UpdateSystemInput): Promise<{ id: string }> {
  const { name, combine, ...details } = input;
  if (Object.keys(details).length) requireAnyModule(ctx);
  if (details.kind === "service") requireModule(ctx, "services");
  if (!anyModuleOn(ctx.modules)) requireRole(ctx, "admin", "reviewer");
  const mine = eq(system.organizationId, ctx.organizationId);
  return inTenant(ctx, async (tx) => {
    const all = await holdSystems(tx, ctx);
    const current = all.find((s) => s.id === id);
    if (!current) throw notFound("System");
    // Services are out of sight while their module is off.
    if (current.kind === "service" && anyModuleOn(ctx.modules)) requireModule(ctx, "services");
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
        if (key !== current.nameKey) {
          await rememberName(tx, ctx.organizationId, current.nameKey, id);
          // Code that has the new name may now point to it.
          await syncSystemApprovals(tx, ctx, { systemIds: [id] });
        }
      }
      await updateDetails(tx, ctx, current, input);
      return { id };
    }
    if (!combine) throw new AppError(409, `There's already a system called ${other.name}`);
    const uses = await usesOf(tx, ctx.organizationId, { systemIds: [id, other.id] });
    const links = await tx
      .select()
      .from(appSystem)
      .where(and(eq(appSystem.organizationId, ctx.organizationId), inArray(appSystem.systemId, [id, other.id])));
    for (const link of links.filter((l) => l.systemId === id)) {
      const twin = links.find((l) => l.systemId === other.id && l.appId === link.appId);
      const merged = {
        classification: twin ? moreSensitive(twin.classification, link.classification) : link.classification,
        evidence: [...new Set([...(twin?.evidence ?? []), ...link.evidence])],
        missing: link.missing && (twin?.missing ?? true),
      };
      await tx
        .insert(appSystem)
        .values({ organizationId: ctx.organizationId, appId: link.appId, systemId: other.id, ...merged })
        .onConflictDoUpdate({ target: [appSystem.organizationId, appSystem.appId, appSystem.systemId], set: merged });
    }
    await tx.delete(appSystem).where(and(eq(appSystem.organizationId, ctx.organizationId), eq(appSystem.systemId, id)));
    await moveDetails(tx, ctx, current, other);
    await tx
      .update(systemAlias)
      .set({ systemId: other.id })
      .where(and(eq(systemAlias.organizationId, ctx.organizationId), eq(systemAlias.systemId, id)));
    await rememberName(tx, ctx.organizationId, current.nameKey, other.id);
    await moveSystemApprovals(tx, ctx, id, other.id, uses);
    await tx.delete(system).where(and(mine, eq(system.id, id)));
    await audit(tx, ctx, {
      action: "system.combined",
      entity: { type: "system", id: other.id, name: other.name },
      before: { name: current.name },
      after: { name: other.name },
    });
    if (current.needsApproval || other.needsApproval) {
      if (!current.needsApproval || !other.needsApproval) await askSeenAgain(tx, ctx.organizationId, other.id);
      await syncSystemApprovals(tx, ctx, { systemIds: [other.id] });
      const now = await usesOf(tx, ctx.organizationId, { systemIds: [other.id] });
      await recordReleases(tx, ctx.organizationId, [...new Set(now.map((u) => u.appId))], "system");
    }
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
  const off = async (kept: string[]) => {
    const gone = before.map((b) => b.systemId).filter((id) => !kept.includes(id));
    await checkMayTakeOff(tx, ctx, appId, gone);
    await dismissSeen(tx, { organizationId: ctx.organizationId, appId }, gone);
  };
  if (!wanted.size) return off([]);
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
      missing: !found && !!before.find((b) => b.systemId === s.id)?.missing,
    })),
  );
  await off(systems.map((s) => s.id));
}
