import { type Db, schema, type Tx, withScope } from "@palouse/db";
import {
  type AiRequest,
  type AiRequestDetail,
  assessRisk,
  type CreateAiRequestInput,
  type DecideAiRequestInput,
  type PersonRef,
  RISK_LEVELS,
  type RiskLevel,
  riskAtLeast,
  systemKey,
  type UpdateAiRequestInput,
} from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray, ne, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { holdStages, seats, seenAiRequests } from "./ai-access.ts";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { addJob } from "./jobs.ts";
import { notify } from "./notifications.ts";
import { refuseSecrets } from "./secrets.ts";
import { GONE } from "./submissions.ts";
import { shownSystems } from "./system-access.ts";
import { addSystem, holdSystems } from "./systems.ts";
import { vendorNamed } from "./vendors.ts";

const { aiCapability, aiProfile, aiRequest, aiRequestEvent, aiRequestStep, member, notification } = schema;
const { organization, organizationSettings, system, team, user } = schema;
const resulting = alias(system, "resulting");
type Row = typeof aiRequest.$inferSelect;
type Step = typeof aiRequestStep.$inferSelect;
type Event = typeof aiRequestEvent.$inferSelect;
type News =
  "ai_request_received" | "ai_request_comment" | "ai_request_changes" | "ai_request_approved" | "ai_request_rejected";
/** The kind of job that emails someone about one of these notifications. */
export const AI_REQUEST_EMAIL = "ai_request_email";
const LIST = 500;
/** For each person, so nobody can bury the council. */
const OPEN_MAX = 50;
/** On one request. */
const EVENTS_MAX = 500;
const ADMINS = "Admin approval";
const OPEN = ["in_review", "changes_requested"] as const;
const isOpen = (row: Row) => row.status === "in_review" || row.status === "changes_requested";

const one = (ctx: Context, id: string) => and(eq(aiRequest.organizationId, ctx.organizationId), eq(aiRequest.id, id));
const stepsOf = (tx: Tx, ctx: Context, requestIds: string[]) =>
  tx
    .select()
    .from(aiRequestStep)
    .where(and(eq(aiRequestStep.organizationId, ctx.organizationId), inArray(aiRequestStep.requestId, requestIds)))
    .orderBy(asc(aiRequestStep.position));

type Reviewer = { userId: string; name: string };
/**
 * Says who can decide in a step: the people in its stage now, without the person who asked. If that's nobody, the
 * admins, again without them. Someone who asked decides only when they're the one admin there is.
 */
async function reviewersFor(tx: Tx, ctx: Context) {
  const people = await seats(tx, ctx);
  const admins = await tx
    .select({ userId: member.userId, name: user.name })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, ctx.organizationId), eq(member.role, "admin")))
    .orderBy(asc(user.name));
  return ({ stageId }: Pick<Step, "stageId">, requestedBy: string): Reviewer[] => {
    const others = (list: Reviewer[]) => list.filter((p) => p.userId !== requestedBy);
    const inStage = others(people.filter((p) => p.stageId === stageId));
    if (inStage.length) return inStage;
    const otherAdmins = others(admins);
    return otherAdmins.length ? otherAdmins : admins;
  };
}

/**
 * Whether this person can decide now. Nobody approves a stage twice, unless it's stuck: everyone left in it already
 * approved, and whoever it was waiting for is gone.
 */
const isTurnOf = (userId: string, reviewers: Reviewer[], given: string[]) =>
  reviewers.some((r) => r.userId === userId) &&
  (!given.includes(userId) || reviewers.every((r) => given.includes(r.userId)));

const approvals = (tx: Tx, ctx: Context, where: SQL) =>
  tx
    .select({ stepId: aiRequestEvent.stepId, userId: aiRequestEvent.userId, name: user.name })
    .from(aiRequestEvent)
    .leftJoin(user, eq(user.id, aiRequestEvent.userId))
    .where(and(eq(aiRequestEvent.organizationId, ctx.organizationId), eq(aiRequestEvent.type, "approved"), where))
    .orderBy(asc(aiRequestEvent.number));

