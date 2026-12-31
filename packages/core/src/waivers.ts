import { schema, type Tx } from "@palouse/db";
import { days } from "@palouse/policy";
import type { AskWaiverInput, DecideApprovalInput, RiskTier, Waiver, WaiverState } from "@palouse/schemas";
import { SEVERITIES } from "@palouse/schemas";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { deciders, personOnly, selfAllowed } from "./approvals.ts";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { recordRelease, rulesOf } from "./release.ts";
import { refuseSecrets } from "./secrets.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const { app, finding, person, user, waiver } = schema;
const LIST = 200;
const DAY = 86_400_000;
const GONE = "Someone who has left";
const decider = alias(user, "decider");

/** The longest that a problem can be accepted for, from the release rules as they are now. */
export const longestWaiver = async (tx: Tx, organizationId: string) =>
  days((await rulesOf(tx, organizationId)).settings.waiver_max_age);

const select = (tx: Tx, ctx: Context, by: { id?: string; findingId?: string }) =>
  tx
    .select({ waiver, finding, app, asked: user.name, decided: decider.name })
    .from(waiver)
    .innerJoin(finding, and(eq(finding.organizationId, waiver.organizationId), eq(finding.id, waiver.findingId)))
    .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
    .leftJoin(person, ownerJoin)
    .leftJoin(user, eq(user.id, waiver.requestedBy))
    .leftJoin(decider, eq(decider.id, waiver.decidedBy))
    .where(
      and(
        eq(waiver.organizationId, ctx.organizationId),
        by.id ? eq(waiver.id, by.id) : undefined,
        by.findingId ? eq(waiver.findingId, by.findingId) : undefined,
        visibleTo(ctx),
      ),
    )
    // What still waits comes first, so a long history can't push it off the list.
    .orderBy(desc(sql`${waiver.state} = 'waiting'`), desc(waiver.createdAt))
    .limit(LIST);
type Selected = Awaited<ReturnType<typeof select>>[number];

const inCode = (row: Pick<Selected["finding"], "state">) => row.state === "open" || row.state === "ruled_out";
/** The same rule as `standing`, and what it means for a request that nobody answered yet. */
function stateOf({ waiver: w, finding: f, app: about }: Selected): WaiverState {
  if (w.state !== "waiting" && w.state !== "approved") return w.state;
  if (w.expiresAt && w.expiresAt <= new Date()) return "expired";
  // Listed from the most serious down.
  if (SEVERITIES.indexOf(f.severity) < SEVERITIES.indexOf(w.severity)) return "outdated";
  return w.state === "waiting" && (!inCode(f) || about.retiredAt) ? "outdated" : w.state;
}

const view = (ctx: Context, row: Selected, self: boolean): Waiver => {
  const { waiver: w, finding: f, app: about } = row;
  const state = stateOf(row);
  const isYours = w.requestedBy === ctx.user.id;
  const reviewer = ctx.role !== "member" && !ctx.token;
  return {
    id: w.id,
    kind: w.kind,
    state,
    finding: { id: f.id, title: f.title, severity: f.severity },
    app: { id: about.id, name: about.name },
    riskTier: about.riskTier,
    reason: w.reason,
    days: w.days,
    requestedBy: row.asked ?? GONE,
    isYours,
    waitsForYou: state === "waiting" && reviewer && (!isYours || self),
    canEnd: (state === "waiting" && isYours && !ctx.token) || (state === "approved" && reviewer),
    decision:
      w.decidedAt && (w.state === "approved" || w.state === "declined" || w.state === "ended")
        ? { by: row.decided ?? GONE, note: w.note, self: w.self, at: w.decidedAt.toISOString() }
        : null,
    expiresAt: w.expiresAt?.toISOString() ?? null,
    createdAt: w.createdAt.toISOString(),
  };
};

