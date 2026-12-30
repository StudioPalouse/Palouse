import { schema, type Tx } from "@palouse/db";
import {
  type App,
  type AppStatus,
  type BuilderTool,
  type CreateAppInput,
  type Detected,
  RISK_TIERS,
  type ScanStatus,
  systemKey,
  type UpdateAppInput,
} from "@palouse/schemas";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { linkArtifact } from "./artifacts.ts";
import { audit, diff } from "./audit.ts";
import { type Context, inTenant } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { linkRequest } from "./requests.ts";
import { scansByApp } from "./scans.ts";
import { freeSlug, slugify } from "./slug.ts";
import { attachSource, sourceView } from "./sources.ts";
import { setSystems } from "./systems.ts";

const { app, appRequest, appSource, appSystem, person, system, team } = schema;
type Row = typeof app.$inferSelect;

/** Status is always worked out from facts, never set by hand. A clean scan still needs a person's review. */
export function deriveStatus(facts: { retiredAt: Date | null; lastScan: ScanStatus | null }): AppStatus {
  if (facts.retiredAt) return "retired";
  if (!facts.lastScan) return "not_scanned";
  return ({ queued: "scanning", running: "scanning", done: "needs_review", failed: "scan_failed" } as const)[
    facts.lastScan
  ];
}

/** Admins and reviewers edit any app. Members edit apps they added or own. */
const canEdit = (ctx: Context, row: Row, ownerUserId: string | null) =>
  ctx.role !== "member" || row.createdBy === ctx.user.id || ownerUserId === ctx.user.id;

async function load(tx: Tx, ctx: Context, id?: string) {
  const rows = await tx
    .select({
      app,
      owner: person,
      team,
      source: appSource,
      request: { id: appRequest.id, requestedBy: appRequest.requestedBy },
    })
    .from(app)
    .leftJoin(person, and(eq(person.organizationId, app.organizationId), eq(person.id, app.ownerId)))
    .leftJoin(team, and(eq(team.organizationId, app.organizationId), eq(team.id, app.teamId)))
    .leftJoin(appSource, and(eq(appSource.organizationId, app.organizationId), eq(appSource.appId, app.id)))
    .leftJoin(appRequest, and(eq(appRequest.organizationId, app.organizationId), eq(appRequest.appId, app.id)))
    .where(and(eq(app.organizationId, ctx.organizationId), id ? eq(app.id, id) : undefined))
    .orderBy(asc(app.name), asc(app.id));
  const ids = rows.map((r) => r.app.id);
  const systems = ids.length
    ? await tx
        .select({ link: appSystem, name: system.name })
        .from(appSystem)
        .innerJoin(system, and(eq(system.organizationId, appSystem.organizationId), eq(system.id, appSystem.systemId)))
        .where(and(eq(appSystem.organizationId, ctx.organizationId), inArray(appSystem.appId, ids)))
        .orderBy(asc(system.name))
    : [];
  const scans = await scansByApp(tx, ctx.organizationId, ids);
  return rows.map(({ app: row, owner, team: t, source, request }) => {
    const scanned = scans(row.id, { source, deployedUrl: row.deployedUrl });
    const editable = canEdit(ctx, row, owner?.userId ?? null);
    return {
      row,
      view: {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        owner: owner && { id: owner.id, name: owner.name },
        team: t && { id: t.id, name: t.name },
        builderTool: row.builderTool as BuilderTool,
        sourceKind: row.sourceKind,
        deployedUrl: row.deployedUrl,
        deployedAt: row.deployedAt,
        riskTier: row.riskTier,
        status: deriveStatus({ retiredAt: row.retiredAt, lastScan: scanned?.last?.status ?? null }),
        systems: systems
          .filter(({ link }) => link.appId === row.id)
          .map(({ link, name }) => ({
            id: link.systemId,
            name,
            classification: link.classification,
            evidence: link.evidence,
          })),
        source: source && sourceView(source, row.builderTool),
        canEdit: editable,
        requestId: request && (ctx.role !== "member" || request.requestedBy === ctx.user.id) ? request.id : null,
        lastScan: editable ? (scanned?.last ?? null) : null,
        lastCheck: editable ? (scanned?.check ?? null) : null,
        leftFindings: editable ? (scanned?.left ?? null) : null,
        openFindings: editable ? (scanned?.open ?? null) : null,
        openReach: editable ? (scanned?.reach ?? null) : null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      } satisfies App,
    };
  });
}

export const listApps = (ctx: Context): Promise<App[]> =>
  inTenant(ctx, async (tx) => (await load(tx, ctx)).map((a) => a.view));

export const getApp = (ctx: Context, id: string): Promise<App> =>
  inTenant(ctx, async (tx) => {
    const [found] = await load(tx, ctx, id);
    if (!found) throw notFound("App");
    return found.view;
  });

/** Row-level security hides other tenants' rows here too, so their ids look like they don't exist. */
async function checkRefs(tx: Tx, ctx: Context, refs: { ownerId?: string | null; teamId?: string | null }) {
  if (refs.ownerId) {
    const [row] = await tx
      .select({ id: person.id })
      .from(person)
      .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, refs.ownerId)));
    if (!row) throw new AppError(400, "Choose an owner from the list");
  }
  if (refs.teamId) {
    const [row] = await tx
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, refs.teamId)));
    if (!row) throw new AppError(400, "Choose a team from the list");
  }
}