const load = (tx: Tx, ctx: Context, where?: SQL) =>
  tx
    .select({
      row: aiRequest,
      by: user.name,
      system: { id: system.id, name: system.name },
      result: { id: resulting.id, name: resulting.name },
      team: { id: team.id, name: team.name },
    })
    .from(aiRequest)
    .leftJoin(user, eq(user.id, aiRequest.requestedBy))
    // A service is out of sight while Services is off, and so is its name here.
    .leftJoin(system, and(shownSystems(ctx), eq(system.id, aiRequest.systemId)))
    .leftJoin(
      resulting,
      and(
        eq(resulting.organizationId, aiRequest.organizationId),
        eq(resulting.id, aiRequest.resultSystemId),
        inArray(resulting.id, tx.select({ id: system.id }).from(system).where(shownSystems(ctx))),
      ),
    )
    .leftJoin(team, and(eq(team.organizationId, aiRequest.organizationId), eq(team.id, aiRequest.teamId)))
    .where(and(seenAiRequests(ctx), where))
    .orderBy(desc(aiRequest.createdAt), desc(aiRequest.id))
    .limit(LIST);

async function views(tx: Tx, ctx: Context, found: Awaited<ReturnType<typeof load>>) {
  const waiting = found.filter(({ row }) => row.status === "in_review").map(({ row }) => row.id);
  const active = waiting.length ? (await stepsOf(tx, ctx, waiting)).filter((s) => s.status === "active") : [];
  const approved = active.length
    ? await approvals(
        tx,
        ctx,
        inArray(
          aiRequestEvent.stepId,
          active.map((s) => s.id),
        ),
      )
    : [];
  const reviewers = await reviewersFor(tx, ctx);
  return found.map(({ row, by, system: on, team: theirs }): AiRequest => {
    const step = active.find((s) => s.requestId === row.id);
    const isYours = row.requestedBy === ctx.user.id;
    const yourTurn =
      !!step &&
      isTurnOf(
        ctx.user.id,
        reviewers(step, row.requestedBy),
        approved.filter((a) => a.stepId === step.id).map((a) => a.userId),
      );
    return {
      id: row.id,
      title: row.title,
      vendor: row.vendor,
      kind: row.kind,
      system: on,
      team: theirs,
      capability: row.capability,
      riskLevel: row.riskLevel,
      status: row.status,
      stage: step?.name ?? null,
      requestedBy: by ?? GONE,
      isYours,
      waitsForYou: yourTurn || (isYours && row.status === "changes_requested"),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      decidedAt: row.decidedAt?.toISOString() ?? null,
    };
  });
}

export function listAiRequests(ctx: Context): Promise<AiRequest[]> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => views(tx, ctx, await load(tx, ctx)));
}

/** The ones about a system: asked for it, or approved as it. */
export const aiRequestsOn = async (tx: Tx, ctx: Context, systemId: string) =>
  views(
    tx,
    ctx,
    await load(tx, ctx, or(eq(aiRequest.systemId, systemId), eq(aiRequest.resultSystemId, systemId)) as SQL),
  );

/** What waits for this person, oldest first. */
export async function awaitingYou(tx: Tx, ctx: Context): Promise<PersonRef[]> {
  const open = await load(tx, ctx, inArray(aiRequest.status, [...OPEN]));
  return (await views(tx, ctx, open))
    .filter((r) => r.waitsForYou)
    .reverse()
    .map((r) => ({ id: r.id, name: r.title }));
}

const mayChange = (ctx: Context, row: Row) => row.requestedBy === ctx.user.id || ctx.role === "admin";

