import { schema, type Tx } from "@palouse/db";
import type {
  AskSystemApprovalInput,
  DecideApprovalInput,
  RiskTier,
  SystemApproval,
  SystemApprovalDetail,
  SystemApprovalReach,
  SystemNeedsApprovalInput,
  WithdrawSystemApprovalInput,
} from "@palouse/schemas";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { deciders, personOnly, selfAllowed } from "./approvals.ts";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { recordReleases } from "./release.ts";
import { refuseSecrets } from "./secrets.ts";
import { shownSystems } from "./system-access.ts";
import { askSeenAgain, holdApps, needOf, syncSystemApprovals, usesOf } from "./system-needs.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const { app, person, system, systemApproval, user } = schema;
const LIST = 200;
const GONE = "Someone who has left";
const decider = alias(user, "decider");
const withdrawer = alias(user, "withdrawer");

const select = (tx: Tx, ctx: Context, by: { id?: string; appId?: string; systemId?: string }) =>
  tx
    .select({
      row: systemApproval,
      app,
      system,
      owner: person,
      asked: user.name,
      decided: decider.name,
      withdrew: withdrawer.name,
    })
    .from(systemApproval)
    .innerJoin(app, and(eq(app.organizationId, systemApproval.organizationId), eq(app.id, systemApproval.appId)))
    .innerJoin(
      system,
      and(eq(system.organizationId, systemApproval.organizationId), eq(system.id, systemApproval.systemId)),
    )
    .leftJoin(person, ownerJoin)
    .leftJoin(user, eq(user.id, systemApproval.requestedBy))
    .leftJoin(decider, eq(decider.id, systemApproval.decidedBy))
    .leftJoin(withdrawer, eq(withdrawer.id, systemApproval.withdrawnBy))
    .where(
      and(
        eq(systemApproval.organizationId, ctx.organizationId),
        by.id ? eq(systemApproval.id, by.id) : undefined,
        by.appId ? eq(systemApproval.appId, by.appId) : undefined,
        by.systemId ? eq(systemApproval.systemId, by.systemId) : undefined,
        visibleTo(ctx),
      ),
    )
    // What's open comes first, so a long history can't push it off the list.
    .orderBy(
      desc(sql`${systemApproval.state} = 'waiting' and ${systemApproval.endedAt} is null`),
      desc(systemApproval.createdAt),
    )
    .limit(LIST);
type Selected = Awaited<ReturnType<typeof select>>[number];

/** Whether anyone still has to do or know something about it. */
const counts = ({ row, app: about, system: s }: Selected) => !row.endedAt && !about.retiredAt && s.needsApproval;

function view(ctx: Context, found: Selected, self: boolean): SystemApproval {
  const { row, app: about, system: s, owner } = found;
  const now = counts(found);
  const state = row.endedAt ? "ended" : needOf(row).state;
  const isYours = row.requestedBy === ctx.user.id;
  const reviewer = ctx.role !== "member" && !ctx.token;
  const canDecide = now && reviewer && (state === "reason" || (state === "waiting" && (!isYours || self)));
  const canAsk = now && !ctx.token && row.classification !== null && !["waiting", "approved"].includes(state);
  const owns = (owner?.userId ?? about.createdBy) === ctx.user.id;
  return {
    id: row.id,
    app: { id: about.id, name: about.name },
    riskTier: about.riskTier,
    system: { id: s.id, name: s.name },
    state,
    classification: row.classification,
    reason: row.reason,
    requestedBy: row.requestedBy && (found.asked ?? GONE),
    requestedAt: row.requestedAt?.toISOString() ?? null,
    isYours,
    waitsForYou: (canDecide && state === "waiting") || (now && !ctx.token && owns && state === "reason"),
    canAsk,
    canDecide,
    canWithdraw: now && ((state === "waiting" && isYours && !ctx.token) || (state === "approved" && reviewer)),
    decision:
      row.decidedAt && row.decidedBy
        ? {
            by: found.decided ?? GONE,
            decision: row.state === "declined" ? "decline" : "approve",
            note: row.note,
            self: row.self,
            at: row.decidedAt.toISOString(),
          }
        : null,
    withdrawn: row.withdrawnAt && {
      by: found.withdrew ?? GONE,
      note: row.withdrawnNote,
      at: row.withdrawnAt.toISOString(),
    },
    createdAt: row.createdAt.toISOString(),
  };
}

