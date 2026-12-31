import { schema, type Tx } from "@palouse/db";
import type { Notifications } from "@palouse/schemas";
import { and, count, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { seenAiRequests } from "./ai-access.ts";
import { type Context, inTenant } from "./context.ts";
import { seenArtifacts, seenUseCases } from "./submission-access.ts";
import { visibleTo } from "./visible.ts";

const { aiRequest, app, appRequest, artifact, member, notification, person, scan, standardProposal, useCase } = schema;
type News = Pick<
  typeof notification.$inferInsert,
  | "type"
  | "appId"
  | "scanId"
  | "requestId"
  | "useCaseId"
  | "artifactId"
  | "aiRequestId"
  | "approvalId"
  | "findingId"
  | "systemApprovalId"
  | "standardProposalId"
  | "detail"
>;
const LIST = 50;

/** Tells people who are still in the organization. Call it in the same transaction as the change. */
export async function notify(
  tx: Tx,
  organizationId: string,
  userIds: (string | null | undefined)[],
  news: News,
): Promise<{ id: string }[]> {
  const wanted = [...new Set(userIds.filter((id) => typeof id === "string"))];
  if (!wanted.length) return [];
  const people = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), inArray(member.userId, wanted)));
  if (!people.length) return [];
  return tx
    .insert(notification)
    .values(people.map((p) => ({ ...news, ...p, organizationId })))
    .returning({ id: notification.id });
}

const ownerJoin = and(eq(person.organizationId, app.organizationId), eq(person.id, app.ownerId));
const requestJoin = and(
  eq(appRequest.organizationId, notification.organizationId),
  eq(appRequest.id, notification.requestId),
);
/**
 * A member who no longer owns an app stops seeing how its scans went. A reviewer who became a member stops seeing
 * what others asked for. News about a use case or an artifact goes when it's declined, except for whoever sent it in.
 */
function mine(tx: Tx, ctx: Context) {
  const visible = visibleTo(ctx);
  return and(
    eq(notification.organizationId, ctx.organizationId),
    eq(notification.userId, ctx.user.id),
    visible ? or(isNull(notification.scanId), visible) : undefined,
    // A reviewer who became a member stops seeing which releases others asked for.
    visible ? or(isNull(notification.approvalId), visible) : undefined,
    visible ? or(isNull(notification.findingId), visible) : undefined,
    visible ? or(isNull(notification.systemApprovalId), visible) : undefined,
    // Only admins see what others suggested.
    ctx.role === "admin"
      ? undefined
      : or(
          isNull(notification.standardProposalId),
          inArray(
            notification.standardProposalId,
            tx
              .select({ id: standardProposal.id })
              .from(standardProposal)
              .where(
                and(
                  eq(standardProposal.organizationId, ctx.organizationId),
                  eq(standardProposal.proposedBy, ctx.user.id),
                ),
              ),
          ),
        ),
    ctx.role === "member" ? or(isNull(notification.requestId), eq(appRequest.requestedBy, ctx.user.id)) : undefined,
    or(
      isNull(notification.useCaseId),
      inArray(notification.useCaseId, tx.select({ id: useCase.id }).from(useCase).where(seenUseCases(ctx))),
    ),
    or(
      isNull(notification.artifactId),
      inArray(notification.artifactId, tx.select({ id: artifact.id }).from(artifact).where(seenArtifacts(tx, ctx))),
    ),
    or(
      isNull(notification.aiRequestId),
      inArray(notification.aiRequestId, tx.select({ id: aiRequest.id }).from(aiRequest).where(seenAiRequests(ctx))),
    ),
  );
}

export function listNotifications(ctx: Context): Promise<Notifications> {
  return inTenant(ctx, async (tx) => {
    const rows = await tx
      .select({
        notification,
        app: { id: app.id, name: app.name },
        request: { id: appRequest.id, name: appRequest.name },
        useCase: { id: useCase.id, name: useCase.title },
        artifact: { id: artifact.id, name: artifact.name },
        aiRequest: { id: aiRequest.id, name: aiRequest.title },
        counts: scan.counts,
        scanKind: scan.kind,
      })
      .from(notification)
      .leftJoin(app, and(eq(app.organizationId, notification.organizationId), eq(app.id, notification.appId)))
      .leftJoin(person, ownerJoin)
      .leftJoin(appRequest, requestJoin)
      .leftJoin(
        useCase,
        and(eq(useCase.organizationId, notification.organizationId), eq(useCase.id, notification.useCaseId)),
      )
      .leftJoin(
        artifact,
        and(eq(artifact.organizationId, notification.organizationId), eq(artifact.id, notification.artifactId)),
      )
      .leftJoin(
        aiRequest,
        and(eq(aiRequest.organizationId, notification.organizationId), eq(aiRequest.id, notification.aiRequestId)),
      )
      .leftJoin(scan, and(eq(scan.organizationId, notification.organizationId), eq(scan.id, notification.scanId)))
      .where(mine(tx, ctx))
      .orderBy(desc(notification.createdAt), desc(notification.id))
      .limit(LIST);
    const [unread] = await tx
      .select({ n: count() })
      .from(notification)
      .leftJoin(app, and(eq(app.organizationId, notification.organizationId), eq(app.id, notification.appId)))
      .leftJoin(person, ownerJoin)
      .leftJoin(appRequest, requestJoin)
      .where(and(mine(tx, ctx), isNull(notification.readAt)));
    const [active] = await tx
      .select({ id: scan.id })
      .from(scan)
      .innerJoin(app, and(eq(app.organizationId, scan.organizationId), eq(app.id, scan.appId)))
      .leftJoin(person, ownerJoin)
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          inArray(scan.status, ["queued", "running"]),
          or(eq(scan.requestedBy, ctx.user.id), eq(person.userId, ctx.user.id)),
        ),
      )
      .limit(1);
    return {
      notifications: rows.map(
        ({
          notification: n,
          app: about,
          request,
          useCase: used,
          artifact: made,
          aiRequest: asked,
          counts,
          scanKind,
        }) => ({
          id: n.id,
          type: n.type,
          app: about,
          request,
          useCase: used,
          artifact: made,
          aiRequest: asked,
          approvalId: n.approvalId,
          findingId: n.findingId,
          systemApprovalId: n.systemApprovalId,
          standardProposalId: n.standardProposalId,
          scanId: n.scanId,
          scanKind,
          counts,
          detail: n.detail,
          read: n.readAt !== null,
          createdAt: n.createdAt.toISOString(),
        }),
      ),
      unread: unread?.n ?? 0,
      waiting: !!active,
    };
  });
}

export function readNotifications(ctx: Context, ids?: string[]) {
  return inTenant(ctx, async (tx) => {
    await tx
      .update(notification)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notification.organizationId, ctx.organizationId),
          eq(notification.userId, ctx.user.id),
          isNull(notification.readAt),
          ids ? inArray(notification.id, ids) : undefined,
        ),
      );
  });
}
