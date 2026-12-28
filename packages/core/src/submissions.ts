import { type Db, schema, type Tx, withScope } from "@palouse/db";
import { moduleOn, type ReviewInput, type ReviewStatus, type Submission } from "@palouse/schemas";
import { and, asc, count, eq, inArray, isNotNull } from "drizzle-orm";
import { type Context, inTenant, requireModule } from "./context.ts";
import { AppError } from "./errors.ts";
import { addJob } from "./jobs.ts";
import { notify } from "./notifications.ts";
import { reviewerFor, seenArtifacts, seenUseCases, systemLinks } from "./submission-access.ts";

const { artifact, member, notification, organization, organizationSettings, person, systemOwner, useCase, user } =
  schema;
/** For each person, so nobody can bury the owners. */
const WAITING_MAX = 50;
export const GONE = "Someone who left";
/** The kind of job that emails someone about one of their notifications. */
export const SUBMISSION_EMAIL = "submission_email";

type About = { useCaseId: string } | { artifactId: string };
type SubmissionNews = "submission_received" | "submission_approved" | "submission_declined";

/** What an owner or an admin sends in is approved already, unless a token did it. */
export const startingStatus = (ctx: Context, reviewer: boolean): ReviewStatus =>
  reviewer && !ctx.token ? "approved" : "pending";

export async function checkRoom(tx: Tx, ctx: Context) {
  let waiting = 0;
  for (const table of [useCase, artifact]) {
    const [row] = await tx
      .select({ n: count() })
      .from(table)
      .where(
        and(
          eq(table.organizationId, ctx.organizationId),
          eq(table.submittedBy, ctx.user.id),
          eq(table.reviewStatus, "pending"),
        ),
      );
    waiting += row?.n ?? 0;
  }
  if (waiting >= WAITING_MAX) {
    throw new AppError(409, `You have ${WAITING_MAX} things waiting for review. Wait for some answers first.`);
  }
}

/** The owners of these systems who can sign in, or the admins if there are none. */
export async function reviewersOf(tx: Tx, ctx: Context, systemIds: string[]): Promise<string[]> {
  const owners = await tx
    .selectDistinct({ userId: person.userId })
    .from(systemOwner)
    .innerJoin(person, and(eq(person.organizationId, systemOwner.organizationId), eq(person.id, systemOwner.personId)))
    .where(
      and(
        eq(systemOwner.organizationId, ctx.organizationId),
        inArray(systemOwner.systemId, systemIds),
        isNotNull(person.userId),
      ),
    );
  if (owners.length) return owners.flatMap((o) => o.userId ?? []);
  const admins = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, ctx.organizationId), eq(member.role, "admin")));
  return admins.map((a) => a.userId);
}

/** A notification for each of them, and an email that's sent once this is saved. */
export async function tell(tx: Tx, ctx: Context, userIds: string[], type: SubmissionNews, about: About) {
  for (const { id } of await notify(tx, ctx.organizationId, userIds, { type, ...about })) {
    await addJob(tx, {
      organizationId: ctx.organizationId,
      type: SUBMISSION_EMAIL,
      payload: { notificationId: id },
    });
  }
}

export type SubmissionEmail = {
  to: string;
  type: SubmissionNews;
  what: "use case" | "artifact";
  organization: string;
  /** The page to open, after Palouse's own address. */
  path: string;
};
/**
 * What to email about a notification, or null if there's no longer a reason to. It's checked when the email goes out,
 * because by then they may have left, someone else may have answered, or the record may be gone.
 */
