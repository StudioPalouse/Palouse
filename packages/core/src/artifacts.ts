import { schema, type Tx } from "@palouse/db";
import type { Artifact, CreateArtifactInput, ReviewInput, UpdateArtifactInput } from "@palouse/schemas";
import { and, asc, eq } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { refuseSecrets } from "./secrets.ts";
import { accessTo, reviewerFor, seenArtifacts, useCaseLinks } from "./submission-access.ts";
import { checkRoom, decide, GONE, reviewersOf, startingStatus, tell } from "./submissions.ts";
import { shownSystems } from "./system-access.ts";

const { app, artifact, person, system, user } = schema;
type Row = typeof artifact.$inferSelect;
const WRITTEN = ["name", "description", "url", "externalId", "environment"];

const one = (ctx: Context, id: string) => and(eq(artifact.organizationId, ctx.organizationId), eq(artifact.id, id));

async function load(tx: Tx, ctx: Context, id?: string): Promise<Artifact[]> {
  const rows = await tx
    .select({
      row: artifact,
      by: user.name,
      system: { id: system.id, name: system.name, kind: system.kind },
      owner: { id: person.id, name: person.name },
      app: { id: app.id, name: app.name },
    })
    .from(artifact)
    .innerJoin(system, and(eq(system.organizationId, artifact.organizationId), eq(system.id, artifact.systemId)))
    .leftJoin(user, eq(user.id, artifact.submittedBy))
    .leftJoin(person, and(eq(person.organizationId, artifact.organizationId), eq(person.id, artifact.ownerId)))
    .leftJoin(app, and(eq(app.organizationId, artifact.organizationId), eq(app.id, artifact.appId)))
    .where(and(seenArtifacts(tx, ctx), id ? eq(artifact.id, id) : undefined))
    .orderBy(asc(artifact.name), asc(artifact.id));
  const useCases = await useCaseLinks(tx, ctx, id);
  const mayReview = await reviewerFor(tx, ctx);
  return rows.map(({ row, by, system: on, owner, app: made }) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    description: row.description,
    url: row.url,
    externalId: row.externalId,
    environment: row.environment,
    status: row.status,
    system: on,
    owner,
    app: made,
    useCases: useCases.filter((u) => u.artifactId === row.id).map(({ artifactId, ...rest }) => rest),
    review: row.reviewStatus,
    reviewNote: row.reviewNote,
    submittedBy: by ?? GONE,
    ...accessTo(ctx, row, mayReview([on])),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export function listArtifacts(ctx: Context): Promise<Artifact[]> {
  requireModule(ctx, "artifacts");
  return inTenant(ctx, (tx) => load(tx, ctx));
}

async function detail(tx: Tx, ctx: Context, id: string) {
  const [found] = await load(tx, ctx, id);
  if (!found) throw notFound("Artifact");
  return found;
}

export function getArtifact(ctx: Context, id: string): Promise<Artifact> {
  requireModule(ctx, "artifacts");
  return inTenant(ctx, (tx) => detail(tx, ctx, id));
}

/** Checks what someone chose and holds it, in the same order as `hold` in use-cases.ts. */
async function hold(tx: Tx, ctx: Context, input: Pick<UpdateArtifactInput, "systemId" | "ownerId">) {
  if (input.systemId) {
    const [found] = await tx
      .select({ id: system.id })
      .from(system)
      .where(and(shownSystems(ctx), eq(system.id, input.systemId)))
      .for("share");
    if (!found) throw new AppError(400, "Choose a system from the list");
  }
  if (input.ownerId) {
    const [found] = await tx
      .select({ id: person.id })
      .from(person)
      .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, input.ownerId)))
      .for("key share");
    if (!found) throw new AppError(400, "Choose an owner from the list");
  }
}

/** What the activity log keeps about an artifact. */
const facts = (a: Artifact) => ({
  name: a.name,
  description: a.description,
  url: a.url,
  externalId: a.externalId,
  environment: a.environment,
  type: a.type,
  status: a.status,
  system: a.system.name,
  ownerId: a.owner?.id ?? null,
});
const check = (input: UpdateArtifactInput) =>
  refuseSecrets(input.name, input.description, input.url, input.externalId, input.environment);

export function createArtifact(ctx: Context, input: CreateArtifactInput): Promise<Artifact> {
  requireModule(ctx, "artifacts");
  check(input);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, input);
    const reviewer = (await reviewerFor(tx, ctx))([{ id: input.systemId }]);
    const reviewStatus = startingStatus(ctx, reviewer);
    if (reviewStatus === "pending") await checkRoom(tx, ctx);
    const [row] = await tx
      .insert(artifact)
      .values({ ...input, organizationId: ctx.organizationId, reviewStatus, submittedBy: ctx.user.id })
      .returning({ id: artifact.id });
    if (!row) throw new Error("The artifact was not created");
    await audit(tx, ctx, {
      action: reviewStatus === "pending" ? "artifact.submitted" : "artifact.added",
      entity: { type: "artifact", id: row.id },
    });
    if (reviewStatus === "pending") {
      const reviewers = await reviewersOf(tx, ctx, [input.systemId]);
      await tell(tx, ctx, reviewers, "submission_received", { artifactId: row.id });
    }
    return detail(tx, ctx, row.id);
  });
}

