import { schema } from "@palouse/db";
import type { Overview } from "@palouse/schemas";
import { and, asc, count, desc, eq, isNull, or } from "drizzle-orm";
import { listAudit } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { ownerJoin, visibleTo } from "./scans.ts";

const { app, appRequest, finding, person, system, team } = schema;
const FIRST = 5;

/** What needs someone, and how much there is. Counts only what this person may open. */
export async function getOverview(ctx: Context): Promise<Overview> {
  requireModule(ctx, "systems");
  const activity = ctx.role === "member" ? null : await listAudit(ctx, { limit: FIRST });
  return inTenant(ctx, async (tx) => {
    const inUse = and(eq(app.organizationId, ctx.organizationId), isNull(app.retiredAt));
    const noOwner = and(inUse, isNull(app.ownerId));
    const one = (rows: { n: number }[]) => rows[0]?.n ?? 0;
    const total = (table: typeof system | typeof person | typeof team) =>
      tx.select({ n: count() }).from(table).where(eq(table.organizationId, ctx.organizationId));
    // A question is for whoever asked for the app. Anything else is for a reviewer or an admin.
    const yours = and(eq(appRequest.status, "asked"), eq(appRequest.requestedBy, ctx.user.id));
    return {
      counts: {
        apps: one(await tx.select({ n: count() }).from(app).where(inUse)),
        findings: one(
          await tx
            .select({ n: count() })
            .from(finding)
            .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
            .leftJoin(person, ownerJoin)
            .where(
              and(
                eq(finding.organizationId, ctx.organizationId),
                eq(finding.state, "open"),
                isNull(app.retiredAt),
                visibleTo(ctx),
              ),
            ),
        ),
        systems: one(await total(system)),
        people: one(await total(person)),
        teams: one(await total(team)),
      },
      waiting: await tx
        .select({ id: appRequest.id, name: appRequest.name })
        .from(appRequest)
        .where(
          and(
            eq(appRequest.organizationId, ctx.organizationId),
            ctx.role === "member" ? yours : or(yours, eq(appRequest.status, "waiting")),
          ),
        )
        .orderBy(desc(appRequest.updatedAt), desc(appRequest.id))
        .limit(50),
      appsWithoutOwner: {
        total: one(await tx.select({ n: count() }).from(app).where(noOwner)),
        first: await tx
          .select({ id: app.id, name: app.name })
          .from(app)
          .where(noOwner)
          .orderBy(asc(app.name))
          .limit(FIRST),
      },
      activity,
    };
  });
}