async function detail(tx: Tx, ctx: Context, id: string): Promise<AiRequestDetail> {
  const found = await load(tx, ctx, eq(aiRequest.id, id));
  const [view] = await views(tx, ctx, found);
  const [first] = found;
  if (!view || !first) throw notFound("Request");
  const { row } = first;
  const steps = await stepsOf(tx, ctx, [id]);
  const approved = await approvals(tx, ctx, eq(aiRequestEvent.requestId, id));
  const reviewers = await reviewersFor(tx, ctx);
  const events = await tx
    .select({ event: aiRequestEvent, by: user.name })
    .from(aiRequestEvent)
    .leftJoin(user, eq(user.id, aiRequestEvent.userId))
    .where(and(eq(aiRequestEvent.organizationId, ctx.organizationId), eq(aiRequestEvent.requestId, id)))
    .orderBy(asc(aiRequestEvent.number));
  const { personalData, confidentialData, writeAccess, autonomous, customerFacing, peopleDecisions } = row;
  const answers = {
    personalData,
    confidentialData,
    writeAccess,
    autonomous,
    customerFacing,
    peopleDecisions,
    trainsOnData: row.trainsOnData,
  };
  const active = row.status === "in_review" ? steps.find((s) => s.status === "active") : undefined;
  return {
    ...view,
    url: row.url,
    businessCase: row.businessCase,
    dataDescription: row.dataDescription,
    expectedUsers: row.expectedUsers,
    estimatedCost: row.estimatedCost,
    answers,
    reasons: assessRisk(answers).reasons,
    conditions: row.conditions,
    result: first.result,
    steps: steps.map((s) => ({
      id: s.id,
      name: s.name,
      rule: s.rule,
      status: s.status,
      reviewers:
        isOpen(row) && (s.status === "active" || s.status === "waiting")
          ? reviewers(s, row.requestedBy).map((r) => r.name)
          : [],
      approvedBy: [...new Set(approved.filter((a) => a.stepId === s.id).map((a) => a.name ?? GONE))],
    })),
    events: events.map(({ event, by }) => ({
      id: event.id,
      type: event.type,
      stage: event.stage,
      by: by ?? GONE,
      comment: event.comment,
      conditions: event.conditions,
      own: event.own,
      at: event.createdAt.toISOString(),
    })),
    canDecide: view.waitsForYou && row.status === "in_review" && !ctx.token,
    youApproved: !!active && approved.some((a) => a.stepId === active.id && a.userId === ctx.user.id),
    canEdit: row.status === "changes_requested" && mayChange(ctx, row) && !ctx.token,
    canWithdraw: isOpen(row) && mayChange(ctx, row) && !ctx.token,
  };
}

export function getAiRequest(ctx: Context, id: string): Promise<AiRequestDetail> {
  requireModule(ctx, "ai");
  return inTenant(ctx, (tx) => detail(tx, ctx, id));
}

/** Holds the row, so two people acting at once take turns and the second one finds out. */
async function lock(tx: Tx, ctx: Context, id: string, version?: number): Promise<Row> {
  const [row] = await tx
    .select()
    .from(aiRequest)
    .where(and(seenAiRequests(ctx), eq(aiRequest.id, id)))
    .for("update");
  if (!row) throw notFound("Request");
  if (version !== undefined && row.version !== version) {
    throw new AppError(409, "This request changed while you had it open. Check what's new, then try again.");
  }
  return row;
}

/** Adds to the request's history. Only for a request that's held, so the numbers follow each other. */
async function record(
  tx: Tx,
  ctx: Context,
  requestId: string,
  event: Partial<Pick<Event, "stepId" | "stage" | "comment" | "conditions" | "own">> & Pick<Event, "type">,
) {
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiRequestEvent)
    .where(and(eq(aiRequestEvent.organizationId, ctx.organizationId), eq(aiRequestEvent.requestId, requestId)));
  if (event.type === "comment" && n >= EVENTS_MAX) {
    throw new AppError(409, "This request has too many comments. Talk it over somewhere else and add what you agree.");
  }
  await tx.insert(aiRequestEvent).values({
    ...event,
    organizationId: ctx.organizationId,
    requestId,
    number: n + 1,
    userId: ctx.user.id,
    createdAt: new Date(),
  });
}

/** A notification for each of them except whoever did it, and an email that's sent once this is saved. */
async function tell(tx: Tx, ctx: Context, userIds: string[], type: News, aiRequestId: string) {
  const others = userIds.filter((id) => id !== ctx.user.id);
  for (const { id } of await notify(tx, ctx.organizationId, others, { type, aiRequestId })) {
    await addJob(tx, {
      organizationId: ctx.organizationId,
      type: AI_REQUEST_EMAIL,
      payload: { notificationId: id },
    });
  }
}

async function tellReviewers(tx: Tx, ctx: Context, row: Row, step: Step) {
  const reviewers = (await reviewersFor(tx, ctx))(step, row.requestedBy);
  await tell(
    tx,
    ctx,
    reviewers.map((r) => r.userId),
    "ai_request_received",
    row.id,
  );
}

const activate = async (tx: Tx, ctx: Context, step: Step) =>
  tx
    .update(aiRequestStep)
    .set({ status: "active", startedAt: new Date() })
    .where(and(eq(aiRequestStep.organizationId, ctx.organizationId), eq(aiRequestStep.id, step.id)));

