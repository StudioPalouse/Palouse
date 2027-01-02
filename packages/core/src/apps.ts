import { schema, type Tx } from "@palouse/db";
import {
  type AddSeenSystemInput,
  type App,
  type AppStatus,
  type BuilderTool,
  type Classification,
  type CreateAppInput,
  type Detected,
  type NameHostInput,
  REVIEW_NOTICE_DAYS,
  type ReleaseOutcome,
  RISK_TIERS,
  type ScanStatus,
  systemKey,
  type UpdateAppInput,
} from "@palouse/schemas";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { clearAsks, dueIn, movedDate, planReview, reviewDays, setReviewDate, tellOwner } from "./app-owners.ts";
import { personOnly } from "./approvals.ts";
import { linkArtifact } from "./artifacts.ts";
import { audit, diff } from "./audit.ts";
import { type Context, inTenant } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { outsideByApp, recordRelease, releasesByApp } from "./release.ts";
import { linkRequest } from "./requests.ts";
import { scansByApp } from "./scans.ts";
import { dismissSeen, seenByApp, systemNames } from "./seen-systems.ts";
import { freeSlug, slugify } from "./slug.ts";
import { attachSource, sourceView } from "./sources.ts";
import { checkMayTakeOff, needsByApp, syncSystemApprovals } from "./system-needs.ts";
import { setSystems } from "./systems.ts";

const { app, appRequest, appSource, appSystem, person, seenHost, seenSystem, system, systemAlias, team } = schema;
type Row = typeof app.$inferSelect;

const BY_OUTCOME = {
  blocked: "blocked",
  needs_approval: "needs_review",
  approved: "approved",
  passed: "passed",
  unknown: "scan_failed",
} as const;
/**
 * Status is always worked out from facts, never set by hand. Passed means that the release rules passed and nobody has
 * to approve. Only a person's approval can make it Approved.
 */
export function deriveStatus(facts: {
  retiredAt: Date | null;
  lastScan: ScanStatus | null;
  outcome: ReleaseOutcome;
}): AppStatus {
  if (facts.retiredAt) return "retired";
  // Without any code, a person can approve the address and details. Nothing else moves it on.
  if (!facts.lastScan) return facts.outcome === "unknown" ? "not_scanned" : BY_OUTCOME[facts.outcome];
  if (facts.lastScan === "done") return BY_OUTCOME[facts.outcome];
  return facts.lastScan === "failed" ? "scan_failed" : "scanning";
}

/** Admins and reviewers edit any app. Members edit apps they added or own. */
const canEdit = (ctx: Context, row: Row, ownerUserId: string | null) =>
  ctx.role !== "member" || row.createdBy === ctx.user.id || ownerUserId === ctx.user.id;

