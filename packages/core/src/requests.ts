import { schema, type Tx } from "@palouse/db";
import type {
  AnswerRequestInput,
  AppRequest,
  AppRequestDetail,
  AppRequestInput,
  CreateAppInput,
  DecideRequestInput,
  UpdateRequestInput,
} from "@palouse/schemas";
import { RISK_TIERS } from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { audit, diff } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { refuseSecrets } from "./secrets.ts";

const { app, appRequest, appRequestEvent, member, person, user } = schema;
type Row = typeof appRequest.$inferSelect;
type EventType = (typeof appRequestEvent.$inferSelect)["type"];
const LIST = 500;
/** For each person, so nobody can bury the reviewers. */
const OPEN_MAX = 50;
const GONE = "Someone who left";

/** Members see only what they asked for. Reviewers and admins see everything. */
export const visible = (ctx: Context, id?: string) =>
  and(
    eq(appRequest.organizationId, ctx.organizationId),
    ctx.role === "member" ? eq(appRequest.requestedBy, ctx.user.id) : undefined,
    id ? eq(appRequest.id, id) : undefined,
  );

const load = (tx: Tx, ctx: Context, id?: string) =>
  tx
    .select({
      row: appRequest,
      by: user.name,
      owner: { id: person.id, name: person.name },
      app: { id: app.id, name: app.name },
    })
    .from(appRequest)
    .leftJoin(user, eq(user.id, appRequest.requestedBy))
    .leftJoin(person, and(eq(person.organizationId, appRequest.organizationId), eq(person.id, appRequest.ownerId)))
    .leftJoin(app, and(eq(app.organizationId, appRequest.organizationId), eq(app.id, appRequest.appId)))
    .where(visible(ctx, id))
    .orderBy(desc(appRequest.updatedAt), desc(appRequest.id))
    .limit(LIST);

const view = (ctx: Context, { row, by, owner, app: made }: Awaited<ReturnType<typeof load>>[number]): AppRequest => ({
  id: row.id,
  name: row.name,
  purpose: row.purpose,
  audience: row.audience,
  owner,
  systems: row.systems,
  ticketUrl: row.ticketUrl,
  status: row.status,
  riskTier: row.riskTier,
  requestedBy: by ?? GONE,
  isYours: row.requestedBy === ctx.user.id,
  app: made,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const listRequests = (ctx: Context): Promise<AppRequest[]> =>
  inTenant(ctx, async (tx) => (await load(tx, ctx)).map((r) => view(ctx, r)));

async function detail(tx: Tx, ctx: Context, id: string): Promise<AppRequestDetail> {
  const [found] = await load(tx, ctx, id);
  if (!found) throw notFound("Request");
  const events = await tx
    .select({ event: appRequestEvent, by: user.name })
    .from(appRequestEvent)
    .leftJoin(user, eq(user.id, appRequestEvent.userId))
    .where(and(eq(appRequestEvent.organizationId, ctx.organizationId), eq(appRequestEvent.requestId, id)))
    .orderBy(asc(appRequestEvent.version));
  return {
    ...view(ctx, found),
    events: events.map(({ event, by }) => ({
      id: event.id,
      type: event.type,
      by: by ?? GONE,
      note: event.note,
      riskTier: event.riskTier,
      own: event.own,
      at: event.createdAt.toISOString(),
    })),
  };
}

export const getRequest = (ctx: Context, id: string) => inTenant(ctx, (tx) => detail(tx, ctx, id));

/** Holds the row, so two people acting at once take turns and the second one finds out. */
async function lock(tx: Tx, ctx: Context, id: string, version: number) {
  const [row] = await tx.select().from(appRequest).where(visible(ctx, id)).for("update");
  if (!row) throw notFound("Request");
  if (row.version !== version) {
    throw new AppError(409, "This request changed while you had it open. Check what's new, then try again.");
  }
  return row;
}

/** Saves the change, its place in the request's history and the entry in the activity log. */
async function move(
  tx: Tx,
  ctx: Context,
  row: Row,
  change: Partial<typeof appRequest.$inferInsert>,
  event: { type: EventType; note?: string; own?: boolean; before?: Record<string, unknown>; after?: object },
) {
  const version = row.version + 1;
  const here = and(eq(appRequest.organizationId, ctx.organizationId), eq(appRequest.id, row.id));
  await tx
    .update(appRequest)
    .set({ ...change, version, updatedAt: new Date() })
    .where(here);
  await tx.insert(appRequestEvent).values({
    organizationId: ctx.organizationId,
    requestId: row.id,
    version,
    type: event.type,
    userId: ctx.user.id,
    note: event.note ?? "",
    riskTier: change.riskTier ?? null,
    own: event.own ?? false,
  });
  // What people wrote stays out, because an entry can't be changed later. It's in the request's own history.
  await audit(tx, ctx, {
    action: `request.${event.type}`,
    entity: { type: "request", id: row.id, name: change.name ?? row.name },
    ...(event.before ? { before: event.before } : {}),
    ...(event.after ? { after: { ...event.after } } : {}),
  });
}

async function tellDeciders(tx: Tx, ctx: Context, requestId: string, type: "request_received" | "request_answered") {
  const deciders = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, ctx.organizationId), inArray(member.role, ["admin", "reviewer"])));
  const others = deciders.map((d) => d.userId).filter((id) => id !== ctx.user.id);
  await notify(tx, ctx.organizationId, others, { type, requestId });
}

