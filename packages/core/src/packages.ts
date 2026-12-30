import { schema, type Tx } from "@palouse/db";
import type { ScanReport } from "@palouse/sarif";
import type { AppPackages, ListedPackage, PackageSearch, UncheckedApp } from "@palouse/schemas";
import { versionRange } from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { chunks } from "./chunks.ts";
import { type Context, inTenant } from "./context.ts";
import { cycloneDx } from "./cyclonedx.ts";
import { AppError, notFound } from "./errors.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const { app, appPackage, packageList, person, scan } = schema;
const MAX_RESULTS = 500;
const MAX_VERSIONS = 5_000;

/** Python has several spellings for one package. */
const keyOf = (ecosystem: string, name: string) =>
  ecosystem === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name.toLowerCase();

/** Replaces the app's list. Only for a scan that made one, so the last good list stays after one that didn't. */
export async function recordPackages(
  tx: Tx,
  { organizationId, appId, id: scanId }: { organizationId: string; appId: string; id: string },
  { list, missing, cut }: NonNullable<ScanReport["packages"]>,
  listedAt: Date,
) {
  await forgetPackages(tx, { organizationId, appId });
  await tx.insert(packageList).values({ organizationId, appId, scanId, listedAt, missing, cut });
  for (const some of chunks(list)) {
    await tx
      .insert(appPackage)
      .values(some.map((p) => ({ ...p, organizationId, appId, nameKey: keyOf(p.ecosystem, p.name) })));
  }
}

/** The packages go with the list. */
export async function forgetPackages(tx: Tx, at: { organizationId: string; appId: string }) {
  await tx
    .delete(packageList)
    .where(and(eq(packageList.organizationId, at.organizationId), eq(packageList.appId, at.appId)));
}

/** The last scan of each app's code that ended, to tell whether its list is from that one. */
const lastScans = (tx: Tx, organizationId: string, appId?: string) =>
  tx
    .selectDistinctOn([scan.appId], { appId: scan.appId, id: scan.id })
    .from(scan)
    .where(
      and(
        eq(scan.organizationId, organizationId),
        eq(scan.kind, "code"),
        inArray(scan.status, ["done", "failed"]),
        appId ? eq(scan.appId, appId) : undefined,
      ),
    )
    .orderBy(scan.appId, desc(scan.createdAt));

async function load(tx: Tx, ctx: Context, appId: string) {
  // What an app uses hints at what's wrong with it, so only people who see its findings see this.
  const [found] = await tx
    .select({ id: app.id, name: app.name, list: packageList })
    .from(app)
    .leftJoin(packageList, and(eq(packageList.organizationId, app.organizationId), eq(packageList.appId, app.id)))
    .leftJoin(person, ownerJoin)
    .where(and(eq(app.organizationId, ctx.organizationId), eq(app.id, appId), visibleTo(ctx)));
  if (!found) throw notFound("App");
  return found;
}
const mine = (ctx: Context, appId: string) =>
  and(eq(appPackage.organizationId, ctx.organizationId), eq(appPackage.appId, appId));

async function summary(tx: Tx, ctx: Context, appId: string, list: typeof packageList.$inferSelect) {
  const [last] = await lastScans(tx, ctx.organizationId, appId);
  const [counts] = await tx
    .select({ total: count(), dev: sql<number>`count(*) filter (where ${appPackage.dev})`.mapWith(Number) })
    .from(appPackage)
    .where(mine(ctx, appId));
  return {
    listedAt: list.listedAt.toISOString(),
    isLatest: last?.id === list.scanId,
    total: counts?.total ?? 0,
    dev: counts?.dev ?? 0,
    missing: list.missing,
    cut: list.cut,
  };
}

/** What's known about an app's packages. Null until a scan has listed them. */
export function getAppPackages(ctx: Context, appId: string): Promise<AppPackages | null> {
  return inTenant(ctx, async (tx) => {
    const { list } = await load(tx, ctx, appId);
    return list && summary(tx, ctx, appId, list);
  });
}