export const listSystemApprovals = (ctx: Context): Promise<SystemApproval[]> =>
  inTenant(ctx, async (tx) => {
    const self = await selfAllowed(tx, ctx.organizationId);
    return (await select(tx, ctx, {}))
      .filter((found) => counts(found) || found.row.decidedAt || found.row.withdrawnAt)
      .map((found) => view(ctx, found, self));
  });

async function one(tx: Tx, ctx: Context, id: string) {
  const [found] = await select(tx, ctx, { id });
  if (!found) throw notFound("Request");
  return found;
}

async function detail(tx: Tx, ctx: Context, id: string): Promise<SystemApprovalDetail> {
  const found = await one(tx, ctx, id);
  const self = await selfAllowed(tx, ctx.organizationId);
  const { row, system: s, owner } = found;
  const about = { appId: row.appId, systemId: row.systemId };
  const [use] = await usesOf(tx, ctx.organizationId, { appIds: [row.appId], systemIds: [row.systemId] });
  const others = (await select(tx, ctx, about)).filter((o) => o.row.id !== id && o.row.createdAt < row.createdAt);
  return {
    ...view(ctx, found, self),
    systemNote: s.approvalNote,
    evidence: use?.evidence ?? [],
    owner: owner && { id: owner.id, name: owner.name },
    alone: !self && !(await deciders(tx, ctx.organizationId, row.requestedBy ?? "")).length,
    earlier: others
      .filter((o) => o.row.requestedBy || o.row.decidedAt)
      .sort((a, b) => b.row.createdAt.getTime() - a.row.createdAt.getTime())
      .map((o) => view(ctx, o, self)),
  };
}
export const getSystemApproval = (ctx: Context, id: string): Promise<SystemApprovalDetail> =>
  inTenant(ctx, (tx) => detail(tx, ctx, id));

/** Holds the app and then the system, as everything that changes what an app uses does. */
async function hold(tx: Tx, ctx: Context, appId: string, systemId: string) {
  await holdApps(tx, ctx.organizationId, [appId]);
  await tx
    .select({ id: system.id })
    .from(system)
    .where(and(eq(system.organizationId, ctx.organizationId), eq(system.id, systemId)))
    .for("share");
}
const audited = ({ row, app: about }: Selected) => ({
  entity: { type: "app" as const, id: about.id, name: about.name },
  about: { approvalId: row.id, systemId: row.systemId, classification: row.classification },
});
const set = (tx: Tx, ctx: Context, id: string, to: Partial<typeof systemApproval.$inferInsert>) =>
  tx
    .update(systemApproval)
    .set(to)
    .where(and(eq(systemApproval.organizationId, ctx.organizationId), eq(systemApproval.id, id)));

