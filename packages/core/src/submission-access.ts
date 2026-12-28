import { schema, type Tx } from "@palouse/db";
import type { ArtifactRef, Module, SystemRef, UseCaseRef } from "@palouse/schemas";
import { moduleOn } from "@palouse/schemas";
import { and, asc, eq, inArray, ne, or, type SQL, sql } from "drizzle-orm";
import type { Context } from "./context.ts";
import { ownedSystemIds, shownSystems } from "./system-access.ts";

const { artifact, incident, system, useCase, useCaseArtifact, useCaseSystem } = schema;

/** Nothing at all while the module is off, so no query can bring it back by mistake. */
export const ifOn = (ctx: Context, module: Module) => (moduleOn(ctx.modules, module) ? undefined : sql`false`);

/**
 * The use cases this person may know about. A declined one is only there for whoever sent it in. Every query that
 * shows one, names one or counts them starts from this, and so does `seenArtifacts` for artifacts.
 */
export const seenUseCases = (ctx: Context) =>
  and(
    eq(useCase.organizationId, ctx.organizationId),
    or(ne(useCase.reviewStatus, "declined"), eq(useCase.submittedBy, ctx.user.id)),
    ifOn(ctx, "use_cases"),
  );

/** An artifact on a service is out of sight while Services is off, as the service is. */
export const seenArtifacts = (tx: Tx, ctx: Context) =>
  and(
    eq(artifact.organizationId, ctx.organizationId),
    or(ne(artifact.reviewStatus, "declined"), eq(artifact.submittedBy, ctx.user.id)),
    inArray(artifact.systemId, tx.select({ id: system.id }).from(system).where(shownSystems(ctx))),
    ifOn(ctx, "artifacts"),
  );

export const seenIncidents = (ctx: Context) =>
  and(eq(incident.organizationId, ctx.organizationId), ifOn(ctx, "incidents"));

const useCaseRef = { id: useCase.id, name: useCase.title, status: useCase.status, review: useCase.reviewStatus };
const artifactRef = {
  id: artifact.id,
  name: artifact.name,
  type: artifact.type,
  status: artifact.status,
  review: artifact.reviewStatus,
};

export const useCaseRefs = (tx: Tx, ctx: Context, where: SQL): Promise<UseCaseRef[]> =>
  tx
    .select(useCaseRef)
    .from(useCase)
    .where(and(seenUseCases(ctx), where))
    .orderBy(asc(useCase.title), asc(useCase.id));

export const useCasesOn = (tx: Tx, ctx: Context, systemId: string) =>
  useCaseRefs(
    tx,
    ctx,
    inArray(
      useCase.id,
      tx
        .select({ id: useCaseSystem.useCaseId })
        .from(useCaseSystem)
        .where(and(eq(useCaseSystem.organizationId, ctx.organizationId), eq(useCaseSystem.systemId, systemId))),
    ),
  );

export const artifactsOn = (tx: Tx, ctx: Context, systemId: string): Promise<ArtifactRef[]> =>
  tx
    .select(artifactRef)
    .from(artifact)
    .where(and(seenArtifacts(tx, ctx), eq(artifact.systemId, systemId)))
    .orderBy(asc(artifact.name), asc(artifact.id));

type Linked<T> = (T & { useCaseId: string })[];
/** The links of use cases, or of one, leaving out whatever this person can't open. */
export const systemLinks = (tx: Tx, ctx: Context, useCaseId?: string): Promise<Linked<SystemRef>> =>
  tx
    .select({ useCaseId: useCaseSystem.useCaseId, id: system.id, name: system.name, kind: system.kind })
    .from(useCaseSystem)
    .innerJoin(
      system,
      and(eq(system.organizationId, useCaseSystem.organizationId), eq(system.id, useCaseSystem.systemId)),
    )
    .where(and(shownSystems(ctx), useCaseId ? eq(useCaseSystem.useCaseId, useCaseId) : undefined))
    .orderBy(asc(system.name));

export const artifactLinks = (tx: Tx, ctx: Context, useCaseId?: string): Promise<Linked<ArtifactRef>> =>
  tx
    .select({ useCaseId: useCaseArtifact.useCaseId, ...artifactRef })
    .from(useCaseArtifact)
    .innerJoin(
      artifact,
      and(eq(artifact.organizationId, useCaseArtifact.organizationId), eq(artifact.id, useCaseArtifact.artifactId)),
    )
    .where(and(seenArtifacts(tx, ctx), useCaseId ? eq(useCaseArtifact.useCaseId, useCaseId) : undefined))
    .orderBy(asc(artifact.name));

export const useCaseLinks = (
  tx: Tx,
  ctx: Context,
  artifactId?: string,
): Promise<(UseCaseRef & { artifactId: string })[]> =>
  tx
    .select({ artifactId: useCaseArtifact.artifactId, ...useCaseRef })
    .from(useCaseArtifact)
    .innerJoin(
      useCase,
      and(eq(useCase.organizationId, useCaseArtifact.organizationId), eq(useCase.id, useCaseArtifact.useCaseId)),
    )
    .where(and(seenUseCases(ctx), artifactId ? eq(useCaseArtifact.artifactId, artifactId) : undefined))
    .orderBy(asc(useCase.title));

/** Says whether this person may review what belongs to some systems: admins, and an owner of any of them. */
export async function reviewerFor(tx: Tx, ctx: Context) {
  const owned = ctx.role === "admin" ? null : await ownedSystemIds(tx, ctx);
  return (systems: { id: string }[]) => owned === null || systems.some((s) => owned.has(s.id));
}

/** The author can change or delete it until it's approved. After that it's up to whoever could have approved it. */
export const accessTo = (
  ctx: Context,
  row: { reviewStatus: "pending" | "approved" | "declined"; submittedBy: string },
  reviewer: boolean,
) => {
  const isYours = row.submittedBy === ctx.user.id;
  return {
    isYours,
    canEdit: reviewer || (isYours && row.reviewStatus !== "approved"),
    canReview: reviewer && row.reviewStatus === "pending" && !ctx.token,
  };
};
