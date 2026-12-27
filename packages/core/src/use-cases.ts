import { schema, type Tx } from "@palouse/db";
import type { CreateUseCaseInput, ReviewInput, UpdateUseCaseInput, UseCase } from "@palouse/schemas";
import { and, asc, eq, inArray } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { refuseSecrets } from "./secrets.ts";
import { accessTo, artifactLinks, reviewerFor, seenArtifacts, seenUseCases, systemLinks } from "./submission-access.ts";
import { checkRoom, decide, GONE, reviewersOf, startingStatus, tell } from "./submissions.ts";
import { shownSystems } from "./system-access.ts";

const { artifact, system, team, useCase, useCaseArtifact, useCaseSystem, user } = schema;
type Row = typeof useCase.$inferSelect;
const WRITTEN = ["title", "description", "businessValue", "artifacts"];

const one = (ctx: Context, id: string) => and(eq(useCase.organizationId, ctx.organizationId), eq(useCase.id, id));

async function load(tx: Tx, ctx: Context, id?: string): Promise<UseCase[]> {
  const rows = await tx
    .select({ row: useCase, by: user.name, team: { id: team.id, name: team.name } })
    .from(useCase)
    .leftJoin(user, eq(user.id, useCase.submittedBy))
    .leftJoin(team, and(eq(team.organizationId, useCase.organizationId), eq(team.id, useCase.teamId)))
    .where(and(seenUseCases(ctx), id ? eq(useCase.id, id) : undefined))
    .orderBy(asc(useCase.title), asc(useCase.id));
  const systems = await systemLinks(tx, ctx, id);
  const artifacts = await artifactLinks(tx, ctx, id);
  const mayReview = await reviewerFor(tx, ctx);
  const of = <T extends { useCaseId: string }>(links: T[], useCaseId: string) =>
    links.filter((l) => l.useCaseId === useCaseId).map(({ useCaseId: _, ...rest }) => rest);
  return rows.map(({ row, by, team: theirs }) => {
    const linked = of(systems, row.id);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      businessValue: row.businessValue,
      status: row.status,
      team: theirs,
      systems: linked,
      artifacts: of(artifacts, row.id),
      review: row.reviewStatus,
      reviewNote: row.reviewNote,
      submittedBy: by ?? GONE,
      ...accessTo(ctx, row, mayReview(linked)),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export function listUseCases(ctx: Context): Promise<UseCase[]> {
  requireModule(ctx, "use_cases");
  return inTenant(ctx, (tx) => load(tx, ctx));
}

async function detail(tx: Tx, ctx: Context, id: string) {
  const [found] = await load(tx, ctx, id);
  if (!found) throw notFound("Use case");
  return found;
}

export function getUseCase(ctx: Context, id: string): Promise<UseCase> {
  requireModule(ctx, "use_cases");
  return inTenant(ctx, (tx) => detail(tx, ctx, id));
}

type Choices = Pick<UpdateUseCaseInput, "systemIds" | "artifactIds" | "teamId">;
/**
 * Checks what someone chose, and holds it so it can't go away before this is saved. Everything that changes these
 * holds systems first, then teams, then artifacts, then use cases, so two changes can't wait for each other.
 */
async function hold(tx: Tx, ctx: Context, { systemIds = [], artifactIds = [], teamId }: Choices) {
  const [wantedSystems, wantedArtifacts] = [new Set(systemIds), new Set(artifactIds)];
  if (wantedSystems.size) {
    const found = await tx
      .select({ id: system.id })
      .from(system)
      .where(and(shownSystems(ctx), inArray(system.id, [...wantedSystems])))
      .orderBy(asc(system.id))
      .for("share");
    if (found.length < wantedSystems.size) throw new AppError(400, "Choose systems from the list");
  }
  if (teamId) {
    const [found] = await tx
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, teamId)))
      .for("key share");
    if (!found) throw new AppError(400, "Choose a team from the list");
  }
  if (wantedArtifacts.size) {
    const found = await tx
      .select({ id: artifact.id })
      .from(artifact)
      .where(and(seenArtifacts(tx, ctx), inArray(artifact.id, [...wantedArtifacts])))
      .orderBy(asc(artifact.id))
      .for("key share");
    if (found.length < wantedArtifacts.size) throw new AppError(400, "Choose artifacts from the list");
  }
}

/** Only takes away links that this person can see, so saving the form can't drop one that's hidden from them. */
async function saveLinks(tx: Tx, ctx: Context, useCaseId: string, before: UseCase | null, input: Choices) {
  const org = ctx.organizationId;
  if (input.systemIds) {
    const gone = (before?.systems ?? []).map((s) => s.id).filter((id) => !input.systemIds?.includes(id));
    await tx
      .delete(useCaseSystem)
      .where(
        and(
          eq(useCaseSystem.organizationId, org),
          eq(useCaseSystem.useCaseId, useCaseId),
          inArray(useCaseSystem.systemId, gone),
        ),
      );
    const rows = [...new Set(input.systemIds)].map((systemId) => ({ organizationId: org, useCaseId, systemId }));
    if (rows.length) await tx.insert(useCaseSystem).values(rows).onConflictDoNothing();
  }
  if (input.artifactIds) {
    const gone = (before?.artifacts ?? []).map((a) => a.id).filter((id) => !input.artifactIds?.includes(id));
    await tx
      .delete(useCaseArtifact)
      .where(
        and(
          eq(useCaseArtifact.organizationId, org),
          eq(useCaseArtifact.useCaseId, useCaseId),
          inArray(useCaseArtifact.artifactId, gone),
        ),
      );
    const rows = [...new Set(input.artifactIds)].map((artifactId) => ({ organizationId: org, useCaseId, artifactId }));
    if (rows.length) await tx.insert(useCaseArtifact).values(rows).onConflictDoNothing();
  }
}