/** Holds one that this person can see. */
async function lock(tx: Tx, ctx: Context, id: string): Promise<Row> {
  const [row] = await tx
    .select()
    .from(artifact)
    .where(and(seenArtifacts(tx, ctx), eq(artifact.id, id)))
    .for("update");
  if (!row) throw notFound("Artifact");
  return row;
}

const NOT_YOURS = "Only admins and the owners of its system can change this";

/** Changing a declined one sends it in again. */
export function updateArtifact(ctx: Context, id: string, input: UpdateArtifactInput): Promise<Artifact> {
  requireModule(ctx, "artifacts");
  check(input);
  return inTenant(ctx, async (tx) => {
    await hold(tx, ctx, input);
    const row = await lock(tx, ctx, id);
    const before = await detail(tx, ctx, id);
    if (!before.canEdit) throw new AppError(403, NOT_YOURS);
    const systemId = input.systemId ?? row.systemId;
    const reviewer = (await reviewerFor(tx, ctx))([{ id: systemId }]);
    // Its author can say it's on another system, because that system's owner still has to approve it.
    if (!reviewer && (row.reviewStatus === "approved" || !before.isYours)) {
      throw new AppError(403, "You can only move this to a system that you own");
    }
    const again = row.reviewStatus === "declined";
    const reviewStatus = again ? startingStatus(ctx, reviewer) : row.reviewStatus;
    if (again && reviewStatus === "pending") await checkRoom(tx, ctx);
    await tx
      .update(artifact)
      .set({ ...input, reviewStatus, reviewNote: null, version: row.version + 1, updatedAt: new Date() })
      .where(one(ctx, id));
    const after = await detail(tx, ctx, id);
    const change = changesTo(facts(before), facts(after), WRITTEN);
    if (change || again) {
      await audit(tx, ctx, {
        action: again ? "artifact.resent" : "artifact.updated",
        entity: { type: "artifact", id },
        ...change,
      });
    }
    if (reviewStatus === "pending") {
      const told = again ? [] : await reviewersOf(tx, ctx, [row.systemId]);
      const now = await reviewersOf(tx, ctx, [systemId]);
      await tell(
        tx,
        ctx,
        now.filter((userId) => !told.includes(userId)),
        "submission_received",
        { artifactId: id },
      );
    }
    return after;
  });
}

export function deleteArtifact(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "artifacts");
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx, id);
    if (!(await detail(tx, ctx, id)).canEdit) throw new AppError(403, NOT_YOURS);
    await tx.delete(artifact).where(one(ctx, id));
    await audit(tx, ctx, { action: "artifact.deleted", entity: { type: "artifact", id } });
  });
}

/** Answers with nothing, because whoever declines one can't open it anymore. */
export function reviewArtifact(ctx: Context, id: string, input: ReviewInput): Promise<void> {
  requireModule(ctx, "artifacts");
  if (input.decision === "decline") refuseSecrets(input.note);
  return inTenant(ctx, async (tx) => {
    const row = await lock(tx, ctx, id);
    const decision = decide(ctx, row, (await reviewerFor(tx, ctx))([{ id: row.systemId }]), input);
    await tx
      .update(artifact)
      .set({ ...decision, updatedAt: new Date() })
      .where(one(ctx, id));
    await audit(tx, ctx, { action: `artifact.${decision.reviewStatus}`, entity: { type: "artifact", id } });
    if (row.submittedBy !== ctx.user.id) {
      await tell(tx, ctx, [row.submittedBy], `submission_${decision.reviewStatus}`, { artifactId: id });
    }
  });
}

/** Ties a new app to the artifact it was listed as. Runs in the transaction that adds the app. */
export async function linkArtifact(tx: Tx, ctx: Context, appId: string, id: string | undefined) {
  if (!id) return;
  requireModule(ctx, "artifacts");
  if (ctx.token) throw new AppError(403, "A token can't register an artifact as an app. Do it in Palouse.");
  const [row] = await tx
    .select()
    .from(artifact)
    .where(and(seenArtifacts(tx, ctx), eq(artifact.id, id)))
    .for("update");
  if (!row) throw new AppError(400, "Choose an artifact from the list");
  if (!(await reviewerFor(tx, ctx))([{ id: row.systemId }])) throw new AppError(403, NOT_YOURS);
  if (row.reviewStatus !== "approved") throw new AppError(409, "This artifact hasn't been approved yet");
  if (row.appId) throw new AppError(409, "This artifact is already registered as an app");
  await tx
    .update(artifact)
    .set({ appId, version: row.version + 1, updatedAt: new Date() })
    .where(one(ctx, id));
  await audit(tx, ctx, { action: "artifact.registered", entity: { type: "artifact", id } });
}
