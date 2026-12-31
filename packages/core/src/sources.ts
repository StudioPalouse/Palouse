import { schema, type Tx } from "@palouse/db";
import type { Author, GitHub, Installation, RepoSnapshot } from "@palouse/ingest";
import type { Connection, Detected, Inspection } from "@palouse/schemas";
import { and, asc, eq, gt, isNotNull, lt, ne, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { checkName } from "./github-checks.ts";
import { forgetPackages } from "./packages.ts";
import { forgetSeen } from "./seen-systems.ts";

const { app, appSource, person, repoInspection, sourceConnection } = schema;
const DAY = 24 * 60 * 60 * 1000;

const installationOf = (row: typeof sourceConnection.$inferSelect): Installation => ({
  id: row.installationId,
  login: row.accountLogin,
  type: row.accountType,
});

export async function listConnections(ctx: Context, github: GitHub): Promise<Connection[]> {
  const rows = await inTenant(ctx, (tx) =>
    tx
      .select()
      .from(sourceConnection)
      .where(eq(sourceConnection.organizationId, ctx.organizationId))
      .orderBy(asc(sourceConnection.accountLogin)),
  );
  return rows.map((r) => ({
    id: r.id,
    account: r.accountLogin,
    settingsUrl: github.settingsUrl(installationOf(r)),
    createdAt: r.createdAt.toISOString(),
    removedAt: r.removedAt?.toISOString() ?? null,
    missingPermissions: r.missingPermissions ?? [],
  }));
}

/** Only call with an installation that GitHub confirmed this person administers. */
export function connectGitHub(ctx: Context, installation: Installation): Promise<void> {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    // Reinstalling gives the same account a new id, so the old one no longer works.
    await tx
      .delete(sourceConnection)
      .where(
        and(
          eq(sourceConnection.organizationId, ctx.organizationId),
          eq(sql`lower(${sourceConnection.accountLogin})`, installation.login.toLowerCase()),
          ne(sourceConnection.installationId, installation.id),
        ),
      );
    const account = { accountLogin: installation.login, accountType: installation.type };
    const [row] = await tx
      .insert(sourceConnection)
      .values({
        organizationId: ctx.organizationId,
        provider: "github",
        installationId: installation.id,
        ...account,
      })
      .onConflictDoNothing()
      .returning({ id: sourceConnection.id });
    if (!row) {
      // Already here. If GitHub had stopped letting Palouse in, it does again now.
      const [back] = await tx
        .update(sourceConnection)
        .set({ removedAt: null })
        .where(
          and(
            eq(sourceConnection.organizationId, ctx.organizationId),
            eq(sourceConnection.installationId, installation.id),
            isNotNull(sourceConnection.removedAt),
          ),
        )
        .returning({ id: sourceConnection.id });
      if (!back) return;
      return audit(tx, ctx, {
        action: "connection.restored",
        entity: { type: "connection", id: back.id, name: `GitHub: ${installation.login}` },
      });
    }
    await audit(tx, ctx, {
      action: "connection.added",
      entity: { type: "connection", id: row.id, name: `GitHub: ${installation.login}` },
      after: { provider: "github", ...account },
    });
  });
}

export function disconnect(ctx: Context, id: string): Promise<void> {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .delete(sourceConnection)
      .where(and(eq(sourceConnection.organizationId, ctx.organizationId), eq(sourceConnection.id, id)))
      .returning();
    if (!row) throw notFound("Connection");
    await audit(tx, ctx, {
      action: "connection.removed",
      entity: { type: "connection", id, name: `GitHub: ${row.accountLogin}` },
    });
  });
}

/** Private repositories are open to admins and reviewers only, so a member can't use Palouse to read one. */
export async function installationFor(ctx: Context, by: { id: string } | { owner: string }): Promise<string | null> {
  if ("id" in by) requireRole(ctx, "admin", "reviewer");
  else if (ctx.role === "member") return null;
  const [row] = await inTenant(ctx, (tx) =>
    tx
      .select()
      .from(sourceConnection)
      .where(
        and(
          eq(sourceConnection.organizationId, ctx.organizationId),
          "id" in by
            ? eq(sourceConnection.id, by.id)
            : eq(sql`lower(${sourceConnection.accountLogin})`, by.owner.toLowerCase()),
        ),
      )
      .limit(1),
  );
  if (!row && "id" in by) throw notFound("Connection");
  return row?.installationId ?? null;
}