/** Whoever answers for the app. A reviewer doesn't, and an agent or a script never does. */
const mayConfirm = (ctx: Context, ownerUserId: string | null) =>
  !ctx.token && (ctx.role === "admin" || ownerUserId === ctx.user.id);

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
  const releases = await releasesByApp(
    tx,
    ctx.organizationId,
    rows.map((r) => ({ id: r.app.id, riskTier: r.app.riskTier, source: r.source })),
  );
  const needs = await needsByApp(tx, ctx.organizationId, ids);
  const soon = dueIn(REVIEW_NOTICE_DAYS);
  const outside = await outsideByApp(tx, ctx.organizationId, ids);
  const seen = await seenByApp(
    tx,
    ctx.organizationId,
    rows.filter((r) => canEdit(ctx, r.app, r.owner?.userId ?? null)).map((r) => r.app.id),
  );
  return rows.map(({ app: row, owner, team: t, source, request }) => {
    const scanned = scans(row.id, { source, deployedUrl: row.deployedUrl });
    const editable = canEdit(ctx, row, owner?.userId ?? null);
    const { release, approval } = releases(row.id);
    const links = systems.filter(({ link }) => link.appId === row.id);
    return {
      row,
      view: {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        owner: owner && { id: owner.id, name: owner.name },
        ownerLeft: !!owner?.leftAt,
        review:
          editable && !row.retiredAt
            ? {
                dueAt: row.reviewDueAt.toISOString(),
                confirmedAt: row.reviewedAt?.toISOString() ?? null,
                state: row.reviewDueAt <= new Date() ? "late" : row.reviewDueAt <= soon ? "soon" : "later",
                canConfirm: mayConfirm(ctx, owner?.userId ?? null),
              }
            : null,
        team: t && { id: t.id, name: t.name },
        builderTool: row.builderTool as BuilderTool,
        sourceKind: row.sourceKind,
        deployedUrl: row.deployedUrl,
        deployedAt: row.deployedAt,
        riskTier: row.riskTier,
        status: deriveStatus({
          retiredAt: row.retiredAt,
          lastScan: scanned?.last?.status ?? null,
          outcome: release.outcome,
        }),
        systems: links.map(({ link, name }) => ({
          id: link.systemId,
          name,
          classification: link.classification,
          evidence: link.evidence,
          missing: link.missing,
          approval: editable ? (needs(row.id).get(link.systemId) ?? null) : null,
        })),
        seen: editable ? seen(row.id, new Set(links.map(({ link }) => link.systemId)), needs(row.id)) : null,
        source: source && sourceView(source, row.builderTool),
        canEdit: editable,
        requestId: request && (ctx.role !== "member" || request.requestedBy === ctx.user.id) ? request.id : null,
        lastScan: editable ? (scanned?.last ?? null) : null,
        lastCheck: editable ? (scanned?.check ?? null) : null,
        outsideScanners: editable ? outside(row.id, source) : null,
        leftFindings: editable ? (scanned?.left ?? null) : null,
        openFindings: editable ? (scanned?.open ?? null) : null,
        openReach: editable ? (scanned?.reach ?? null) : null,
        release: editable ? release : null,
        approval: editable ? approval : null,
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
async function checkRefs(
  tx: Tx,
  ctx: Context,
  refs: { ownerId?: string | null; teamId?: string | null },
  current: string | null = null,
) {
  // Someone who left can stay the owner until there's another, but nobody can hand them an app.
  if (refs.ownerId && refs.ownerId !== current) {
    const [row] = await tx
      .select({ id: person.id, leftAt: person.leftAt })
      .from(person)
      .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, refs.ownerId)));
    if (!row) throw new AppError(400, "Choose an owner from the list");
    if (row.leftAt) throw new AppError(400, "That person has left. Choose another owner.");
  }
  if (refs.teamId) {
    const [row] = await tx
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, refs.teamId)));
    if (!row) throw new AppError(400, "Choose a team from the list");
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
    const due = dueIn((await reviewDays(tx, ctx.organizationId))[input.riskTier]);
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
        reviewDueAt: due,
        ...(fields.deployedUrl ? { urlAuthorizedBy: ctx.user.id, urlAuthorizedAt: new Date() } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: app.id });
    // Two people adding the same name at once can pick the same slug.
    if (!row) throw new AppError(409, "Someone just added an app with that name. Try again.");
    const detected = inspectionId ? await attachSource(tx, ctx, row.id, inspectionId) : null;
    await setSystems(tx, ctx, row.id, systems, evidenceByKey(detected));
    await syncSystemApprovals(tx, ctx, { appIds: [row.id] });
    const [created] = await load(tx, ctx, row.id);
    if (!created) throw notFound("App");
    await audit(tx, ctx, {
      action: "app.registered",
      entity: { type: "app", id: row.id, name: created.view.name },
      after: { ...facts(created.view), urlAuthorized: urlAuthorized ?? false },
    });
    await planReview(tx, created.row);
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
    await checkRefs(tx, ctx, fields, current.row.ownerId);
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
    if (systems || detected) await syncSystemApprovals(tx, ctx, { appIds: [id] });
    await followReview(tx, ctx, current.row, { riskTier: fields.riskTier, retired });
    const [updated] = await load(tx, ctx, id);
    if (!updated) throw notFound("App");
    const change = diff(facts(current.view), facts(updated.view));
    if (change) {
      const action =
        change.after.retired === true ? "app.retired" : change.after.retired === false ? "app.restored" : "app.updated";
      await audit(tx, ctx, { action, entity: { type: "app", id, name: updated.view.name }, ...change });
    }
    if (updated.view.riskTier !== current.view.riskTier) await recordRelease(tx, ctx.organizationId, id, "tier");
    else if (updated.view.release?.outcome !== current.view.release?.outcome) {
      await recordRelease(tx, ctx.organizationId, id, "details");
    }
    if (updated.row.ownerId !== current.row.ownerId) await tellOwner(tx, ctx, id, updated.row.ownerId);
    return updated.view;
  });
}