export async function waiversOf(tx: Tx, ctx: Context, by: { findingId?: string } = {}): Promise<Waiver[]> {
  const self = await selfAllowed(tx, ctx.organizationId);
  return (await select(tx, ctx, by)).map((row) => view(ctx, row, self));
}
export const listWaivers = (ctx: Context): Promise<Waiver[]> => inTenant(ctx, (tx) => waiversOf(tx, ctx));

async function one(tx: Tx, ctx: Context, id: string) {
  const [row] = await select(tx, ctx, { id });
  if (!row) throw notFound("Request");
  return row;
}
const viewOf = async (tx: Tx, ctx: Context, id: string) =>
  view(ctx, await one(tx, ctx, id), await selfAllowed(tx, ctx.organizationId));
/** Holds the finding, so that answers about it can't cross each other, or a scan. */
const hold = (tx: Tx, ctx: Context, findingId: string) =>
  tx
    .select({ id: finding.id })
    .from(finding)
    .where(and(eq(finding.organizationId, ctx.organizationId), eq(finding.id, findingId)))
    .for("update");
const audited = ({ waiver: w, finding: f, app: about }: Selected) => ({
  entity: { type: "app" as const, id: about.id, name: about.name },
  about: { waiverId: w.id, findingId: f.id, rule: f.ruleId, severity: f.severity, kind: w.kind },
});

/** Asks a reviewer to accept a finding for a while, or to agree that it's not a problem. */
export function askWaiver(ctx: Context, findingId: string, input: AskWaiverInput): Promise<Waiver> {
  personOnly(ctx);
  refuseSecrets(input.reason);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, findingId);
    const [found] = await tx
      .select({ finding, app })
      .from(finding)
      .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
      .leftJoin(person, ownerJoin)
      .where(and(eq(finding.organizationId, ctx.organizationId), eq(finding.id, findingId), visibleTo(ctx)));
    if (!found) throw notFound("Finding");
    if (!inCode(found.finding)) throw new AppError(409, "This isn't open anymore. Reload the page.");
    if (found.app.retiredAt) throw new AppError(409, "This app is retired. Bring it back first.");
    const longest = await longestWaiver(tx, ctx.organizationId);
    if (input.kind === "accepted" && input.days > longest) {
      throw new AppError(400, `The release rules allow ${longest} days at most`);
    }
    const before = await select(tx, ctx, { findingId });
    if (before.some((row) => ["waiting", "approved"].includes(stateOf(row)))) {
      throw new AppError(409, "Someone already asked for this. Reload the page.");
    }
    // A request that went out of date while it waited gives way to this one.
    await tx
      .update(waiver)
      .set({ state: "withdrawn" })
      .where(
        and(
          eq(waiver.organizationId, ctx.organizationId),
          eq(waiver.findingId, findingId),
          eq(waiver.state, "waiting"),
        ),
      );
    const [made] = await tx
      .insert(waiver)
      .values({
        organizationId: ctx.organizationId,
        findingId,
        kind: input.kind,
        severity: found.finding.severity,
        reason: input.reason,
        days: input.kind === "accepted" ? input.days : null,
        requestedBy: ctx.user.id,
      })
      .returning({ id: waiver.id });
    if (!made) throw new Error("The request wasn't saved");
    await notify(
      tx,
      ctx.organizationId,
      (await deciders(tx, ctx.organizationId, ctx.user.id)).map((d) => d.id),
      { type: "waiver_requested", appId: found.app.id, findingId },
    );
    const { entity, about } = audited(await one(tx, ctx, made.id));
    await audit(tx, ctx, { action: "waiver.requested", entity, after: { ...about, days: input.days ?? null } });
    return viewOf(tx, ctx, made.id);
  });
}

/** Which tier it's for, so that the server can ask for a recent sign-in first. */
export const tierOfWaiver = (ctx: Context, id: string): Promise<RiskTier> =>
  inTenant(ctx, async (tx) => (await one(tx, ctx, id)).app.riskTier);

