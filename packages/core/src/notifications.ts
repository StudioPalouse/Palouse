import { schema, type Tx } from "@palouse/db";
import type { Notifications } from "@palouse/schemas";
import { and, count, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { type Context, inTenant } from "./context.ts";
import { visibleTo } from "./scans.ts";

const { app, appRequest, member, notification, person, scan } = schema;
type News = Pick<typeof notification.$inferInsert, "type" | "appId" | "scanId" | "requestId" | "detail">;
const LIST = 50;

/** Tells people who are still in the organization. Call it in the same transaction as the change. */
export async function notify(tx: Tx, organizationId: string, userIds: (string | null | undefined)[], news: News) {
  const wanted = [...new Set(userIds.filter((id) => typeof id === "string"))];
  if (!wanted.length) return;
  const people = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), inArray(member.userId, wanted)));
  if (people.length) await tx.insert(notification).values(people.map((p) => ({ ...news, ...p, organizationId })));
}

const ownerJoin = and(eq(person.organizationId, app.organizationId), eq(person.id, app.ownerId));
const requestJoin = and(
  eq(appRequest.organizationId, notification.organizationId),
  eq(appRequest.id, notification.requestId),
);
/**
 * A member who no longer owns an app stops seeing how its scans went. A reviewer who became a member stops seeing
 * what others asked for.
 */
function mine(ctx: Context) {
  const visible = visibleTo(ctx);
  return and(
    eq(notification.organizationId, ctx.organizationId),
    eq(notification.userId, ctx.user.id),
    visible ? or(isNull(notification.scanId), visible) : undefined,
    ctx.role === "member" ? or(isNull(notification.requestId), eq(appRequest.requestedBy, ctx.user.id)) : undefined,
  );
}

export function listNotifications(ctx: Context): Promise<Notifications> {
  return inTenant(ctx, async (tx) => {
    const rows = await tx
      .select({
        notification,
        app: { id: app.id, name: app.name },
        request: { id: appRequest.id, name: appRequest.name },
        counts: scan.counts,
      })
      .from(notification)
      .leftJoin(app, and(eq(app.organizationId, notification.organizationId), eq(app.id, notification.appId)))
      .leftJoin(person, ownerJoin)
      .leftJoin(appRequest, requestJoin)
      .leftJoin(scan, and(eq(scan.organizationId, notification.organizationId), eq(scan.id, notification.scanId)))
      .where(mine(ctx))
      .orderBy(desc(notification.createdAt), desc(notification.id))
      .limit(LIST);
    const [unread] = await tx
      .select({ n: count() })
      .from(notification)
      .leftJoin(app, and(eq(app.organizationId, notification.organizationId), eq(app.id, notification.appId)))
      .leftJoin(person, ownerJoin)
      .leftJoin(appRequest, requestJoin)
      .where(and(mine(ctx), isNull(notification.readAt)));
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
      notifications: rows.map(({ notification: n, app: about, request, counts }) => ({
        id: n.id,
        type: n.type,
        app: about,
        request,
        scanId: n.scanId,
        counts,
        detail: n.detail,
        read: n.readAt !== null,
        createdAt: n.createdAt.toISOString(),
      })),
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
