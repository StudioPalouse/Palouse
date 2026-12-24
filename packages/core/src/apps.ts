import { schema, type Tx } from "@palouse/db";
import {
  type App,
  type AppStatus,
  type BuilderTool,
  type CreateAppInput,
  type DataSourceInput,
  RISK_TIERS,
  type UpdateAppInput,
} from "@palouse/schemas";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { audit, diff } from "./audit.ts";
import { type Context, inTenant } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { freeSlug, slugify } from "./slug.ts";

const { app, appDataSource, person, team } = schema;
type Row = typeof app.$inferSelect;

/** Status is always worked out from facts, never set by hand. Scans and approvals will add to it. */
export function deriveStatus(facts: { retiredAt: Date | null }): AppStatus {
  return facts.retiredAt ? "retired" : "not_scanned";
}

/** Admins and reviewers edit any app. Members edit apps they added or own. */
const canEdit = (ctx: Context, row: Row, ownerUserId: string | null) =>
  ctx.role !== "member" || row.createdBy === ctx.user.id || ownerUserId === ctx.user.id;

async function load(tx: Tx, ctx: Context, id?: string) {
  const rows = await tx
    .select({ app, owner: person, team })
    .from(app)
    .leftJoin(person, and(eq(person.organizationId, app.organizationId), eq(person.id, app.ownerId)))
    .leftJoin(team, and(eq(team.organizationId, app.organizationId), eq(team.id, app.teamId)))
    .where(and(eq(app.organizationId, ctx.organizationId), id ? eq(app.id, id) : undefined))
    .orderBy(asc(app.name), asc(app.id));
  const ids = rows.map((r) => r.app.id);
  const sources = ids.length
    ? await tx
        .select()
        .from(appDataSource)
        .where(and(eq(appDataSource.organizationId, ctx.organizationId), inArray(appDataSource.appId, ids)))
        .orderBy(asc(appDataSource.name))
    : [];
  return rows.map(({ app: row, owner, team: t }) => ({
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
      status: deriveStatus(row),
      dataSources: sources
        .filter((s) => s.appId === row.id)
        .map((s) => ({ name: s.name, classification: s.classification })),
      canEdit: canEdit(ctx, row, owner?.userId ?? null),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    } satisfies App,
  }));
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

async function setDataSources(tx: Tx, ctx: Context, appId: string, sources: DataSourceInput[]) {
  await tx
    .delete(appDataSource)
    .where(
      and(
        eq(appDataSource.organizationId, ctx.organizationId),
        eq(appDataSource.appId, appId),
        eq(appDataSource.origin, "declared"),
      ),
    );
  if (sources.length) {
    await tx
      .insert(appDataSource)
      .values(sources.map((s) => ({ ...s, organizationId: ctx.organizationId, appId, origin: "declared" as const })));
  }
}

/** What the audit log records about an app. */
const facts = (a: App) => ({
  name: a.name,
  description: a.description,
  owner: a.owner?.name ?? null,
  team: a.team?.name ?? null,
  builderTool: a.builderTool,
  deployedUrl: a.deployedUrl,
  deployedAt: a.deployedAt,
  riskTier: a.riskTier,
  dataSources: a.dataSources,
  retired: a.status === "retired",
});

export function createApp(ctx: Context, input: CreateAppInput): Promise<App> {
  return inTenant(ctx, async (tx) => {
    const { dataSources = [], urlAuthorized, ...fields } = input;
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
    await setDataSources(tx, ctx, row.id, dataSources);
    const [created] = await load(tx, ctx, row.id);
    if (!created) throw notFound("App");
    await audit(tx, ctx, {
      action: "app.registered",
      entity: { type: "app", id: row.id, name: created.view.name },
      after: { ...facts(created.view), urlAuthorized: urlAuthorized ?? false },
    });
    return created.view;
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
    const { dataSources, retired, urlAuthorized, ...fields } = input;
    if (
      fields.riskTier &&
      ctx.role === "member" &&
      RISK_TIERS.indexOf(fields.riskTier) < RISK_TIERS.indexOf(current.view.riskTier)
    ) {
      throw new AppError(403, "Ask a reviewer or an admin to lower the risk tier");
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
    if (dataSources) await setDataSources(tx, ctx, id, dataSources);
    const [updated] = await load(tx, ctx, id);
    if (!updated) throw notFound("App");
    const change = diff(facts(current.view), facts(updated.view));
    if (change) {
      const action =
        change.after.retired === true ? "app.retired" : change.after.retired === false ? "app.restored" : "app.updated";
      await audit(tx, ctx, { action, entity: { type: "app", id, name: updated.view.name }, ...change });
    }
    return updated.view;
  });
}