export function decideWaiver(
  ctx: Context,
  id: string,
  input: DecideApprovalInput,
  { confirmed }: { confirmed: boolean },
): Promise<Waiver> {
  personOnly(ctx);
  requireRole(ctx, "admin", "reviewer");
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, (await one(tx, ctx, id)).finding.id);
    const row = await one(tx, ctx, id);
    const { waiver: w, finding: f, app: about } = row;
    const state = stateOf(row);
    if (state === "outdated") throw new AppError(409, "The finding changed since, so this can't be decided anymore");
    if (state !== "waiting") throw new AppError(409, "Someone already decided this. Reload the page.");
    const own = w.requestedBy === ctx.user.id;
    if (own && !(await selfAllowed(tx, ctx.organizationId))) {
      throw new AppError(403, "You asked for this, so someone else has to decide");
    }
    const approve = input.decision === "approve";
    if (approve && about.riskTier === "business-critical" && !confirmed) {
      throw new AppError(409, "This app became business-critical just now. Try again.");
    }
    if (approve && w.days !== null) {
      const longest = await longestWaiver(tx, ctx.organizationId);
      if (w.days > longest) throw new AppError(409, `The release rules only allow ${longest} days now. Decline it.`);
    }
    const at = new Date();
    if (approve) {
      // One that ran out, or was for a lower severity, makes room. Only one can stand.
      await tx
        .update(waiver)
        .set({ state: "ended" })
        .where(
          and(
            eq(waiver.organizationId, ctx.organizationId),
            eq(waiver.findingId, f.id),
            eq(waiver.state, "approved"),
            ne(waiver.id, id),
          ),
        );
    }
    await tx
      .update(waiver)
      .set({
        state: approve ? "approved" : "declined",
        decidedBy: ctx.user.id,
        decidedAt: at,
        note: input.note ?? "",
        self: own,
        expiresAt: approve && w.days !== null ? new Date(at.getTime() + w.days * DAY) : null,
      })
      .where(and(eq(waiver.organizationId, ctx.organizationId), eq(waiver.id, id)));
    const [owner] = await tx
      .select({ id: person.userId })
      .from(app)
      .innerJoin(person, ownerJoin)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, about.id)));
    await notify(
      tx,
      ctx.organizationId,
      [w.requestedBy, owner?.id].filter((who) => who !== ctx.user.id),
      { type: approve ? "waiver_approved" : "waiver_declined", appId: about.id, findingId: f.id },
    );
    if (approve) await recordRelease(tx, ctx.organizationId, about.id, "finding");
    const log = audited(row);
    await audit(tx, ctx, {
      action: approve ? "waiver.approved" : "waiver.declined",
      entity: log.entity,
      after: {
        ...log.about,
        ...(own ? { ownRequest: true } : {}),
        ...(approve ? { days: w.days, recentSignIn: confirmed } : {}),
      },
    });
    return viewOf(tx, ctx, id);
  });
}

/** Takes back a request that still waits, or opens a finding again before its time is over. */
export function endWaiver(ctx: Context, id: string): Promise<Waiver> {
  personOnly(ctx);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, (await one(tx, ctx, id)).finding.id);
    const row = await one(tx, ctx, id);
    const waiting = row.waiver.state === "waiting";
    if (!waiting && stateOf(row) !== "approved") throw new AppError(409, "This already ended. Reload the page.");
    if (waiting && row.waiver.requestedBy !== ctx.user.id) {
      throw new AppError(403, "Only the person who asked can take it back. Decline it instead.");
    }
    if (!waiting) requireRole(ctx, "admin", "reviewer");
    await tx
      .update(waiver)
      .set({ state: waiting ? "withdrawn" : "ended" })
      .where(and(eq(waiver.organizationId, ctx.organizationId), eq(waiver.id, id)));
    if (!waiting) await recordRelease(tx, ctx.organizationId, row.app.id, "finding");
    const { entity, about } = audited(row);
    await audit(tx, ctx, { action: waiting ? "waiver.withdrawn" : "waiver.ended", entity, after: about });
    return viewOf(tx, ctx, id);
  });
}