async function checkOwner(tx: Tx, ctx: Context, ownerId: string | null) {
  if (!ownerId) return;
  const [row] = await tx
    .select({ id: person.id })
    .from(person)
    .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, ownerId)));
  if (!row) throw new AppError(400, "Choose an owner from the list");
}

/** What the activity log keeps about a request. */
const facts = (r: Pick<Row, "name" | "ownerId" | "systems" | "ticketUrl">) => ({
  name: r.name,
  ownerId: r.ownerId,
  systems: r.systems,
  ticketUrl: r.ticketUrl,
});

export function createRequest(ctx: Context, input: AppRequestInput): Promise<AppRequestDetail> {
  refuseSecrets(input.name, input.purpose, input.audience, input.ticketUrl);
  return inTenant(ctx, async (tx) => {
    await checkOwner(tx, ctx, input.ownerId);
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(appRequest)
      .where(
        and(
          eq(appRequest.organizationId, ctx.organizationId),
          eq(appRequest.requestedBy, ctx.user.id),
          inArray(appRequest.status, ["waiting", "asked"]),
        ),
      );
    if (n >= OPEN_MAX) throw new AppError(409, `You have ${OPEN_MAX} requests waiting. Wait for some answers first.`);
    const [row] = await tx
      .insert(appRequest)
      .values({ ...input, organizationId: ctx.organizationId, status: "waiting", requestedBy: ctx.user.id })
      .returning();
    if (!row) throw new Error("The request was not created");
    await move(tx, ctx, row, {}, { type: "requested", after: facts(row) });
    await tellDeciders(tx, ctx, row.id, "request_received");
    return detail(tx, ctx, row.id);
  });
}

/** Only the person who asked can change what they asked for. That sends it again if it was already answered. */
export function updateRequest(ctx: Context, id: string, input: UpdateRequestInput): Promise<AppRequestDetail> {
  const { version, ...fields } = input;
  refuseSecrets(fields.name, fields.purpose, fields.audience, fields.ticketUrl);
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id, version);
    if (row.requestedBy !== ctx.user.id) throw new AppError(403, "Only the person who asked can change this");
    if (row.status === "accepted") throw new AppError(409, "This was accepted, so it can't be changed anymore.");
    await checkOwner(tx, ctx, fields.ownerId);
    const words = (r: typeof fields) => ({ purpose: r.purpose, audience: r.audience });
    const change = diff(facts(row), facts(fields));
    // An unchanged request that was declined can still be sent again.
    if (!change && !diff(words(row), words(fields)) && row.status === "waiting") return detail(tx, ctx, id);
    await move(tx, ctx, row, { ...fields, status: "waiting" }, { type: "changed", ...change });
    await tellDeciders(tx, ctx, id, row.status === "asked" ? "request_answered" : "request_received");
    return detail(tx, ctx, id);
  });
}

export function answerRequest(ctx: Context, id: string, input: AnswerRequestInput): Promise<AppRequestDetail> {
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id, input.version);
    if (row.requestedBy !== ctx.user.id) throw new AppError(403, "Only the person who asked can answer this");
    if (row.status !== "asked") throw new AppError(409, "There's no question to answer");
    await move(tx, ctx, row, { status: "waiting" }, { type: "answered", note: input.note });
    await tellDeciders(tx, ctx, id, "request_answered");
    return detail(tx, ctx, id);
  });
}

const DECISIONS = {
  accept: { type: "accepted", news: "request_accepted" },
  ask: { type: "asked", news: "request_asked" },
  decline: { type: "declined", news: "request_declined" },
} as const;

/** Says whether an idea is fine to build. It never approves a release. */
export function decideRequest(ctx: Context, id: string, input: DecideRequestInput): Promise<AppRequestDetail> {
  requireRole(ctx, "admin", "reviewer");
  if (ctx.token) throw new AppError(403, "A token can't decide on a request. Do it in Palouse.");
  refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id, input.version);
    // Until there's an app, a decision can still be changed.
    if (row.appId) throw new AppError(409, "An app was already added for this request");
    const own = row.requestedBy === ctx.user.id;
    if (own && input.decision === "ask") throw new AppError(409, "This is your own request. Accept or decline it.");
    const { type, news } = DECISIONS[input.decision];
    const riskTier = input.decision === "accept" ? input.riskTier : null;
    await move(
      tx,
      ctx,
      row,
      { status: type, riskTier },
      {
        type,
        note: input.note,
        own,
        after: { ...(riskTier ? { riskTier } : {}), ...(own ? { ownRequest: true } : {}) },
      },
    );
    if (!own) await notify(tx, ctx.organizationId, [row.requestedBy], { type: news, requestId: id });
    return detail(tx, ctx, id);
  });
}

/** Ties a new app to the request it came from. Runs in the transaction that adds the app. */
export async function linkRequest(tx: Tx, ctx: Context, appId: string, input: CreateAppInput) {
  if (!input.requestId) return;
  const [row] = await tx.select().from(appRequest).where(visible(ctx, input.requestId)).for("update");
  if (row?.status !== "accepted" || !row.riskTier) throw new AppError(400, "That request hasn't been accepted");
  if (row.appId) throw new AppError(409, "An app was already added for this request");
  if ((ctx.role === "member" || ctx.token) && RISK_TIERS.indexOf(input.riskTier) < RISK_TIERS.indexOf(row.riskTier)) {
    throw new AppError(403, "This was accepted with a higher risk tier. Ask a reviewer or an admin to lower it.");
  }
  await move(tx, ctx, row, { appId }, { type: "added" });
}