/** Tells whoever was just made the owner, unless they did it themselves. */
async function tellOwner(tx: Tx, ctx: Context, appId: string, ownerId: string | null) {
  if (!ownerId) return;
  const [owner] = await tx
    .select({ userId: person.userId })
    .from(person)
    .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, ownerId)));
  if (owner?.userId !== ctx.user.id) {
    await notify(tx, ctx.organizationId, [owner?.userId], { type: "app_assigned", appId });
  }
}

const evidenceByKey = (detected: Detected | null) =>
  detected && new Map(detected.systems.map((s) => [systemKey(s.name), s.evidence]));

/** What the audit log records about an app. */
const facts = (a: App) => ({
  name: a.name,
  description: a.description,
  ownerId: a.owner?.id ?? null,
  team: a.team?.name ?? null,
  builderTool: a.builderTool,
  deployedUrl: a.deployedUrl,
  deployedAt: a.deployedAt,
  riskTier: a.riskTier,
  systems: a.systems.map(({ name, classification }) => ({ name, classification })),
  source: a.source && [a.source.fullName, a.source.folder].filter(Boolean).join("/"),
  retired: a.status === "retired",
});

export function createApp(ctx: Context, input: CreateAppInput): Promise<App> {
  return inTenant(ctx, async (tx) => {
    const { systems = [], inspectionId, urlAuthorized, requestId, artifactId, ...fields } = input;
    await checkRefs(tx, ctx, fields);
    const taken = await tx
      .select({ slug: app.slug })
      .from(app)
      .where(and(eq(app.organizationId, ctx.organizationId), like(app.slug, `${slugify(input.name)}%`)));
    const [row] = await tx
      .insert(app)
      .values({
        ...fields,
        organizationId: ctx.organizationId,
        slug: freeSlug(
          input.name,
          taken.map((t) => t.slug),
        ),
        sourceKind: "url",
        createdBy: ctx.user.id,
        ...(fields.deployedUrl ? { urlAuthorizedBy: ctx.user.id, urlAuthorizedAt: new Date() } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: app.id });
    // Two people adding the same name at once can pick the same slug.
    if (!row) throw new AppError(409, "Someone just added an app with that name. Try again.");
    const detected = inspectionId ? await attachSource(tx, ctx, row.id, inspectionId) : null;
    await setSystems(tx, ctx, row.id, systems, evidenceByKey(detected));
    const [created] = await load(tx, ctx, row.id);
    if (!created) throw notFound("App");
    await audit(tx, ctx, {
      action: "app.registered",
      entity: { type: "app", id: row.id, name: created.view.name },
      after: { ...facts(created.view), urlAuthorized: urlAuthorized ?? false },
    });
    await linkRequest(tx, ctx, row.id, input);
    await linkArtifact(tx, ctx, row.id, artifactId);
    await tellOwner(tx, ctx, row.id, created.row.ownerId);
    const [linked] = requestId ? await load(tx, ctx, row.id) : [created];
    return (linked ?? created).view;
  });
}

export function updateApp(ctx: Context, id: string, input: UpdateAppInput): Promise<App> {
  return inTenant(ctx, async (tx) => {
    // Lock first so the audit entry's "before" is what this change really replaced.
    await tx
      .select({ id: app.id })
      .from(app)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, id)))
      .for("update");
    const [current] = await load(tx, ctx, id);
    if (!current) throw notFound("App");
    if (!current.view.canEdit) throw new AppError(403, "Only the app's owner, a reviewer or an admin can change it");
    const { systems, inspectionId, retired, urlAuthorized, ...fields } = input;
    if (
      fields.riskTier &&
      (ctx.role === "member" || ctx.token) &&
      RISK_TIERS.indexOf(fields.riskTier) < RISK_TIERS.indexOf(current.view.riskTier)
    ) {
      throw new AppError(
        403,
        ctx.token
          ? "A token can't lower the risk tier. A reviewer or an admin has to do that in Palouse."
          : "Ask a reviewer or an admin to lower the risk tier",
      );
    }
    await checkRefs(tx, ctx, fields);
    const urlChanged = fields.deployedUrl !== undefined && fields.deployedUrl !== current.view.deployedUrl;
    await tx
      .update(app)
      .set({
        ...fields,
        ...(retired === undefined ? {} : { retiredAt: retired ? (current.row.retiredAt ?? new Date()) : null }),
        ...(urlChanged
          ? fields.deployedUrl
            ? { urlAuthorizedBy: ctx.user.id, urlAuthorizedAt: new Date() }
            : { urlAuthorizedBy: null, urlAuthorizedAt: null }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, id)));
    const detected = inspectionId ? await attachSource(tx, ctx, id, inspectionId) : null;
    if (systems) await setSystems(tx, ctx, id, systems, evidenceByKey(detected));
    const [updated] = await load(tx, ctx, id);
    if (!updated) throw notFound("App");
    const change = diff(facts(current.view), facts(updated.view));
    if (change) {
      const action =
        change.after.retired === true ? "app.retired" : change.after.retired === false ? "app.restored" : "app.updated";
      await audit(tx, ctx, { action, entity: { type: "app", id, name: updated.view.name }, ...change });
    }
    if (updated.row.ownerId !== current.row.ownerId) await tellOwner(tx, ctx, id, updated.row.ownerId);
    return updated.view;
  });
}