export function exportPackages(ctx: Context, appId: string): Promise<{ name: string; listedAt: string; json: string }> {
  return inTenant(ctx, async (tx) => {
    const { list, ...found } = await load(tx, ctx, appId);
    if (!list) throw new AppError(409, "There's no list of packages for this app yet. Scan it first.");
    const about = await summary(tx, ctx, appId, list);
    const packages: ListedPackage[] = await tx.select().from(appPackage).where(mine(ctx, appId));
    return { name: found.name, listedAt: about.listedAt, json: cycloneDx(found, about, packages) };
  });
}

/**
 * Every app that uses a package. It also names the apps it can't answer for, because "nothing found" would
 * otherwise read as a pass.
 */
export function searchPackages(
  ctx: Context,
  by: { name: string; version?: string | undefined },
): Promise<PackageSearch> {
  const wanted = by.version ? versionRange(by.version) : null;
  if (by.version && !wanted) {
    throw new AppError(400, "Write the versions like 4.17.20, 4.17.x, <4.17.21 or >=1.0 <1.2.6");
  }
  const like = (column: string) => sql`${appPackage.nameKey} like ${`%${column.replace(/[\\%_]/g, "\\$&")}%`}`;
  const name = by.name.toLowerCase();
  const matches = or(like(name), and(eq(appPackage.ecosystem, "pypi"), like(keyOf("pypi", name))));
  const exact = sql`(${appPackage.nameKey} = ${name} or (${appPackage.ecosystem} = 'pypi' and ${appPackage.nameKey} = ${keyOf("pypi", name)}))`;
  return inTenant(ctx, async (tx) => {
    // The same apps that the Findings page covers.
    const covered = and(eq(app.organizationId, ctx.organizationId), isNull(app.retiredAt), visibleTo(ctx));
    const where = (more?: SQL) => and(eq(appPackage.organizationId, ctx.organizationId), matches, covered, more);
    const joined = and(eq(app.organizationId, appPackage.organizationId), eq(app.id, appPackage.appId));
    let picked: SQL | undefined;
    let more = false;
    const unsure = new Set<string>();
    if (wanted) {
      const versions = await tx
        .selectDistinct({ version: appPackage.version })
        .from(appPackage)
        .innerJoin(app, joined)
        .leftJoin(person, ownerJoin)
        .where(where())
        .limit(MAX_VERSIONS + 1);
      more = versions.length > MAX_VERSIONS;
      const fits = versions.slice(0, MAX_VERSIONS).flatMap(({ version }) => {
        const answer = wanted(version);
        // Such as the address of a repo. Leaving it out would read as "not affected".
        if (answer === null) unsure.add(version);
        return answer === false ? [] : [version];
      });
      picked = fits.length ? inArray(appPackage.version, fits) : sql`false`;
    }
    const rows = await tx
      .select({ found: appPackage, app: { id: app.id, name: app.name } })
      .from(appPackage)
      .innerJoin(app, joined)
      .leftJoin(person, ownerJoin)
      .where(where(picked))
      .orderBy(
        sql`${exact} desc`,
        asc(appPackage.nameKey),
        asc(app.name),
        asc(appPackage.path),
        asc(appPackage.version),
      )
      .limit(MAX_RESULTS + 1);

    const last = new Map((await lastScans(tx, ctx.organizationId)).map((s) => [s.appId, s.id]));
    const apps = await tx
      .select({ id: app.id, name: app.name, list: packageList })
      .from(app)
      .leftJoin(packageList, and(eq(packageList.organizationId, app.organizationId), eq(packageList.appId, app.id)))
      .leftJoin(person, ownerJoin)
      .where(covered)
      .orderBy(asc(app.name));
    const unchecked = apps.flatMap(({ id, name, list }): UncheckedApp[] => {
      if (!list) return [{ id, name, why: "none", listedAt: null }];
      const listedAt = list.listedAt.toISOString();
      if (last.get(id) !== list.scanId) return [{ id, name, why: "old", listedAt }];
      return list.missing.length || list.cut ? [{ id, name, why: "partial", listedAt }] : [];
    });
    return {
      results: rows.slice(0, MAX_RESULTS).map(({ found, app }) => ({
        app,
        ecosystem: found.ecosystem,
        name: found.name,
        version: found.version,
        path: found.path,
        direct: found.direct,
        dev: found.dev,
        unsure: unsure.has(found.version),
      })),
      more: more || rows.length > MAX_RESULTS,
      unchecked,
    };
  });
}