/** Says why an app needs a system, and asks the reviewers. Whoever can edit the app can ask. */
export function askSystemApproval(
  ctx: Context,
  appId: string,
  systemId: string,
  input: AskSystemApprovalInput,
): Promise<SystemApprovalDetail> {
  personOnly(ctx);
  refuseSecrets(input.reason);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, appId, systemId);
    const [about] = await tx
      .select({ retiredAt: app.retiredAt })
      .from(app)
      .leftJoin(person, ownerJoin)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId), visibleTo(ctx)));
    if (!about) throw notFound("App");
    if (about.retiredAt) throw new AppError(409, "This app is retired. Bring it back first.");
    // One that nothing started yet starts here.
    await syncSystemApprovals(tx, ctx, { appIds: [appId] });
    const found = (await select(tx, ctx, { appId, systemId })).find((r) => !r.row.endedAt);
    if (!found) throw new AppError(409, "The app doesn't use a system that needs approval by that name now");
    const { row, system: s } = found;
    if (!s.needsApproval) throw new AppError(409, `${s.name} doesn't need approval`);
    if (row.classification === null) {
      throw new AppError(409, `Add ${s.name} to the app first, and say how sensitive its data is`);
    }
    const { state } = needOf(row);
    if (state === "waiting") throw new AppError(409, "Someone already asked for this. Reload the page.");
    if (state === "approved") throw new AppError(409, "This is approved already. Reload the page.");
    const asked = { requestedBy: ctx.user.id, requestedAt: new Date(), reason: input.reason };
    let { id } = row;
    if (state === "reason") await set(tx, ctx, id, asked);
    else {
      // The old answer stays as it was, to look back on.
      await set(tx, ctx, id, { endedAt: new Date() });
      const [made] = await tx
        .insert(systemApproval)
        .values({
          ...asked,
          organizationId: ctx.organizationId,
          appId,
          systemId,
          classification: row.classification,
        })
        .returning({ id: systemApproval.id });
      if (!made) throw new Error("The request wasn't saved");
      id = made.id;
    }
    await notify(
      tx,
      ctx.organizationId,
      (await deciders(tx, ctx.organizationId, ctx.user.id)).map((d) => d.id),
      { type: "system_approval_requested", appId, systemApprovalId: id, detail: s.name },
    );
    const log = audited(await one(tx, ctx, id));
    await audit(tx, ctx, { action: "system_approval.requested", entity: log.entity, after: log.about });
    return detail(tx, ctx, id);
  });
}

/** Which tier it's for, so that the server can ask for a recent sign-in first. */
export const tierOfSystemApproval = (ctx: Context, id: string): Promise<RiskTier> =>
  inTenant(ctx, async (tx) => (await one(tx, ctx, id)).app.riskTier);

/** Tells whoever asked and the app's owner, except the person who did it. */
async function tell(tx: Tx, ctx: Context, found: Selected, type: Parameters<typeof notify>[3]["type"]) {
  const { row, app: about, system: s, owner } = found;
  await notify(
    tx,
    ctx.organizationId,
    [row.requestedBy, owner?.userId ?? about.createdBy].filter((who) => who !== ctx.user.id),
    { type, appId: about.id, systemApprovalId: row.id, detail: s.name },
  );
}

export function decideSystemApproval(
  ctx: Context,
  id: string,
  input: DecideApprovalInput,
  { confirmed }: { confirmed: boolean },
): Promise<SystemApprovalDetail> {
  personOnly(ctx);
  requireRole(ctx, "admin", "reviewer");
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const before = await one(tx, ctx, id);
    await hold(tx, ctx, before.row.appId, before.row.systemId);
    const found = await one(tx, ctx, id);
    const { row, app: about } = found;
    if (!counts(found))
      throw new AppError(409, "The app or the system changed since, so this can't be decided anymore");
    const { state } = needOf(row);
    if (state !== "waiting" && state !== "reason") {
      throw new AppError(409, "Someone already decided this. Reload the page.");
    }
    const approve = input.decision === "approve";
    if (approve && state === "reason") throw new AppError(409, "Someone has to say why the app needs it first");
    const own = row.requestedBy === ctx.user.id;
    if (own && !(await selfAllowed(tx, ctx.organizationId))) {
      throw new AppError(403, "You asked for this, so someone else has to decide");
    }
    if (approve && about.riskTier === "business-critical" && !confirmed) {
      throw new AppError(409, "This app became business-critical just now. Try again.");
    }
    await set(tx, ctx, id, {
      state: approve ? "approved" : "declined",
      decidedBy: ctx.user.id,
      decidedAt: new Date(),
      note: input.note ?? "",
      self: own,
    });
    await tell(tx, ctx, found, approve ? "system_approval_approved" : "system_approval_declined");
    if (approve) await recordReleases(tx, ctx.organizationId, [about.id], "system");
    const log = audited(found);
    await audit(tx, ctx, {
      action: approve ? "system_approval.approved" : "system_approval.declined",
      entity: log.entity,
      after: { ...log.about, ...(own ? { ownRequest: true } : {}), ...(approve ? { recentSignIn: confirmed } : {}) },
    });
    return detail(tx, ctx, id);
  });
}