/** Keeps the date to say that it's still needed in step with the app. */
async function followReview(
  tx: Tx,
  { organizationId }: Context,
  row: Row,
  { riskTier = row.riskTier, retired = !!row.retiredAt }: { riskTier?: Row["riskTier"]; retired?: boolean },
) {
  const at = { organizationId, appId: row.id };
  if (retired) return row.retiredAt ? undefined : clearAsks(tx, organizationId, row.id);
  const days = (await reviewDays(tx, organizationId))[riskTier];
  // Whoever brings it back just said that it's needed.
  if (row.retiredAt) return setReviewDate(tx, at, dueIn(days), { reviewedAt: new Date() });
  if (riskTier === row.riskTier) return;
  const due = movedDate(row, days);
  if (due.getTime() !== row.reviewDueAt.getTime()) await setReviewDate(tx, at, due);
}

/** The owner or an admin says that an app is still needed. Once is enough, so the others aren't asked anymore. */
export function confirmApp(ctx: Context, id: string): Promise<App> {
  personOnly(ctx);
  return inTenant(ctx, async (tx) => {
    await tx
      .select({ id: app.id })
      .from(app)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, id)))
      .for("update");
    const [current] = await load(tx, ctx, id);
    if (!current) throw notFound("App");
    const { view, row } = current;
    if (row.retiredAt) throw new AppError(409, "This app is retired. Bring it back if it's still needed.");
    if (!view.review?.canConfirm) throw new AppError(403, "Only the app's owner or an admin can say that");
    if (view.review.state === "later") throw new AppError(409, "Someone already answered. Reload the page.");
    const now = new Date();
    const due = dueIn((await reviewDays(tx, ctx.organizationId))[row.riskTier], now);
    await setReviewDate(tx, { organizationId: ctx.organizationId, appId: id }, due, { reviewedAt: now });
    const [updated] = await load(tx, ctx, id);
    if (!updated) throw notFound("App");
    await audit(tx, ctx, {
      action: "app.confirmed",
      entity: { type: "app", id, name: view.name },
      after: { askAgain: due.toISOString().slice(0, 10) },
    });
    if (JSON.stringify(updated.view.release?.checks) !== JSON.stringify(view.release?.checks)) {
      await recordRelease(tx, ctx.organizationId, id, "details");
    }
    return updated.view;
  });
}

type Seen = { name: string; evidence: string[] };

/** For what an app's page asks about its code. Whoever can change the app can answer. */
function answerSeen(ctx: Context, id: string, answer: (tx: Tx, at: App) => Promise<void>): Promise<App> {
  return inTenant(ctx, async (tx) => {
    await tx
      .select({ id: app.id })
      .from(app)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, id)))
      .for("update");
    const [current] = await load(tx, ctx, id);
    if (!current) throw notFound("App");
    if (!current.view.canEdit) throw new AppError(403, "Only the app's owner, a reviewer or an admin can change it");
    await answer(tx, current.view);
    await syncSystemApprovals(tx, ctx, { appIds: [id] });
    const [updated] = await load(tx, ctx, id);
    if (!updated) throw notFound("App");
    const change = diff(facts(current.view), facts(updated.view));
    if (change) {
      await audit(tx, ctx, { action: "app.updated", entity: { type: "app", id, name: updated.view.name }, ...change });
    }
    if (updated.view.release?.outcome !== current.view.release?.outcome) {
      await recordRelease(tx, ctx.organizationId, id, "details");
    }
    return updated.view;
  });
}

