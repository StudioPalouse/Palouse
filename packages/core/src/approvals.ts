import { schema, type Tx } from "@palouse/db";
import { days } from "@palouse/policy";
import type {
  Approval,
  ApprovalDetail,
  ApprovalState,
  AskApprovalInput,
  DecideApprovalInput,
  RiskTier,
} from "@palouse/schemas";
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { detailsByApp } from "./app-details.ts";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { approvalsOf, lastEvaluation, recordPullApproval, recordRelease, releasesByApp, sameCode } from "./release.ts";
import { refuseSecrets } from "./secrets.ts";
import { isOpen } from "./standing.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const { app, appSource, finding, approvalDecision, approvalRequest, member, organizationSettings, person, scan, user } =
  schema;
type ScanRow = typeof scan.$inferSelect;
const LIST = 200;
const GONE = "someone who has left";

export const personOnly = (ctx: Context) => {
  // Tokens have no route here either. An agent could otherwise ask for, or give, approval of its own code.
  if (ctx.token) throw new AppError(403, "A person has to do this in Palouse");
};

const codeOf = (row: Pick<ScanRow, "commit" | "uploadHash">) => row.commit ?? row.uploadHash;

/** Says whether code is still the newest of its branch or pull request, in the place that the app is linked to now. */
async function currentCode(tx: Tx, organizationId: string, appIds: string[]) {
  if (!appIds.length) return () => false;
  const about = await detailsByApp(tx, organizationId, appIds);
  const sources = await tx
    .select()
    .from(appSource)
    .where(and(eq(appSource.organizationId, organizationId), inArray(appSource.appId, appIds)));
  const newest = await tx
    .selectDistinctOn([scan.appId, scan.kind, scan.pull])
    .from(scan)
    .where(
      and(
        eq(scan.organizationId, organizationId),
        inArray(scan.appId, appIds),
        inArray(scan.kind, ["code", "pull"]),
        sql`coalesce(${scan.commit}, ${scan.uploadHash}) is not null`,
      ),
    )
    .orderBy(scan.appId, scan.kind, scan.pull, desc(scan.createdAt));
  const uploads = await tx
    .selectDistinctOn([scan.appId], { appId: scan.appId, repoId: scan.repoId })
    .from(scan)
    .where(and(eq(scan.organizationId, organizationId), inArray(scan.appId, appIds), eq(scan.kind, "code")))
    .orderBy(scan.appId, desc(scan.createdAt))
    .then((rows) => rows.filter((s) => s.repoId === null));
  return (appId: string, code: string, row: ScanRow | null) => {
    const source = sources.find((s) => s.appId === appId);
    // Once there is code, that's what has to be approved.
    if (!row) return !source && !uploads.some((s) => s.appId === appId) && about(appId)?.code === code;
    const last = newest.find((s) => s.appId === row.appId && s.kind === row.kind && s.pull === row.pull);
    return !!last && codeOf(last) === code && sameCode(row, source) && sameCode(last, source);
  };
}
type IsCurrent = Awaited<ReturnType<typeof currentCode>>;

function stateOf({ request, scan: from, app: about }: Selected, isCurrent: IsCurrent): ApprovalState {
  if (request.state === "declined" || request.state === "withdrawn") return request.state;
  if (request.expiresAt && request.expiresAt <= new Date()) return "expired";
  const same = !about.retiredAt && about.riskTier === request.riskTier && isCurrent(about.id, request.code, from);
  return same ? request.state : "outdated";
}