/** Takes back a request that still waits, or ends an approval, which needs a reason. */
export function withdrawSystemApproval(
  ctx: Context,
  id: string,
  input: WithdrawSystemApprovalInput,
): Promise<SystemApprovalDetail> {
  personOnly(ctx);
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const before = await one(tx, ctx, id);
    await hold(tx, ctx, before.row.appId, before.row.systemId);
    const found = await one(tx, ctx, id);
    const { state } = needOf(found.row);
    if (found.row.endedAt || (state !== "waiting" && state !== "approved")) {
      throw new AppError(409, "There's nothing to take back anymore. Reload the page.");
    }
    if (state === "waiting" && found.row.requestedBy !== ctx.user.id) {
      throw new AppError(403, "Only the person who asked can take it back. Decline it instead.");
    }
    if (state === "approved") {
      requireRole(ctx, "admin", "reviewer");
      if (!input.note) throw new AppError(400, "Say why, so they know what to change");
    }
    await set(tx, ctx, id, {
      state: "withdrawn",
      withdrawnBy: ctx.user.id,
      withdrawnAt: new Date(),
      withdrawnNote: input.note ?? "",
    });
    if (state === "approved") {
      await tell(tx, ctx, found, "system_approval_withdrawn");
      await recordReleases(tx, ctx.organizationId, [found.app.id], "system");
    }
    const { entity, about } = audited(found);
    const action = state === "approved" ? "system_approval.withdrawn" : "system_approval.taken_back";
    await audit(tx, ctx, { action, entity, after: about });
    return detail(tx, ctx, id);
  });
}

/** Apps in use that a system's switch is about, also where someone said that it isn't used. */
export function systemApprovalReach(ctx: Context, id: string): Promise<SystemApprovalReach> {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .select({ id: system.id })
      .from(system)
      .where(and(shownSystems(ctx), eq(system.id, id)));
    if (!row) throw notFound("System");
    const uses = await usesOf(tx, ctx.organizationId, { systemIds: [id], dismissed: true });
    const about = [...new Set(uses.map((u) => u.appId))];
    return {
      apps: await tx.$count(
        app,
        and(eq(app.organizationId, ctx.organizationId), inArray(app.id, about), isNull(app.retiredAt)),
      ),
    };
  });
}

/** Turns the need for approval of a system on or off. Answers that people gave earlier stay. */
export function setSystemNeedsApproval(ctx: Context, id: string, input: SystemNeedsApprovalInput): Promise<void> {
  personOnly(ctx);
  requireRole(ctx, "admin");
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const using = () => usesOf(tx, ctx.organizationId, { systemIds: [id], dismissed: true });
    // Apps first and then the system, as everything that changes what an app uses does.
    await holdApps(tx, ctx.organizationId, [...new Set((await using()).map((u) => u.appId))].sort());
    const [current] = await tx
      .select()
      .from(system)
      .where(and(shownSystems(ctx), eq(system.id, id)))
      .for("update");
    if (!current) throw notFound("System");
    const to = { needsApproval: input.needed, approvalNote: input.note ?? "" };
    const change = changesTo({ needsApproval: current.needsApproval, approvalNote: current.approvalNote }, to, [
      "approvalNote",
    ]);
    if (!change) return;
    await tx
      .update(system)
      .set(to)
      .where(and(eq(system.organizationId, ctx.organizationId), eq(system.id, id)));
    await audit(tx, ctx, { action: "system.updated", entity: { type: "system", id, name: current.name }, ...change });
    if (current.needsApproval === input.needed) return;
    if (input.needed) await askSeenAgain(tx, ctx.organizationId, id);
    await syncSystemApprovals(tx, ctx, { systemIds: [id] });
    const apps = [...new Set((await using()).map((u) => u.appId))];
    await recordReleases(tx, ctx.organizationId, await holdApps(tx, ctx.organizationId, apps), "system");
  });
}
