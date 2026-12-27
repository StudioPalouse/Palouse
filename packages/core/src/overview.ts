import { schema } from "@palouse/db";
import { moduleOn, type Overview } from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray, isNull, ne, notExists, or, type SQL } from "drizzle-orm";
import { listAudit } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { ownerJoin, visibleTo } from "./scans.ts";
import { shownSystems } from "./system-access.ts";
import { openProblems } from "./system-status.ts";

const { app, appRequest, finding, person, system, systemOwner, team, vendor } = schema;
const FIRST = 5;

/** What needs someone, and how much there is. Counts only what this person may open. */
export async function getOverview(ctx: Context): Promise<Overview> {
  requireModule(ctx, "systems");
  const activity = ctx.role === "member" ? null : await listAudit(ctx, { limit: FIRST });
  return inTenant(ctx, async (tx) => {
    const inUse = and(eq(app.organizationId, ctx.organizationId), isNull(app.retiredAt));
    const noOwner = and(inUse, isNull(app.ownerId));
    const one = (rows: { n: number }[]) => rows[0]?.n ?? 0;
    const total = (table: typeof person | typeof team | typeof vendor) =>
      tx.select({ n: count() }).from(table).where(eq(table.organizationId, ctx.organizationId));
    const systems = async (where: SQL | undefined) =>
      one(
        await tx
          .select({ n: count() })
          .from(system)
          .where(and(shownSystems(ctx), where)),
      );
    const nobodys = and(
      ne(system.lifecycle, "retired"),
      notExists(
        tx
          .select({ id: systemOwner.id })
          .from(systemOwner)
          .where(and(eq(systemOwner.organizationId, system.organizationId), eq(systemOwner.systemId, system.id))),
      ),
    );
    const named = { id: system.id, name: system.name, kind: system.kind };
    const problems = await openProblems(tx, ctx);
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
        systems: await systems(eq(system.kind, "system")),
        services: moduleOn(ctx.modules, "services") ? await systems(eq(system.kind, "service")) : null,
        vendors: moduleOn(ctx.modules, "vendors") ? one(await total(vendor)) : null,
        people: one(await total(person)),
        teams: one(await total(team)),
      },
      problems: (
        await tx
          .select(named)
          .from(system)
          .where(and(shownSystems(ctx), inArray(system.id, [...problems.keys()])))
          .orderBy(asc(system.name))
      ).flatMap((s) => {
        const problem = problems.get(s.id);
        return problem ? [{ ...s, problem }] : [];
      }),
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
      systemsWithoutOwner: {
        total: await systems(nobodys),
        first: await tx
          .select(named)
          .from(system)
          .where(and(shownSystems(ctx), nobodys))
          .orderBy(asc(system.name))
          .limit(FIRST),
      },
      activity,
    };
  });
}