/** What the rules say about the code of one scan now. */
async function releaseOf(tx: Tx, about: Selected["app"], row: ScanRow | null) {
  const { id, organizationId, riskTier } = about;
  if (row?.kind === "pull") {
    const last = await lastEvaluation(tx, organizationId, row.id);
    if (!last) return null;
    const { required = false, count = 0, expires_after = "90d" } = last.rules.tier.approval ?? {};
    return {
      release: {
        outcome: last.outcome,
        checks: last.checks,
        approvals: required ? count : 0,
        rulesVersion: last.policyVersion,
      },
      lasts: days(expires_after),
    };
  }
  const [source] = await tx
    .select()
    .from(appSource)
    .where(and(eq(appSource.organizationId, organizationId), eq(appSource.appId, id)));
  const found = (await releasesByApp(tx, organizationId, [{ id, riskTier, source: source ?? null }]))(id);
  // Null while a newer scan runs, because until it ends nobody knows.
  return (row ? found.scanId : found.about)
    ? { release: found.release, lasts: days(found.snapshot.tier.approval?.expires_after ?? "90d") }
    : null;
}

export const selfAllowed = async (tx: Tx, organizationId: string) => {
  const [row] = await tx
    .select({ on: organizationSettings.selfApproval })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, organizationId));
  return row?.on ?? false;
};
export const deciders = (tx: Tx, organizationId: string, except: string) =>
  tx
    .select({ id: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, organizationId),
        inArray(member.role, ["admin", "reviewer"]),
        ne(member.userId, except),
      ),
    );

const select = (tx: Tx, ctx: Context, id?: string) =>
  tx
    .select({ request: approvalRequest, scan, app, by: user.name })
    .from(approvalRequest)
    .innerJoin(app, and(eq(app.organizationId, approvalRequest.organizationId), eq(app.id, approvalRequest.appId)))
    .leftJoin(scan, and(eq(scan.organizationId, approvalRequest.organizationId), eq(scan.id, approvalRequest.scanId)))
    .leftJoin(person, ownerJoin)
    .leftJoin(user, eq(user.id, approvalRequest.requestedBy))
    .where(
      and(
        eq(approvalRequest.organizationId, ctx.organizationId),
        id ? eq(approvalRequest.id, id) : undefined,
        visibleTo(ctx),
      ),
    )
    // What still waits comes first, so a long history can't push it off the list.
    .orderBy(desc(sql`${approvalRequest.state} = 'waiting'`), desc(approvalRequest.createdAt))
    .limit(LIST);
type Selected = Awaited<ReturnType<typeof select>>[number];

/** The requests as this person sees them. */
async function views(tx: Tx, ctx: Context, rows: Selected[], self: boolean): Promise<Approval[]> {
  const open = rows.filter((r) => r.request.state === "waiting" || r.request.state === "approved");
  const isCurrent = await currentCode(tx, ctx.organizationId, [...new Set(open.map((r) => r.app.id))]);
  const said = new Set(
    (
      await tx
        .select({ id: approvalDecision.requestId })
        .from(approvalDecision)
        .where(and(eq(approvalDecision.organizationId, ctx.organizationId), eq(approvalDecision.reviewer, ctx.user.id)))
    ).map((d) => d.id),
  );
  return rows.map((row) => {
    const { request, scan: from, app: about, by } = row;
    const state = stateOf(row, isCurrent);
    const isYours = request.requestedBy === ctx.user.id;
    return {
      id: request.id,
      app: { id: about.id, name: about.name },
      riskTier: request.riskTier,
      state,
      code: request.code,
      uploaded: !!from && from.commit === null,
      details: request.details,
      pull: from?.pull ?? null,
      requestedBy: by ?? GONE,
      isYours,
      waitsForYou:
        state === "waiting" && ctx.role !== "member" && !ctx.token && (!isYours || self) && !said.has(request.id),
      createdAt: request.createdAt.toISOString(),
    };
  });
}

export const listApprovals = (ctx: Context): Promise<Approval[]> =>
  inTenant(ctx, async (tx) => views(tx, ctx, await select(tx, ctx), await selfAllowed(tx, ctx.organizationId)));