/** Plans the stages for this level of risk, after the ones that already passed. Returns the first, or null for none. */
async function plan(
  tx: Tx,
  ctx: Context,
  row: Row,
  council: Awaited<ReturnType<typeof holdStages>>,
  passed: Step[],
): Promise<Step | null> {
  const done = new Set(passed.map((s) => s.stageId));
  const left = council.filter((s) => riskAtLeast(row.riskLevel, s.lowestRisk) && !done.has(s.id));
  const after = Math.max(0, ...passed.map((s) => s.position));
  const next = left.map((s) => ({ stageId: s.id as string | null, name: s.name, rule: s.rule }));
  // Also when every stage that's left was skipped after a change, because someone still has to look at it.
  if (!next.length) next.push({ stageId: null, name: ADMINS, rule: "any" });
  const steps = await tx
    .insert(aiRequestStep)
    .values(
      next.map((s, i) => ({
        ...s,
        organizationId: ctx.organizationId,
        requestId: row.id,
        position: after + i + 1,
        ...(i === 0 ? { status: "active" as const, startedAt: new Date() } : {}),
      })),
    )
    .returning();
  return steps.sort((a, b) => a.position - b.position)[0] ?? null;
}

async function checkPlaces(
  tx: Tx,
  ctx: Context,
  { systemId, teamId }: Pick<CreateAiRequestInput, "systemId" | "teamId">,
) {
  if (systemId) {
    const [row] = await tx
      .select({ id: system.id })
      .from(system)
      .where(and(shownSystems(ctx), eq(system.id, systemId)))
      .for("key share");
    if (!row) throw new AppError(400, "Choose a system from the list");
  }
  if (teamId) {
    const [row] = await tx
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, teamId)))
      .for("key share");
    if (!row) throw new AppError(400, "Choose a team from the list");
  }
}

const check = (input: CreateAiRequestInput) =>
  refuseSecrets(
    input.title,
    input.vendor,
    input.url,
    input.capability,
    input.businessCase,
    input.dataDescription,
    input.estimatedCost,
  );
/** What the activity log keeps. Everything people typed only shows as changed. */
const facts = ({ id, organizationId, status, conditions, resultSystemId, decidedAt, version, ...rest }: Row) => {
  const { createdAt, updatedAt, requestedBy, ...kept } = rest;
  return kept;
};
const WRITTEN = ["title", "vendor", "url", "capability", "businessCase", "dataDescription", "estimatedCost"];

export function createAiRequest(ctx: Context, input: CreateAiRequestInput): Promise<AiRequestDetail> {
  requireModule(ctx, "ai");
  check(input);
  return inTenant(ctx, async (tx) => {
    await checkPlaces(tx, ctx, input);
    const council = await holdStages(tx, ctx, "share");
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(aiRequest)
      .where(
        and(
          eq(aiRequest.organizationId, ctx.organizationId),
          eq(aiRequest.requestedBy, ctx.user.id),
          inArray(aiRequest.status, [...OPEN]),
        ),
      );
    if (n >= OPEN_MAX) throw new AppError(409, `You have ${OPEN_MAX} requests waiting. Wait for some answers first.`);
    const [row] = await tx
      .insert(aiRequest)
      .values({
        ...input,
        organizationId: ctx.organizationId,
        requestedBy: ctx.user.id,
        riskLevel: assessRisk(input).level,
      })
      .returning();
    if (!row) throw new Error("The request was not created");
    const step = await plan(tx, ctx, row, council, []);
    await record(tx, ctx, row.id, { type: "submitted" });
    await audit(tx, ctx, {
      action: "ai_request.submitted",
      entity: { type: "ai_request", id: row.id },
      after: { kind: row.kind, riskLevel: row.riskLevel, systemId: row.systemId, teamId: row.teamId },
    });
    if (step) await tellReviewers(tx, ctx, row, step);
    return detail(tx, ctx, row.id);
  });
}

