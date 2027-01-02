import { schema, type Tx } from "@palouse/db";
import { DEFAULT_REVIEW_DAYS, REVIEW_NOTICE_DAYS, type ReviewDays, type RiskTier } from "@palouse/schemas";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { addJob } from "./jobs.ts";
import { notify } from "./notifications.ts";

const { app, member, notification, organizationSettings, person } = schema;
type Job = { organizationId: string | null; payload: Record<string, string> };

/** Asks whether an app is still needed, when it's time to. */
export const APP_REVIEW = "app_review";
const DAY = 86_400_000;
/** When someone is asked, in days from the date: two weeks before, on the day, and a week later. */
const STEPS = [
  { days: -REVIEW_NOTICE_DAYS, type: "app_review_soon" },
  { days: 0, type: "app_review_due" },
  { days: 7, type: "app_review_late" },
] as const;
const ASKS = STEPS.map((s) => s.type);

export async function reviewDays(tx: Tx, organizationId: string): Promise<ReviewDays> {
  const [row] = await tx
    .select({ days: organizationSettings.reviewDays })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, organizationId));
  return row?.days ?? DEFAULT_REVIEW_DAYS;
}
export const dueIn = (days: number, from = new Date()) => new Date(from.getTime() + days * DAY);

type Planned = Pick<typeof app.$inferSelect, "id" | "organizationId" | "reviewDueAt" | "reviewTold">;
/** Plans the next ask. Each date and step has one plan at most, however often this is called. */
export function planReview(tx: Tx, { id, organizationId, reviewDueAt, reviewTold }: Planned) {
  const next = STEPS[reviewTold];
  if (!next) return Promise.resolve(false);
  return addJob(tx, {
    organizationId,
    type: APP_REVIEW,
    payload: { appId: id },
    runAt: dueIn(next.days, reviewDueAt),
    key: `${APP_REVIEW}:${id}:${reviewDueAt.toISOString()}:${reviewTold}`,
  });
}

/** Someone answered, so nobody else has to. */
export const clearAsks = (tx: Tx, organizationId: string, appId: string) =>
  tx
    .update(notification)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notification.organizationId, organizationId),
        eq(notification.appId, appId),
        inArray(notification.type, ASKS),
        isNull(notification.readAt),
      ),
    );

/** Starts a new period, or moves the date. Whatever was asked about the old date doesn't count anymore. */
export async function setReviewDate(
  tx: Tx,
  at: { organizationId: string; appId: string },
  due: Date,
  more: { reviewedAt?: Date } = {},
) {
  await clearAsks(tx, at.organizationId, at.appId);
  const [row] = await tx
    .update(app)
    .set({ ...more, reviewDueAt: due, reviewTold: 0 })
    .where(and(eq(app.organizationId, at.organizationId), eq(app.id, at.appId)))
    .returning();
  if (row) await planReview(tx, row);
}

/**
 * The date after the tier or the number of days changed. It counts from the last answer. People still get their two
 * weeks' notice, and a date that's closer than that, or over, never moves further away by this.
 */
export function movedDate(
  row: Pick<typeof app.$inferSelect, "reviewDueAt" | "reviewedAt" | "createdAt">,
  days: number,
  now = new Date(),
): Date {
  const wanted = dueIn(days, row.reviewedAt ?? row.createdAt);
  const soonest = new Date(Math.min(row.reviewDueAt.getTime(), dueIn(REVIEW_NOTICE_DAYS, now).getTime()));
  return wanted > soonest ? wanted : soonest;
}

/** After an admin changed how often owners are asked. */
export async function moveReviews(tx: Tx, organizationId: string, before: ReviewDays, after: ReviewDays) {
  const tiers = (Object.keys(after) as RiskTier[]).filter((t) => after[t] !== before[t]);
  if (!tiers.length) return;
  const rows = await tx
    .select()
    .from(app)
    .where(and(eq(app.organizationId, organizationId), isNull(app.retiredAt), inArray(app.riskTier, tiers)))
    .for("update");
  for (const row of rows) {
    const due = movedDate(row, after[row.riskTier]);
    if (due.getTime() !== row.reviewDueAt.getTime()) await setReviewDate(tx, { organizationId, appId: row.id }, due);
  }
}

/**
 * Tells whoever can answer: the owner, and all admins when that isn't enough. That's from the start when nobody who can
 * sign in owns the app, and otherwise once the owner hasn't answered for a week.
 */
async function ask(tx: Tx, row: typeof app.$inferSelect, told: number) {
  const step = STEPS[told - 1];
  if (!step) return;
  const { organizationId, id: appId, ownerId } = row;
  const [owner] = ownerId
    ? await tx
        .select({ userId: person.userId, leftAt: person.leftAt })
        .from(person)
        .where(and(eq(person.organizationId, organizationId), eq(person.id, ownerId)))
    : [];
  const admins = await tx
    .select({ id: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, "admin")));
  const because = !owner
    ? "no_owner"
    : owner.leftAt
      ? "owner_left"
      : !owner.userId
        ? "no_account"
        : step.type === "app_review_late"
          ? "no_answer"
          : null;
  const others = because ? admins.map((a) => a.id).filter((id) => id !== owner?.userId) : [];
  await notify(tx, organizationId, [owner?.userId], { type: step.type, appId });
  await notify(tx, organizationId, others, { type: step.type, appId, detail: because });
}

/** What the job does. After a stop it may be late, and then only the newest step is told. */
export async function askAboutApp(tx: Tx, { organizationId, payload }: Job, now = new Date()) {
  if (!organizationId) return;
  const mine = and(eq(app.organizationId, organizationId), eq(app.id, payload.appId ?? ""));
  const [row] = await tx.select().from(app).where(mine).for("update");
  // One that comes back gets a new date, and a plan with it.
  if (!row || row.retiredAt) return;
  const passed = STEPS.filter((s) => dueIn(s.days, row.reviewDueAt) <= now).length;
  // The date moved since this was planned, and that made a plan of its own.
  if (passed <= row.reviewTold) return;
  await clearAsks(tx, organizationId, row.id);
  await tx.update(app).set({ reviewTold: passed }).where(mine);
  await ask(tx, row, passed);
  await planReview(tx, { ...row, reviewTold: passed });
}

/** Tells whoever was just made the owner, unless they did it themselves. An open question goes to them too. */
export async function tellOwner(
  tx: Tx,
  ctx: { organizationId: string; user: { id: string } },
  appId: string,
  ownerId: string | null,
) {
  const { organizationId } = ctx;
  const mine = and(eq(app.organizationId, organizationId), eq(app.id, appId));
  const [row] = await tx.select().from(app).where(mine);
  const [owner] = ownerId
    ? await tx
        .select({ userId: person.userId })
        .from(person)
        .where(and(eq(person.organizationId, organizationId), eq(person.id, ownerId)))
    : [];
  if (row?.reviewTold && !row.retiredAt) {
    await clearAsks(tx, organizationId, appId);
    let told = row.reviewTold;
    // A new owner gets a week to answer before admins hear that they didn't.
    if (owner?.userId && told === STEPS.length) {
      told -= 1;
      await tx.update(app).set({ reviewTold: told }).where(mine);
      const now = new Date();
      await addJob(tx, {
        organizationId,
        type: APP_REVIEW,
        payload: { appId },
        runAt: dueIn(7, now),
        key: `${APP_REVIEW}:${appId}:${now.toISOString()}:new`,
      });
    }
    await ask(tx, row, told);
  }
  if (owner?.userId !== ctx.user.id) {
    await notify(tx, organizationId, [owner?.userId], { type: "app_assigned", appId });
  }
}