async function detail(tx: Tx, ctx: Context, id: string): Promise<ApprovalDetail> {
  const [row] = await select(tx, ctx, id);
  if (!row) throw notFound("Request");
  const { request, scan: from, app: about } = row;
  const self = await selfAllowed(tx, ctx.organizationId);
  const [seen] = await views(tx, ctx, [row], self);
  if (!seen) throw notFound("Request");
  const decisions = await tx
    .select({ row: approvalDecision, by: user.name })
    .from(approvalDecision)
    .leftJoin(user, eq(user.id, approvalDecision.reviewer))
    .where(and(eq(approvalDecision.organizationId, ctx.organizationId), eq(approvalDecision.requestId, id)))
    .orderBy(asc(approvalDecision.at));
  const [previous] = await tx
    .select({ code: approvalRequest.code, details: approvalRequest.details, at: approvalRequest.decidedAt })
    .from(approvalRequest)
    .leftJoin(scan, and(eq(scan.organizationId, approvalRequest.organizationId), eq(scan.id, approvalRequest.scanId)))
    .where(
      and(
        eq(approvalRequest.organizationId, ctx.organizationId),
        eq(approvalRequest.appId, request.appId),
        eq(approvalRequest.state, "approved"),
        ne(approvalRequest.code, request.code),
        lt(approvalRequest.createdAt, request.createdAt),
        // Comparing only makes sense within one repo, or between details.
        from
          ? and(eq(scan.kind, "code"), from.repoId === null ? isNull(scan.repoId) : eq(scan.repoId, from.repoId))
          : isNull(approvalRequest.scanId),
      ),
    )
    .orderBy(desc(approvalRequest.createdAt))
    .limit(1);
  const live = seen.state === "waiting" || seen.state === "approved";
  const release = live ? ((await releaseOf(tx, about, from))?.release ?? null) : null;
  const said = decisions.some((d) => d.row.reviewer === ctx.user.id);
  return {
    ...seen,
    note: request.note,
    scanId: from?.id ?? null,
    repoUrl: from?.fullName ? `https://github.com/${from.fullName}` : null,
    release,
    decisions: decisions.map(({ row: d, by }) => ({
      id: d.id,
      by: by ?? GONE,
      decision: d.decision,
      note: d.note,
      self: d.self,
      at: d.at.toISOString(),
    })),
    expiresAt: request.expiresAt?.toISOString() ?? null,
    canWithdraw: seen.state === "waiting" && seen.isYours,
    cannot: ctx.role === "member" ? null : said ? "decided" : seen.isYours && !self ? "yours" : null,
    alone: !self && !(await deciders(tx, ctx.organizationId, request.requestedBy)).length,
    previous: previous?.at
      ? {
          code: previous.code,
          details: previous.details,
          at: previous.at.toISOString(),
          found: await tx.$count(
            finding,
            and(
              eq(finding.organizationId, ctx.organizationId),
              eq(finding.appId, request.appId),
              isOpen,
              gt(finding.firstSeenAt, previous.at),
            ),
          ),
        }
      : null,
  };
}
export const getApproval = (ctx: Context, id: string): Promise<ApprovalDetail> =>
  inTenant(ctx, (tx) => detail(tx, ctx, id));