/** Sends it again after changes. Stages that passed stay passed, and the rest are planned for the new level of risk. */
export function updateAiRequest(ctx: Context, id: string, input: UpdateAiRequestInput): Promise<AiRequestDetail> {
  requireModule(ctx, "ai");
  const { version, ...fields } = input;
  check(fields);
  if (ctx.token) throw new AppError(403, "A token can't change a request. Do it in Palouse.");
  return inTenant(ctx, async (tx) => {
    await checkPlaces(tx, ctx, fields);
    const council = await holdStages(tx, ctx, "share");
    const current = await lock(tx, ctx, id, version);
    if (!mayChange(ctx, current)) throw new AppError(403, "Only the person who asked and admins can change this");
    if (current.status !== "changes_requested") {
      throw new AppError(409, "You can change a request once the council asks for changes");
    }
    const [row] = await tx
      .update(aiRequest)
      .set({
        ...fields,
        riskLevel: assessRisk(fields).level,
        status: "in_review",
        version: current.version + 1,
        updatedAt: new Date(),
      })
      .where(one(ctx, id))
      .returning();
    if (!row) throw notFound("Request");
    await tx
      .delete(aiRequestStep)
      .where(
        and(
          eq(aiRequestStep.organizationId, ctx.organizationId),
          eq(aiRequestStep.requestId, id),
          ne(aiRequestStep.status, "approved"),
        ),
      );
    const step = await plan(tx, ctx, row, council, await stepsOf(tx, ctx, [id]));
    await record(tx, ctx, id, { type: "resubmitted" });
    await audit(tx, ctx, {
      action: "ai_request.resubmitted",
      entity: { type: "ai_request", id },
      ...changesTo(facts(current), facts(row), WRITTEN),
    });
    if (step) await tellReviewers(tx, ctx, row, step);
    return detail(tx, ctx, id);
  });
}

export function withdrawAiRequest(ctx: Context, id: string, version: number): Promise<AiRequestDetail> {
  requireModule(ctx, "ai");
  if (ctx.token) throw new AppError(403, "A token can't withdraw a request. Do it in Palouse.");
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id, version);
    if (!mayChange(ctx, row)) throw new AppError(403, "Only the person who asked and admins can withdraw this");
    if (!isOpen(row)) throw new AppError(409, "This request is already closed");
    await tx
      .update(aiRequestStep)
      .set({ status: "waiting", startedAt: null })
      .where(
        and(
          eq(aiRequestStep.organizationId, ctx.organizationId),
          eq(aiRequestStep.requestId, id),
          eq(aiRequestStep.status, "active"),
        ),
      );
    await close(tx, ctx, row, { status: "withdrawn" });
    await record(tx, ctx, id, { type: "withdrawn" });
    await audit(tx, ctx, { action: "ai_request.withdrawn", entity: { type: "ai_request", id } });
    return detail(tx, ctx, id);
  });
}

const close = (tx: Tx, ctx: Context, row: Row, change: Partial<Row> & Pick<Row, "status">) =>
  tx
    .update(aiRequest)
    .set({ ...change, version: row.version + 1, decidedAt: new Date(), updatedAt: new Date() })
    .where(one(ctx, row.id));

/** Anyone can add one, also after the decision. */
export function commentOnAiRequest(ctx: Context, id: string, comment: string): Promise<AiRequestDetail> {
  requireModule(ctx, "ai");
  refuseSecrets(comment);
  if (ctx.token) throw new AppError(403, "A token can't comment. Do it in Palouse.");
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id);
    await record(tx, ctx, id, { type: "comment", comment });
    await audit(tx, ctx, { action: "ai_request.commented", entity: { type: "ai_request", id } });
    await tell(tx, ctx, [row.requestedBy], "ai_request_comment", id);
    return detail(tx, ctx, id);
  });
}

