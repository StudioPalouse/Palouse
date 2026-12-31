import { type Db, schema, type Tx, withScope } from "@palouse/db";
import type { GitHub, RepoSummary } from "@palouse/ingest";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { SCAN_AGAIN, SCAN_PULL, SCAN_PUSH } from "./auto-scans.ts";
import { missingPermissions, saveMissing } from "./github-checks.ts";
import { addJob, type Job } from "./jobs.ts";
import { notify } from "./notifications.ts";

const { app, appSource, member, pullRequest, scan, sourceConnection } = schema;

/**
 * What a message from GitHub is about. It only says where to look: a job asks GitHub how things are by then, so a
 * message that's late, out of order or made up can't put anything wrong in the database.
 */
export type GitHubNews = {
  /** GitHub's id for the message. It's the same when GitHub sends it again. */
  delivery: string;
  installationId: string;
  /** The repos it's about. Null when it's about the whole account. */
  repoIds: string[] | null;
  /** For new code: the branch it's on. Only compared with the ones that apps are linked to, never kept. */
  branch?: string;
  /** The number of the pull request that has the new code. The branch is the one it wants to change. */
  pull?: number;
  /** Someone pressed Re-run on GitHub. It's about this commit, and one scan of it when they picked one check. */
  again?: { commit: string; scanId?: string | undefined };
};
export const CHECK_CONNECTION = "check_github_connection";
export const CHECK_REPO = "check_github_repo";

/**
 * Adds a check for each customer that connected this account, and says how many. The jobs are kept for a week, and
 * GitHub lets one be sent again for 3 days at most, so the key is enough to do each one once.
 */
export async function takeGitHubNews(
  db: Db,
  { delivery, installationId, repoIds, branch, pull, again }: GitHubNews,
): Promise<number> {
  const connections = await withScope(db, { installationId }, (tx) =>
    tx
      .select({ id: sourceConnection.id, organizationId: sourceConnection.organizationId })
      .from(sourceConnection)
      .where(and(eq(sourceConnection.provider, "github"), eq(sourceConnection.installationId, installationId))),
  );
  let added = 0;
  for (const { id, organizationId } of connections) {
    await withScope(db, { organizationId }, async (tx) => {
      const add = async (type: string, payload: Record<string, string>, about: string) => {
        if (await addJob(tx, { organizationId, type, payload, key: `github:${delivery}:${about}` })) added++;
      };
      if (!repoIds) return add(CHECK_CONNECTION, { connectionId: id }, id);
      if (again) {
        const scans = await tx
          .selectDistinctOn([scan.appId, scan.kind, scan.pull], { id: scan.id })
          .from(scan)
          .where(
            and(
              eq(scan.organizationId, organizationId),
              inArray(scan.repoId, repoIds),
              eq(scan.commit, again.commit),
              ne(scan.kind, "outside"),
              again.scanId ? eq(scan.id, again.scanId) : undefined,
            ),
          )
          .orderBy(scan.appId, scan.kind, scan.pull, desc(scan.createdAt));
        for (const { id } of scans) await add(SCAN_AGAIN, { scanId: id }, id);
        return;
      }
      const wanted = new Set(repoIds);
      const linked = await tx
        .select({ appId: appSource.appId, repoId: appSource.repoId, branch: appSource.branch })
        .from(appSource)
        .where(and(eq(appSource.organizationId, organizationId), eq(appSource.provider, "github")));
      for (const { appId, ...source } of linked) {
        if (!wanted.has(source.repoId)) continue;
        if (branch === undefined) await add(CHECK_REPO, { connectionId: id, appId }, appId);
        else if (branch !== source.branch) continue;
        else if (pull === undefined) await add(SCAN_PUSH, { appId }, appId);
        else {
          const [row] = await tx
            .insert(pullRequest)
            .values({ organizationId, appId, number: pull, pushedAt: new Date() })
            .onConflictDoUpdate({
              target: [pullRequest.organizationId, pullRequest.appId, pullRequest.number],
              // Changes nothing. It's here so that the row comes back.
              set: { number: pull },
            })
            .returning({ id: pullRequest.id });
          if (row) await add(SCAN_PULL, { pullId: row.id }, row.id);
        }
      }
    });
  }
  return added;
}