/** Asks the reviewers to approve the newest code, or the details of an app without any. Whoever can edit it can ask. */
export function askApproval(ctx: Context, appId: string, input: AskApprovalInput): Promise<ApprovalDetail> {
  personOnly(ctx);
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const [found] = await tx
      .select({ app, scan })
      .from(app)
      .leftJoin(
        scan,
        and(
          eq(scan.organizationId, app.organizationId),
          eq(scan.appId, app.id),
          input.scanId ? eq(scan.id, input.scanId) : sql`false`,
        ),
      )
      .leftJoin(person, ownerJoin)
      .where(
        and(
          eq(app.organizationId, ctx.organizationId),
          eq(app.id, appId),
          // Whoever sees an app's findings can edit it.
          visibleTo(ctx),
        ),
      )
      // Held, so that two people can't ask for the same thing at once.
      .for("update", { of: app });
    if (!found || (input.scanId && !found.scan)) throw notFound("App");
    const { app: about, scan: from } = found;
    if (about.retiredAt) throw new AppError(409, "This app is retired. Bring it back first.");
    const details = from ? null : (await detailsByApp(tx, ctx.organizationId, [appId]))(appId);
    const code = from ? codeOf(from) : details?.code;
    if (from?.kind === "url" || !code) throw new AppError(409, "Only code that was scanned can be approved");
    if (!(await currentCode(tx, ctx.organizationId, [appId]))(appId, code, from)) {
      throw new AppError(
        409,
        from
          ? "There's newer code now. Reload the page and ask for that."
          : "This app has code now, so that has to be scanned and approved. Reload the page.",
      );
    }
    const now = await releaseOf(tx, about, from);
    if (now?.release.outcome !== "needs_approval") throw new AppError(409, whyNot(now?.release.outcome));
    const asked = (await approvalsOf(tx, ctx.organizationId, [appId]))(from ?? { appId, details: code });
    if (asked?.ref.state === "waiting") throw new AppError(409, "Someone already asked for this. Reload the page.");
    const [row] = await tx
      .insert(approvalRequest)
      .values({
        organizationId: ctx.organizationId,
        appId,
        scanId: from?.id ?? null,
        details: details?.details ?? null,
        code,
        riskTier: about.riskTier,
        policyVersion: now.release.rulesVersion,
        requestedBy: ctx.user.id,
        note: input.note ?? "",
      })
      .returning();
    if (!row) throw new Error("The request wasn't saved");
    await notify(
      tx,
      ctx.organizationId,
      (await deciders(tx, ctx.organizationId, ctx.user.id)).map((d) => d.id),
      { type: "release_requested", appId, approvalId: row.id },
    );
    await audit(tx, ctx, {
      action: "release.requested",
      entity: { type: "app", id: appId, name: about.name },
      after: {
        approvalId: row.id,
        code,
        ...(from?.pull ? { pull: from.pull } : {}),
        ...(from ? {} : { noSource: true }),
      },
    });
    return detail(tx, ctx, row.id);
  });
}
const whyNot = (outcome: string | undefined) =>
  outcome === "blocked"
    ? "The release rules block this. Fix what they list first."
    : outcome === "passed" || outcome === "approved"
      ? "Nobody has to approve this"
      : "Wait for a scan that finishes, then try again";

/** Which tier an approval is for, so that the server can ask for a recent sign-in first. */
export const tierOfApproval = (ctx: Context, id: string): Promise<RiskTier> =>
  inTenant(ctx, async (tx) => {
    const [row] = await select(tx, ctx, id);
    if (!row) throw notFound("Request");
    return row.app.riskTier;
  });