/** Lists what was approved. The people deciding aren't always admins, so this adds the vendor and system for them. */
async function addTool(tx: Tx, ctx: Context, row: Row, conditions: string): Promise<PersonRef> {
  // The systems are held already.
  const here = await tx.select().from(system).where(eq(system.organizationId, ctx.organizationId));
  let tool: PersonRef | null | undefined = row.systemId
    ? here.find((s) => s.id === row.systemId)
    : here.find((s) => s.nameKey === systemKey(row.title));
  if (!tool) {
    if (row.kind !== "new_tool") {
      throw new AppError(409, "The system this runs in was deleted. Ask for changes, so they can choose another one.");
    }
    const { vendorName } = await vendorNamed(tx, ctx, row.vendor, { mayAdd: true });
    tool = await addSystem(tx, ctx, {
      name: row.title,
      vendorName,
      url: row.url,
      category: "AI",
      description: row.capability,
      lifecycle: "pilot",
    });
    if (!tool) throw new AppError(409, "Someone just changed the list of systems. Try again.");
  }
  const place = { organizationId: ctx.organizationId, systemId: tool.id };
  const now = new Date();
  const due = new Date(now);
  due.setUTCFullYear(due.getUTCFullYear() + 1);
  const reviewDue = due.toISOString().slice(0, 10);
  const [profile] = await tx
    .select()
    .from(aiProfile)
    .where(and(eq(aiProfile.organizationId, ctx.organizationId), eq(aiProfile.systemId, tool.id)));
  const higher = (a: RiskLevel, b: RiskLevel) => (RISK_LEVELS.indexOf(a) >= RISK_LEVELS.indexOf(b) ? a : b);
  const next = {
    riskLevel: profile ? higher(profile.riskLevel, row.riskLevel) : row.riskLevel,
    approvedAt: now,
    reviewDue: profile?.reviewDue ?? reviewDue,
    expectedUsers: profile?.expectedUsers ?? row.expectedUsers,
  };
  await tx
    .insert(aiProfile)
    .values({ ...place, ...next })
    .onConflictDoUpdate({ target: [aiProfile.organizationId, aiProfile.systemId], set: next });
  const ruling = conditions ? "restricted" : "approved";
  const [capability] = await tx
    .insert(aiCapability)
    .values({ ...place, name: row.capability, ruling, notes: conditions, requestId: row.id })
    .returning({ id: aiCapability.id });
  await audit(tx, ctx, {
    action: "ai_tool.approved",
    entity: { type: "system", id: tool.id, name: tool.name },
    after: {
      requestId: row.id,
      capabilityId: capability?.id,
      ruling,
      riskLevel: next.riskLevel,
      reviewDue: next.reviewDue,
    },
  });
  return { id: tool.id, name: tool.name };
}

const NEWS = { reject: "ai_request_rejected", request_changes: "ai_request_changes" } as const;

/** Only for the people whose turn it is. Being an admin or a reviewer doesn't give anyone a place in a stage. */
export function decideAiRequest(ctx: Context, id: string, input: DecideAiRequestInput): Promise<AiRequestDetail> {
  requireModule(ctx, "ai");
  if (ctx.token) throw new AppError(403, "A token can't decide on a request. Do it in Palouse.");
  refuseSecrets(input.comment, input.decision === "approve" ? input.conditions : "");
  return inTenant(ctx, async (tx) => {
    // Before the request, in the order that combining systems holds them, because the last approval adds one.
    if (input.decision === "approve") await holdSystems(tx, ctx);
    const row = await lock(tx, ctx, id, input.version);
    if (row.status !== "in_review") throw new AppError(409, "This request isn't waiting for a decision");
    const steps = await stepsOf(tx, ctx, [id]);
    const step = steps.find((s) => s.status === "active");
    if (!step) throw new Error("A request in review has no active stage");
    const reviewers = (await reviewersFor(tx, ctx))(step, row.requestedBy);
    if (!reviewers.some((r) => r.userId === ctx.user.id)) {
      throw new AppError(403, `Only the people in this stage can decide: ${step.name}`);
    }
    const given = (await approvals(tx, ctx, eq(aiRequestEvent.stepId, step.id))).map((a) => a.userId);
    if (!isTurnOf(ctx.user.id, reviewers, given)) throw new AppError(409, "You already approved this stage");

    const own = row.requestedBy === ctx.user.id;
    const at = { stepId: step.id, stage: step.name, own };
    const entity = { type: "ai_request" as const, id };
    const logged = { stageId: step.stageId, ...(own ? { ownRequest: true } : {}) };
    const mine = and(eq(aiRequestStep.organizationId, ctx.organizationId), eq(aiRequestStep.id, step.id));
    if (input.decision !== "approve") {
      const rejected = input.decision === "reject";
      const type = rejected ? "rejected" : "changes_requested";
      await record(tx, ctx, id, { ...at, type, comment: input.comment });
      if (rejected) {
        await tx.update(aiRequestStep).set({ status: "rejected", finishedAt: new Date() }).where(mine);
        await close(tx, ctx, row, { status: "rejected" });
      } else {
        await tx
          .update(aiRequest)
          .set({ status: "changes_requested", version: row.version + 1, updatedAt: new Date() })
          .where(one(ctx, id));
      }
      await audit(tx, ctx, { action: `ai_request.${type}`, entity, after: logged });
      await tell(tx, ctx, [row.requestedBy], NEWS[input.decision], id);
      return detail(tx, ctx, id);
    }

    await record(tx, ctx, id, { ...at, type: "approved", comment: input.comment, conditions: input.conditions });
    await audit(tx, ctx, {
      action: "ai_request.stage_approved",
      entity,
      after: { ...logged, ...(input.conditions ? { conditions: true } : {}) },
    });
    const bump = { version: row.version + 1, updatedAt: new Date() };
    const all = [...given, ctx.user.id];
    if (step.rule === "all" && !reviewers.every((r) => all.includes(r.userId))) {
      await tx.update(aiRequest).set(bump).where(one(ctx, id));
      return detail(tx, ctx, id);
    }
    await tx.update(aiRequestStep).set({ status: "approved", finishedAt: new Date() }).where(mine);
    const next = steps.find((s) => s.status === "waiting");
    if (next) {
      await activate(tx, ctx, next);
      await tx.update(aiRequest).set(bump).where(one(ctx, id));
      await tellReviewers(tx, ctx, row, next);
      return detail(tx, ctx, id);
    }
    const said = await tx
      .select({ conditions: aiRequestEvent.conditions })
      .from(aiRequestEvent)
      .where(
        and(
          eq(aiRequestEvent.organizationId, ctx.organizationId),
          eq(aiRequestEvent.requestId, id),
          eq(aiRequestEvent.type, "approved"),
          // An approval that a change undid no longer has a stage, and its conditions went with it.
          inArray(
            aiRequestEvent.stepId,
            steps.map((s) => s.id),
          ),
        ),
      )
      .orderBy(asc(aiRequestEvent.number));
    const conditions = [...new Set(said.map((s) => s.conditions).filter(Boolean))].join("\n");
    const tool = await addTool(tx, ctx, row, conditions);
    await close(tx, ctx, row, { status: "approved", conditions, resultSystemId: tool.id });
    await audit(tx, ctx, { action: "ai_request.approved", entity, after: { resultSystemId: tool.id } });
    await tell(tx, ctx, [row.requestedBy], "ai_request_approved", id);
    return detail(tx, ctx, id);
  });
}