/** Adds one system to an app, by the name it has here if it's known, and returns it. */
async function addToApp(tx: Tx, ctx: Context, appId: string, key: string, seen: Seen, classification: Classification) {
  const known = (await systemNames(tx, ctx.organizationId)).named(key);
  if (!known) {
    await tx
      .insert(system)
      .values({ organizationId: ctx.organizationId, name: seen.name, nameKey: key })
      .onConflictDoNothing();
  }
  // Held, so it can't be combined into another one before the link is saved.
  const [row] = await tx
    .select({ id: system.id, name: system.name })
    .from(system)
    .where(
      and(eq(system.organizationId, ctx.organizationId), known ? eq(system.id, known.id) : eq(system.nameKey, key)),
    )
    .for("share");
  if (!row) throw new AppError(409, "Someone just changed the list of systems. Try again.");
  await tx
    .insert(appSystem)
    .values({
      organizationId: ctx.organizationId,
      appId,
      systemId: row.id,
      classification,
      evidence: seen.evidence,
    })
    // It's already listed, with a sensitivity that someone picked.
    .onConflictDoNothing();
  return row;
}

export const addSeenSystem = (ctx: Context, id: string, input: AddSeenSystemInput): Promise<App> =>
  answerSeen(ctx, id, async (tx) => {
    const [row] = await tx
      .select()
      .from(seenSystem)
      .where(
        and(
          eq(seenSystem.organizationId, ctx.organizationId),
          eq(seenSystem.appId, id),
          eq(seenSystem.nameKey, input.key),
        ),
      );
    if (!row) throw new AppError(409, "The last scan didn't find that system anymore");
    await addToApp(tx, ctx, id, row.nameKey, row, input.classification);
  });

export const dismissSeenSystem = (ctx: Context, id: string, key: string): Promise<App> =>
  answerSeen(ctx, id, async (tx, at) => {
    const known = (await systemNames(tx, ctx.organizationId)).named(key);
    if (known) await checkMayTakeOff(tx, ctx, id, [known.id]);
    const [row] = await tx
      .update(seenSystem)
      .set({ dismissed: true })
      .where(
        and(
          eq(seenSystem.organizationId, ctx.organizationId),
          eq(seenSystem.appId, id),
          eq(seenSystem.nameKey, key),
          eq(seenSystem.dismissed, false),
        ),
      )
      .returning({ name: seenSystem.name });
    if (!row) return;
    // Another name for the same system would ask the same question again.
    if (known) await dismissSeen(tx, { organizationId: ctx.organizationId, appId: id }, [known.id]);
    await audit(tx, ctx, {
      action: "app.system_dismissed",
      entity: { type: "app", id, name: at.name },
      after: { system: known?.name ?? row.name },
    });
  });

export const nameHost = (ctx: Context, id: string, input: NameHostInput): Promise<App> =>
  answerSeen(ctx, id, async (tx) => {
    const [row] = await tx
      .select()
      .from(seenHost)
      .where(
        and(eq(seenHost.organizationId, ctx.organizationId), eq(seenHost.appId, id), eq(seenHost.host, input.host)),
      );
    if (!row) throw new AppError(409, "The last scan didn't find that address anymore");
    const evidence = row.places.map((place) => `${row.host} in ${place}`);
    const seen = { name: input.name, evidence };
    const added = await addToApp(tx, ctx, id, systemKey(input.name), seen, input.classification);
    const [alias] = await tx
      .insert(systemAlias)
      .values({ organizationId: ctx.organizationId, kind: "host", value: row.host, systemId: added.id })
      .onConflictDoNothing()
      .returning({ value: systemAlias.value });
    if (!alias) throw new AppError(409, "Someone just named that address. Reload the page to see it.");
    await audit(tx, ctx, {
      action: "system.host_named",
      entity: { type: "system", id: added.id, name: added.name },
      after: { host: row.host },
    });
  });