/** What the activity log keeps about a use case. Artifacts are only said to have changed, because people name them. */
const facts = (u: UseCase) => ({
  title: u.title,
  description: u.description,
  businessValue: u.businessValue,
  status: u.status,
  teamId: u.team?.id ?? null,
  systems: u.systems.map(({ name }) => ({ name })),
  artifacts: u.artifacts.map((a) => a.id),
});

export function createUseCase(ctx: Context, input: CreateUseCaseInput): Promise<UseCase> {
  requireModule(ctx, "use_cases");
  const { systemIds = [], artifactIds = [], ...fields } = input;
  refuseSecrets(input.title, input.description, input.businessValue);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, input);
    const reviewer = (await reviewerFor(tx, ctx))(systemIds.map((id) => ({ id })));
    const reviewStatus = startingStatus(ctx, reviewer);
    if (reviewStatus === "pending") await checkRoom(tx, ctx);
    const [row] = await tx
      .insert(useCase)
      .values({ ...fields, organizationId: ctx.organizationId, reviewStatus, submittedBy: ctx.user.id })
      .returning({ id: useCase.id });
    if (!row) throw new Error("The use case was not created");
    await saveLinks(tx, ctx, row.id, null, { systemIds, artifactIds });
    await audit(tx, ctx, {
      action: reviewStatus === "pending" ? "use_case.submitted" : "use_case.added",
      entity: { type: "use_case", id: row.id },
    });
    if (reviewStatus === "pending") {
      await tell(tx, ctx, await reviewersOf(tx, ctx, systemIds), "submission_received", { useCaseId: row.id });
    }
    return detail(tx, ctx, row.id);
  });
}

/** Holds one that this person can see. */
async function lock(tx: Tx, ctx: Context, id: string): Promise<Row> {
  const [row] = await tx
    .select()
    .from(useCase)
    .where(and(seenUseCases(ctx), eq(useCase.id, id)))
    .for("update");
  if (!row) throw notFound("Use case");
  return row;
}

const NOT_YOURS = "Only admins and the owners of its systems can change this";

/** Changing a declined one sends it in again. */
export function updateUseCase(ctx: Context, id: string, input: UpdateUseCaseInput): Promise<UseCase> {
  requireModule(ctx, "use_cases");
  const { systemIds, artifactIds, ...fields } = input;
  refuseSecrets(input.title, input.description, input.businessValue);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, input);
    const row = await lock(tx, ctx, id);
    const before = await detail(tx, ctx, id);
    if (!before.canEdit) throw new AppError(403, NOT_YOURS);
    const mayReview = await reviewerFor(tx, ctx);
    const next = systemIds ?? before.systems.map((s) => s.id);
    const reviewer = mayReview(next.map((s) => ({ id: s })));
    if (row.reviewStatus === "approved" && !reviewer) {
      throw new AppError(403, "Keep at least one system that you own, or ask an admin to change it");
    }
    const again = row.reviewStatus === "declined";
    const reviewStatus = again ? startingStatus(ctx, reviewer) : row.reviewStatus;
    if (again && reviewStatus === "pending") await checkRoom(tx, ctx);
    await tx
      .update(useCase)
      .set({ ...fields, reviewStatus, reviewNote: null, version: row.version + 1, updatedAt: new Date() })
      .where(one(ctx, id));
    await saveLinks(tx, ctx, id, before, input);
    const after = await detail(tx, ctx, id);
    const change = changesTo(facts(before), facts(after), WRITTEN);
    if (change || again) {
      await audit(tx, ctx, {
        action: again ? "use_case.resent" : "use_case.updated",
        entity: { type: "use_case", id },
        ...change,
      });
    }
    if (reviewStatus === "pending") {
      const told = again
        ? []
        : await reviewersOf(
            tx,
            ctx,
            before.systems.map((s) => s.id),
          );
      const now = await reviewersOf(tx, ctx, next);
      await tell(
        tx,
        ctx,
        now.filter((userId) => !told.includes(userId)),
        "submission_received",
        { useCaseId: id },
      );
    }
    return after;
  });
}

export function deleteUseCase(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "use_cases");
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx, id);
    if (!(await detail(tx, ctx, id)).canEdit) throw new AppError(403, NOT_YOURS);
    await tx.delete(useCase).where(one(ctx, id));
    await audit(tx, ctx, { action: "use_case.deleted", entity: { type: "use_case", id } });
  });
}

/** Answers with nothing, because whoever declines one can't open it anymore. */
export function reviewUseCase(ctx: Context, id: string, input: ReviewInput): Promise<void> {
  requireModule(ctx, "use_cases");
  if (input.decision === "decline") refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id);
    const reviewer = (await reviewerFor(tx, ctx))(await systemLinks(tx, ctx, id));
    const decision = decide(ctx, row, reviewer, input);
    await tx
      .update(useCase)
      .set({ ...decision, updatedAt: new Date() })
      .where(one(ctx, id));
    await audit(tx, ctx, { action: `use_case.${decision.reviewStatus}`, entity: { type: "use_case", id } });
    if (row.submittedBy !== ctx.user.id) {
      await tell(tx, ctx, [row.submittedBy], `submission_${decision.reviewStatus}`, { useCaseId: id });
    }
  });
}