/** A reviewer or an admin approves or declines. `confirmed` says that they signed in a moment ago. */
export function decideApproval(
  ctx: Context,
  id: string,
  input: DecideApprovalInput,
  { confirmed }: { confirmed: boolean },
): Promise<ApprovalDetail> {
  personOnly(ctx);
  requireRole(ctx, "admin", "reviewer");
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    // Held, so two reviewers can't answer at once and leave a mixed result.
    await tx
      .select({ id: approvalRequest.id })
      .from(approvalRequest)
      .where(and(eq(approvalRequest.organizationId, ctx.organizationId), eq(approvalRequest.id, id)))
      .for("update");
    const [row] = await select(tx, ctx, id);
    if (!row) throw notFound("Request");
    const { request, scan: from, app: about } = row;
    const state = stateOf(row, await currentCode(tx, ctx.organizationId, [about.id]));
    if (state === "outdated")
      throw new AppError(409, "The code or the app changed since, so this can't be decided anymore");
    if (state !== "waiting") throw new AppError(409, "Someone already decided this. Reload the page.");
    const own = request.requestedBy === ctx.user.id;
    const approve = input.decision === "approve";
    if (own && !(await selfAllowed(tx, ctx.organizationId))) {
      throw new AppError(403, "You asked for this, so someone else has to decide");
    }
    if (approve && about.riskTier === "business-critical" && !confirmed) {
      throw new AppError(409, "This app became business-critical just now. Try again.");
    }
    const now = await releaseOf(tx, about, from);
    if (approve && now?.release.outcome !== "needs_approval") throw new AppError(409, whyNot(now?.release.outcome));
    const at = new Date();
    const [said] = await tx
      .insert(approvalDecision)
      .values({
        organizationId: ctx.organizationId,
        requestId: id,
        reviewer: ctx.user.id,
        decision: input.decision,
        note: input.note ?? "",
        self: own,
        at,
      })
      .onConflictDoNothing()
      .returning({ id: approvalDecision.id });
    if (!said) throw new AppError(409, "You already approved this. Someone else has to approve it too.");
    const given = await tx.$count(
      approvalDecision,
      and(
        eq(approvalDecision.organizationId, ctx.organizationId),
        eq(approvalDecision.requestId, id),
        eq(approvalDecision.decision, "approve"),
      ),
    );
    const over = !approve || given >= (now?.release.approvals ?? 1);
    if (over) {
      await tx
        .update(approvalRequest)
        .set({
          state: approve ? "approved" : "declined",
          decidedAt: at,
          expiresAt: approve ? new Date(at.getTime() + (now?.lasts ?? 90) * 86_400_000) : null,
        })
        .where(and(eq(approvalRequest.organizationId, ctx.organizationId), eq(approvalRequest.id, id)));
      const [owner] = await tx
        .select({ id: person.userId })
        .from(app)
        .innerJoin(person, ownerJoin)
        .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, about.id)));
      await notify(
        tx,
        ctx.organizationId,
        [request.requestedBy, owner?.id].filter((who) => who !== ctx.user.id),
        { type: approve ? "release_approved" : "release_declined", appId: about.id, approvalId: id },
      );
    }
    await (from?.kind === "pull"
      ? recordPullApproval(tx, from)
      : recordRelease(tx, ctx.organizationId, about.id, "approval"));
    await audit(tx, ctx, {
      action: approve ? "release.approved" : "release.declined",
      entity: { type: "app", id: about.id, name: about.name },
      after: {
        approvalId: id,
        code: request.code,
        ...(from?.pull ? { pull: from.pull } : {}),
        ...(from ? {} : { noSource: true }),
        ...(own ? { ownRequest: true } : {}),
        ...(approve ? { approvals: given, needed: now?.release.approvals ?? 1, recentSignIn: confirmed } : {}),
      },
    });
    return detail(tx, ctx, id);
  });
}

export function withdrawApproval(ctx: Context, id: string): Promise<ApprovalDetail> {
  personOnly(ctx);
  return inTenant(ctx, async (tx) => {
    const [row] = await select(tx, ctx, id);
    if (row?.request.requestedBy !== ctx.user.id) throw notFound("Request");
    const [gone] = await tx
      .update(approvalRequest)
      .set({ state: "withdrawn" })
      .where(
        and(
          eq(approvalRequest.organizationId, ctx.organizationId),
          eq(approvalRequest.id, id),
          eq(approvalRequest.state, "waiting"),
        ),
      )
      .returning({ id: approvalRequest.id });
    if (!gone) throw new AppError(409, "Someone already decided this. Reload the page.");
    // With two approvals needed, one may have been given already.
    await (row.scan?.kind === "pull"
      ? recordPullApproval(tx, row.scan)
      : recordRelease(tx, ctx.organizationId, row.app.id, "approval"));
    await audit(tx, ctx, {
      action: "release.withdrawn",
      entity: { type: "app", id: row.app.id, name: row.app.name },
      after: { approvalId: id, code: row.request.code },
    });
    return detail(tx, ctx, id);
  });
}