export const submissionEmail = (db: Db, organizationId: string, id: string): Promise<SubmissionEmail | null> =>
  withScope(db, { organizationId }, async (tx) => {
    const [row] = await tx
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
    if (!row) return null;
    const { news } = row;
    const ctx: Context = { db, organizationId, user: row.user, role: row.role, modules: row.modules ?? [] };
    const [found] = news.useCaseId
      ? await tx
          .select({ status: useCase.reviewStatus })
          .from(useCase)
          .where(and(seenUseCases(ctx), eq(useCase.id, news.useCaseId)))
      : await tx
          .select({ status: artifact.reviewStatus, systemId: artifact.systemId })
          .from(artifact)
          .where(and(seenArtifacts(tx, ctx), eq(artifact.id, news.artifactId ?? id)));
    if (!found) return null;
    if (news.type === "submission_received") {
      const on = news.useCaseId
        ? await systemLinks(tx, ctx, news.useCaseId)
        : [{ id: "systemId" in found ? String(found.systemId) : "" }];
      if (found.status !== "pending" || !(await reviewerFor(tx, ctx))(on)) return null;
    } else if (news.type !== `submission_${found.status}`) return null;
    const page = news.useCaseId ? `use-cases/${news.useCaseId}` : `artifacts/${news.artifactId}`;
    return {
      to: row.user.email,
      type: news.type as SubmissionNews,
      what: news.useCaseId ? "use case" : "artifact",
      organization: row.org.name,
      path: `/${row.org.slug}/${page}`,
    };
  });

/** What a decision changes, once it's clear that this person can make it. Only for a row that's held. */
export function decide(
  ctx: Context,
  row: { reviewStatus: ReviewStatus; version: number },
  reviewer: boolean,
  input: ReviewInput,
) {
  if (ctx.token) throw new AppError(403, "A token can't approve or decline. Do it in Palouse.");
  if (!reviewer) throw new AppError(403, "Only admins and the system's owners can review this");
  if (row.reviewStatus !== "pending") throw new AppError(409, "Someone already reviewed this");
  if (row.version !== input.version) {
    throw new AppError(409, "This changed while you had it open. Check what's new, then try again.");
  }
  return input.decision === "approve"
    ? ({ reviewStatus: "approved", reviewNote: null } as const)
    : ({ reviewStatus: "declined", reviewNote: input.note } as const);
}

/** What waits for this person's review, oldest first. */
export async function awaitingReview(tx: Tx, ctx: Context): Promise<Submission[]> {
  const mayReview = await reviewerFor(tx, ctx);
  const useCases = await tx
    .select({ id: useCase.id, name: useCase.title, by: user.name, at: useCase.updatedAt })
    .from(useCase)
    .leftJoin(user, eq(user.id, useCase.submittedBy))
    .where(and(seenUseCases(ctx), eq(useCase.reviewStatus, "pending")))
    .orderBy(asc(useCase.updatedAt));
  const links = useCases.length ? await systemLinks(tx, ctx) : [];
  const artifacts = await tx
    .select({
      id: artifact.id,
      name: artifact.name,
      by: user.name,
      at: artifact.updatedAt,
      systemId: artifact.systemId,
    })
    .from(artifact)
    .leftJoin(user, eq(user.id, artifact.submittedBy))
    .where(and(seenArtifacts(tx, ctx), eq(artifact.reviewStatus, "pending")))
    .orderBy(asc(artifact.updatedAt));
  return [
    ...useCases
      .filter((u) => mayReview(links.filter((l) => l.useCaseId === u.id)))
      .map((u) => ({ type: "use_case" as const, ...u })),
    ...artifacts
      .filter((a) => mayReview([{ id: a.systemId }]))
      .map(({ systemId, ...a }) => ({ type: "artifact" as const, ...a })),
  ]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map(({ by, at, ...rest }) => ({ ...rest, submittedBy: by ?? GONE, updatedAt: at.toISOString() }));
}

export async function listSubmissions(ctx: Context): Promise<Submission[]> {
  // Either one is enough.
  requireModule(ctx, moduleOn(ctx.modules, "artifacts") ? "artifacts" : "use_cases");
  return inTenant(ctx, (tx) => awaitingReview(tx, ctx));
}
