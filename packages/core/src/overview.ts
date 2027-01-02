import { schema, type Tx } from "@palouse/db";
import { moduleOn, type Overview, type Renewal } from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, ne, or, type SQL } from "drizzle-orm";
import { awaitingYou } from "./ai-requests.ts";
import { loadTools } from "./ai-tools.ts";
import { listAudit } from "./audit.ts";
import { type Context, inTenant, requireAnyModule } from "./context.ts";
import { incidentRefs } from "./incidents.ts";
import { isOpen } from "./standing.ts";
import { seenArtifacts, seenUseCases } from "./submission-access.ts";
import { awaitingReview } from "./submissions.ts";
import { listedSystems, withoutOwner } from "./system-access.ts";
import { openProblems } from "./system-status.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const { app, appRequest, artifact, finding, incident, person, system, team, useCase, vendor } = schema;
const FIRST = 5;
const RENEWS_WITHIN_DAYS = 90;
const MOST_RENEWALS = 100;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** What needs someone, and how much there is. Counts only what this person may open. */
export async function getOverview(ctx: Context): Promise<Overview> {
  requireAnyModule(ctx);
  const activity = ctx.role === "member" ? null : await listAudit(ctx, { limit: FIRST });
  return inTenant(ctx, async (tx) => {
    const inUse = and(eq(app.organizationId, ctx.organizationId), isNull(app.retiredAt));
    const left = tx
      .select({ id: person.id })
      .from(person)
      .where(and(eq(person.organizationId, ctx.organizationId), isNotNull(person.leftAt)));
    const noOwner = and(inUse, or(isNull(app.ownerId), inArray(app.ownerId, left)));
    const one = (rows: { n: number }[]) => rows[0]?.n ?? 0;
    const total = (table: typeof person | typeof team | typeof vendor) =>
      tx.select({ n: count() }).from(table).where(eq(table.organizationId, ctx.organizationId));
    const systems = async (where: SQL | undefined) =>
      one(
        await tx
          .select({ n: count() })
          .from(system)
          .where(and(listedSystems(ctx), where)),
      );
    const nobodys = withoutOwner(tx);
    const listed = and(seenArtifacts(tx, ctx), eq(artifact.reviewStatus, "approved"));
    const unowned = and(listed, isNull(artifact.ownerId), ne(artifact.status, "retired"));
    const named = { id: system.id, name: system.name, kind: system.kind };
    const problems = await openProblems(tx, ctx);
    const renewing = and(ne(system.lifecycle, "retired"), lte(system.renewalDate, inDays(RENEWS_WITHIN_DAYS)));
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
            .where(and(eq(finding.organizationId, ctx.organizationId), isOpen, isNull(app.retiredAt), visibleTo(ctx))),
        ),
        systems: moduleOn(ctx.modules, "systems") ? await systems(eq(system.kind, "system")) : null,
        services: moduleOn(ctx.modules, "services") ? await systems(eq(system.kind, "service")) : null,
        vendors: moduleOn(ctx.modules, "vendors") ? one(await total(vendor)) : null,
        useCases: moduleOn(ctx.modules, "use_cases")
          ? one(
              await tx
                .select({ n: count() })
                .from(useCase)
                .where(and(seenUseCases(ctx), eq(useCase.reviewStatus, "approved"))),
            )
          : null,
        artifacts: moduleOn(ctx.modules, "artifacts")
          ? one(await tx.select({ n: count() }).from(artifact).where(listed))
          : null,
        aiTools: moduleOn(ctx.modules, "ai") ? (await loadTools(tx, ctx)).length : null,
        people: one(await total(person)),
        teams: one(await total(team)),
      },
      problems: (
        await tx
          .select(named)
          .from(system)
          .where(and(listedSystems(ctx), inArray(system.id, [...problems.keys()])))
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
      submissions: await awaitingReview(tx, ctx),
      aiRequests: await awaitingYou(tx, ctx),
      incidents: moduleOn(ctx.modules, "incidents")
        ? await incidentRefs(tx, ctx, ne(incident.status, "resolved"))
        : null,
      renewals: { total: await systems(renewing), first: await renewals(tx, ctx, renewing) },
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
          .where(and(listedSystems(ctx), nobodys))
          .orderBy(asc(system.name))
          .limit(FIRST),
      },
      artifactsWithoutOwner: {
        total: one(await tx.select({ n: count() }).from(artifact).where(unowned)),
        first: await tx
          .select({ id: artifact.id, name: artifact.name })
          .from(artifact)
          .where(unowned)
          .orderBy(asc(artifact.name))
          .limit(FIRST),
      },
      activity,
    };
  });
}

/** Soonest first, so what's overdue is at the top. Cost isn't here, because not everyone may see it. */
async function renewals(tx: Tx, ctx: Context, renewing: SQL | undefined): Promise<Renewal[]> {
  const contact = {
    id: vendor.id,
    name: vendor.name,
    contactName: vendor.contactName,
    contactEmail: vendor.contactEmail,
    contactPhone: vendor.contactPhone,
  };
  const rows = await tx
    .select({
      id: system.id,
      name: system.name,
      kind: system.kind,
      renewalDate: system.renewalDate,
      noticeDays: system.noticeDays,
      vendor: contact,
    })
    .from(system)
    .leftJoin(vendor, and(eq(vendor.organizationId, system.organizationId), eq(vendor.id, system.vendorId)))
    .where(and(listedSystems(ctx), renewing))
    .orderBy(asc(system.renewalDate), asc(system.name))
    .limit(MOST_RENEWALS);
  const vendors = moduleOn(ctx.modules, "vendors");
  return rows.flatMap(({ renewalDate, ...row }) =>
    renewalDate ? [{ ...row, renewalDate, vendor: vendors ? row.vendor : null }] : [],
  );
}