export type AiRequestEmail = {
  to: string;
  type: News;
  organization: string;
  /** The page to open, after Palouse's own address. */
  path: string;
};
const STILL: Partial<Record<News, Row["status"]>> = {
  ai_request_changes: "changes_requested",
  ai_request_approved: "approved",
  ai_request_rejected: "rejected",
};
/** What to email about a notification, or null if there's no longer a reason to. Checked when the email goes out. */
export const aiRequestEmail = (db: Db, organizationId: string, id: string): Promise<AiRequestEmail | null> =>
  withScope(db, { organizationId }, async (tx) => {
    const [found] = await tx
      .select({
        news: notification,
        user: { id: user.id, name: user.name, email: user.email },
        role: member.role,
        org: { name: organization.name, slug: organization.slug },
        modules: organizationSettings.modules,
      })
      .from(notification)
      .innerJoin(
        member,
        and(eq(member.organizationId, notification.organizationId), eq(member.userId, notification.userId)),
      )
      .innerJoin(user, eq(user.id, notification.userId))
      .innerJoin(organization, eq(organization.id, notification.organizationId))
      .leftJoin(organizationSettings, eq(organizationSettings.organizationId, notification.organizationId))
      .where(and(eq(notification.organizationId, organizationId), eq(notification.id, id)));
    if (!found?.news.aiRequestId) return null;
    const { news } = found;
    const type = news.type as News;
    const ctx: Context = { db, organizationId, user: found.user, role: found.role, modules: found.modules ?? [] };
    const [request] = await views(tx, ctx, await load(tx, ctx, eq(aiRequest.id, news.aiRequestId ?? "")));
    if (!request) return null;
    const still = type === "ai_request_received" ? "in_review" : STILL[type];
    if (still && request.status !== still) return null;
    if (type === "ai_request_received" && !request.waitsForYou) return null;
    return {
      to: found.user.email,
      type,
      organization: found.org.name,
      path: `/${found.org.slug}/requests/ai/${request.id}`,
    };
  });