const PALOUSE = { id: null, name: "Palouse" };
type Save = (tx: Tx) => Promise<unknown>;

/** Asks GitHub whether Palouse is still let in, and tells the admins once when it isn't. */
export async function checkConnection(db: Db, github: GitHub, job: Job): Promise<Save | undefined> {
  const organizationId = job.organizationId ?? "";
  const mine = and(
    eq(sourceConnection.organizationId, organizationId),
    eq(sourceConnection.id, job.payload.connectionId ?? ""),
  );
  const [found] = await withScope(db, { organizationId }, (tx) => tx.select().from(sourceConnection).where(mine));
  if (!found) return undefined;
  const missing = await missingPermissions(github, found.installationId);
  const works = missing !== null && (await github.canRead(found.installationId));
  return async (tx) => {
    if (missing) await saveMissing(tx, organizationId, found.id, missing);
    const [changed] = await tx
      .update(sourceConnection)
      .set({ removedAt: works ? null : new Date() })
      .where(and(mine, works ? sql`${sourceConnection.removedAt} is not null` : isNull(sourceConnection.removedAt)))
      .returning({ id: sourceConnection.id });
    if (!changed) return;
    await audit(
      tx,
      { organizationId, user: PALOUSE },
      {
        action: works ? "connection.restored" : "connection.lost",
        entity: { type: "connection", id: found.id, name: `GitHub: ${found.accountLogin}` },
      },
    );
    if (works) return;
    const admins = await tx
      .select({ id: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.role, "admin")));
    await notify(
      tx,
      organizationId,
      admins.map((a) => a.id),
      { type: "connection_removed", detail: found.accountLogin },
    );
  };
}

/** Asks GitHub what became of an app's repo: renamed, moved, made private, or out of reach. */
export async function checkRepo(db: Db, github: GitHub, job: Job): Promise<Save | undefined> {
  const organizationId = job.organizationId ?? "";
  const { appId = "", connectionId = "" } = job.payload;
  const mine = and(eq(appSource.organizationId, organizationId), eq(appSource.appId, appId));
  const [found] = await withScope(db, { organizationId }, (tx) =>
    tx
      .select({ source: appSource, name: app.name, installationId: sourceConnection.installationId })
      .from(appSource)
      .innerJoin(app, and(eq(app.organizationId, appSource.organizationId), eq(app.id, appSource.appId)))
      .innerJoin(
        sourceConnection,
        and(eq(sourceConnection.organizationId, appSource.organizationId), eq(sourceConnection.id, connectionId)),
      )
      .where(mine),
  );
  if (!found) return undefined;
  const { source, name, installationId } = found;
  const repo: RepoSummary | null = await github.repoById(source.repoId, installationId);
  // Its new name would tell people about a repo that nobody here was allowed to add.
  const problem = !repo ? "gone" : repo.private && !source.private ? "private" : null;
  const next = { problem, fullName: repo && !problem ? repo.fullName : source.fullName } as const;
  if (next.problem === source.problem && next.fullName === source.fullName) return undefined;
  return async (tx) => {
    const [changed] = await tx
      .update(appSource)
      .set(next)
      // Someone may have linked another repo in the meantime.
      .where(and(mine, eq(appSource.repoId, source.repoId)))
      .returning({ appId: appSource.appId });
    if (!changed) return;
    await audit(
      tx,
      { organizationId, user: PALOUSE },
      {
        action: "app.repo_changed",
        entity: { type: "app", id: appId, name },
        before: { repo: source.fullName, problem: source.problem },
        after: { repo: next.fullName, problem: next.problem },
      },
    );
  };
}