const refOf = (row: typeof appSource.$inferSelect | typeof repoInspection.$inferSelect) => ({
  fullName: row.fullName,
  url: `https://github.com/${row.fullName}`,
  private: row.private,
  branch: row.branch,
  folder: row.folder,
  commit: row.commit,
});

export function saveInspection(
  ctx: Context,
  { repo, facts }: RepoSnapshot,
  detected: Detected,
  author: Author | null,
): Promise<Inspection> {
  return inTenant(ctx, async (tx) => {
    await tx
      .delete(repoInspection)
      .where(
        and(
          eq(repoInspection.organizationId, ctx.organizationId),
          lt(repoInspection.createdAt, new Date(Date.now() - DAY)),
        ),
      );
    const [row] = await tx
      .insert(repoInspection)
      .values({
        organizationId: ctx.organizationId,
        createdBy: ctx.user.id,
        provider: "github",
        repoId: repo.id,
        fullName: repo.fullName,
        private: repo.private,
        branch: repo.branch,
        folder: facts.folder,
        commit: repo.commit,
        detected,
      })
      .returning();
    if (!row) throw new Error("Inspection wasn't saved");
    const [existing] = await tx
      .select({ id: app.id, name: app.name })
      .from(appSource)
      .innerJoin(app, and(eq(app.organizationId, appSource.organizationId), eq(app.id, appSource.appId)))
      .where(
        and(
          eq(appSource.organizationId, ctx.organizationId),
          eq(appSource.provider, "github"),
          eq(appSource.repoId, repo.id),
          eq(appSource.folder, facts.folder),
        ),
      );
    const [known] = author
      ? await tx
          .select({ id: person.id, name: person.name })
          .from(person)
          .where(and(eq(person.organizationId, ctx.organizationId), eq(sql`lower(${person.email})`, author.email)))
          .limit(1)
      : [];
    return {
      id: row.id,
      repo: refOf(row),
      detected,
      suggestedOwner: author && {
        id: known?.id ?? null,
        name: known?.name ?? author.name,
        commits: author.commits,
        of: author.of,
      },
      existing: existing ?? null,
    };
  });
}

/** Links an app to a repository this person has just read. */
export async function attachSource(tx: Tx, ctx: Context, appId: string, inspectionId: string): Promise<Detected> {
  const [found] = await tx
    .select()
    .from(repoInspection)
    .where(
      and(
        eq(repoInspection.organizationId, ctx.organizationId),
        eq(repoInspection.id, inspectionId),
        eq(repoInspection.createdBy, ctx.user.id),
        gt(repoInspection.createdAt, new Date(Date.now() - DAY)),
      ),
    );
  if (!found) throw new AppError(400, "It's been a while since Palouse read that repo. Start again from its link.");
  // Their role may have changed since they read it.
  if (found.private) requireRole(ctx, "admin", "reviewer");
  const { id: _, createdBy: __, createdAt, ...source } = found;
  const [old] = await tx
    .delete(appSource)
    .where(and(eq(appSource.organizationId, ctx.organizationId), eq(appSource.appId, appId)))
    .returning();
  if (old?.repoId !== source.repoId || old.folder !== source.folder) {
    await forgetSeen(tx, { organizationId: ctx.organizationId, appId });
    await forgetPackages(tx, { organizationId: ctx.organizationId, appId });
  }
  const [row] = await tx
    .insert(appSource)
    .values({ ...source, appId, readAt: createdAt })
    .onConflictDoNothing()
    .returning({ appId: appSource.appId });
  if (!row) throw new AppError(409, "Another app is already registered from that repo and folder");
  await tx
    .update(app)
    .set({ sourceKind: "github" })
    .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId)));
  return found.detected;
}

export const sourceView = (row: typeof appSource.$inferSelect, builderTool: string) => ({
  ...refOf(row),
  readAt: row.readAt.toISOString(),
  problem: row.problem,
  check: row.checkState && { name: checkName(row.folder), state: row.checkState, required: row.checkRequired },
  builderEvidence: row.detected.builder.value === builderTool ? row.detected.builder.evidence : [],
});
