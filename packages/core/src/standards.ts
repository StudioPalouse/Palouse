import { schema, type Tx } from "@palouse/db";
import {
  type AskedCheck,
  type BuildTarget,
  type ChecksPreview,
  checkText,
  createStandardInput,
  isNamed,
  isPackageCheck,
  isRequired,
  MAX_CHECK_NAMES,
  mergeStandard,
  type NewProposal,
  type NewStandard,
  type NewStandardVersion,
  PROPOSALS_MAX,
  type PreviewChecksInput,
  previewChecksInput,
  requiredTooLong,
  STARTER_STANDARDS,
  type Standard,
  type StandardContent,
  type StandardPage,
  type StandardProposal,
  type StandardProposalDetail,
  type StandardResult,
  type StandardVersion,
  standardApplies,
  standardChanges,
  standardContent,
} from "@palouse/schemas";
import { and, asc, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { audit, diff } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { refuseSecrets } from "./secrets.ts";
import { isOpen } from "./standing.ts";
import { shownSystems } from "./system-access.ts";
import { usesOf } from "./system-needs.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const {
  app,
  appPackage,
  finding,
  member,
  packageList,
  person,
  scan,
  standard,
  standardProposal,
  standardVersion,
  system,
  team,
  user,
} = schema;
type Published = typeof standardVersion.$inferSelect;
type Proposal = typeof standardProposal.$inferSelect;
const MAX = 100;
const LIST = 200;
const GONE = "Someone who has left";
const decider = alias(user, "decider");

/** Older versions don't have every field. This fills them in, and puts them in the same order to compare. */
const read = (row: Pick<Published, "content">) => standardContent.parse(row.content);
const contentOf = ({ note, proposalId, ...content }: NewStandard): StandardContent => content;

/** Every text that someone typed. */
const words = (c: StandardContent) => [
  ...[c.title, c.topic, c.guidance],
  ...[...c.use, ...c.avoid].flatMap((x) => [x.name, x.package, x.note]),
  ...c.checks.flatMap((x) => x.names),
];

const idsIn = (contents: StandardContent[]) => ({
  teams: contents.flatMap((c) => [...c.appliesTo.teamIds, ...(c.owner?.kind === "team" ? [c.owner.id] : [])]),
  people: contents.flatMap((c) => (c.owner?.kind === "person" ? [c.owner.id] : [])),
  systems: contents.flatMap((c) => c.appliesTo.systemIds),
});

/** What the ids stand for. One that isn't in it was deleted, or isn't this organization's. */
async function namesOf(tx: Tx, ctx: Context, contents: StandardContent[]): Promise<Record<string, string>> {
  const ids = idsIn(contents);
  const [teams, people, systems] = [
    await tx
      .select({ id: team.id, name: team.name })
      .from(team)
      .where(and(eq(team.organizationId, ctx.organizationId), inArray(team.id, ids.teams))),
    await tx
      .select({ id: person.id, name: person.name })
      .from(person)
      .where(and(eq(person.organizationId, ctx.organizationId), inArray(person.id, ids.people))),
    await tx
      .select({ id: system.id, name: system.name })
      .from(system)
      .where(and(shownSystems(ctx), inArray(system.id, ids.systems))),
  ];
  return Object.fromEntries([...teams, ...people, ...systems].map((r) => [r.id, r.name]));
}
const pickNames = (names: Record<string, string>, content: StandardContent) => {
  const { teams, people, systems } = idsIn([content]);
  return Object.fromEntries([...teams, ...people, ...systems].flatMap((id) => (names[id] ? [[id, names[id]]] : [])));
};

/** Refuses an id that isn't there. One that was in the live version already may stay, or a deletion would lock it. */
async function checkIds(tx: Tx, ctx: Context, content: StandardContent, live?: StandardContent) {
  const names = await namesOf(tx, ctx, [content]);
  const before = live ? Object.values(idsIn([live])).flat() : [];
  const { teams, people, systems } = idsIn([content]);
  const lost = (ids: string[]) => ids.some((id) => !names[id] && !before.includes(id));
  if (lost(teams)) throw new AppError(400, "One of the teams isn't there anymore. Choose another.");
  if (lost(people)) throw new AppError(400, "The owner isn't on the list of people anymore. Choose another.");
  if (lost(systems)) throw new AppError(400, "One of the systems isn't there anymore. Choose another.");
}

/** What's in the log. Who and what it's for as ids, because an entry can't be changed later. */
const logged = (c: StandardContent) => ({
  ...{ title: c.title, topic: c.topic, guidance: c.guidance, required: c.required },
  use: c.use.map((x) => x.name),
  avoid: c.avoid.map((x) => x.name),
  ownerId: c.owner?.kind === "person" ? c.owner.id : null,
  ownerTeamId: c.owner?.kind === "team" ? c.owner.id : null,
  riskTiers: c.appliesTo.riskTiers,
  teamIds: c.appliesTo.teamIds,
  builderTools: c.appliesTo.builderTools,
  data: c.appliesTo.data,
  systemIds: c.appliesTo.systemIds,
  checks: c.checks.map((x) => `${checkText(x)} (${x.severity})`),
});

function personOnly(ctx: Context) {
  if (ctx.token) throw new AppError(403, "A person has to do this in Palouse");
}

const isLive = and(
  eq(standardVersion.organizationId, standard.organizationId),
  eq(standardVersion.standardId, standard.id),
  eq(standardVersion.version, standard.version),
);
const here = (ctx: Pick<Context, "organizationId">, id?: string) =>
  and(
    eq(standard.organizationId, ctx.organizationId),
    isNull(standard.deletedAt),
    id ? eq(standard.id, id) : undefined,
  );

const view = (id: string, row: Published, names: Record<string, string>): Standard => {
  const content = read(row);
  return {
    ...content,
    id,
    version: row.version,
    updatedAt: row.publishedAt.toISOString(),
    names: pickNames(names, content),
  };
};

/** The published ones. A suggestion that waits is never in here. */
async function live(tx: Tx, ctx: Context): Promise<Standard[]> {
  const rows = await tx
    .select({ id: standard.id, row: standardVersion })
    .from(standard)
    .innerJoin(standardVersion, isLive)
    .where(here(ctx));
  const names = await namesOf(
    tx,
    ctx,
    rows.map((r) => read(r.row)),
  );
  return rows
    .map((r) => view(r.id, r.row, names))
    .sort((a, b) => a.title.localeCompare(b.title, "en") || (a.id < b.id ? -1 : 1));
}

export const listStandards = (ctx: Context): Promise<Standard[]> =>
  inTenant(ctx, async (tx) => {
    const all = await live(tx, ctx);
    if (ctx.token?.scope !== "build-context") return all;
    // That scope says how to build here, and nothing about people.
    return all.map((s) =>
      s.owner?.kind === "person"
        ? { ...s, owner: null, names: Object.fromEntries(Object.entries(s.names).filter(([id]) => id !== s.owner?.id)) }
        : s,
    );
  });

/**
 * The standards for something that's being built: an app that's here, or one that isn't yet. Everything that needs
 * to know asks this, so files, checks and agents can't disagree. `unsure` can't be judged from what's known.
 */
export async function standardsThatApply(
  tx: Tx,
  ctx: Context,
  about: { appId: string } | BuildTarget,
): Promise<{ applies: Standard[]; unsure: Standard[] }> {
  const target = "appId" in about ? await appToBuild(tx, ctx, about.appId) : about;
  const all = (await live(tx, ctx)).map((s) => ({ s, answer: standardApplies(s, target) }));
  const those = (wanted: "yes" | "unsure") => all.flatMap(({ s, answer }) => (answer === wanted ? [s] : []));
  return { applies: those("yes"), unsure: those("unsure") };
}

/** What Palouse knows about an app that can decide which standards are for it. */
export async function appToBuild(tx: Tx, { organizationId }: Organization, appId: string): Promise<BuildTarget> {
  const [found] = await targetsOf(tx, organizationId, appId);
  if (!found) throw notFound("App");
  return found.target;
}
type Organization = Pick<Context, "organizationId">;
/** The same for one app, or for every app that's in use. */
async function targetsOf(tx: Tx, organizationId: string, appId?: string) {
  const apps = await tx
    .select({
      id: app.id,
      name: app.name,
      riskTier: app.riskTier,
      teamId: app.teamId,
      builderTool: app.builderTool,
    })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), appId ? eq(app.id, appId) : isNull(app.retiredAt)))
    .orderBy(asc(app.name), asc(app.id));
  // Also what a scan found in the code and nobody has answered yet. How sensitive that is isn't known.
  const uses = Map.groupBy(await usesOf(tx, organizationId, { appIds: apps.map((a) => a.id) }), (u) => u.appId);
  return apps.map(({ id, name, builderTool, ...about }) => ({
    app: { id, name },
    target: {
      ...about,
      builderTool: builderTool as BuildTarget["builderTool"],
      systems: (uses.get(id) ?? []).map((u) => ({ id: u.systemId, classification: u.classification ?? undefined })),
    },
  }));
}

/**
 * What a scan of this app has to look for, as the policies are now. `unsure` has checks too, but something that isn't
 * known about the app decides whether they're for it. The scan says so.
 */
export async function checksFor(
  tx: Tx,
  organization: Organization,
  appId: string,
): Promise<{ checks: AskedCheck[]; unsure: string[] }> {
  const rows = await tx
    .select({ id: standard.id, row: standardVersion })
    .from(standard)
    .innerJoin(standardVersion, isLive)
    .where(here(organization))
    .orderBy(asc(standard.id));
  const all = rows.map(({ id, row }) => ({ id, version: row.version, content: read(row) }));
  const some = all.filter((s) => s.content.checks.length);
  if (!some.length) return { checks: [], unsure: [] };
  const target = await appToBuild(tx, organization, appId);
  const answers = some.map((s) => ({ ...s, answer: standardApplies(s.content, target) }));
  return {
    checks: answers.flatMap(({ id, version, content: { title, guidance, checks }, answer }) =>
      answer === "yes" ? checks.map((c) => ({ ...c, standardId: id, version, title, guidance })) : [],
    ),
    unsure: answers.flatMap(({ content, answer }) => (answer === "unsure" ? [content.title] : [])),
  };
}

/**
 * Which apps a policy's checks would find something in, before anyone publishes it. It only knows the packages that the
 * last scans listed. An app without a complete list is unknown, and never fine.
 */
export function previewChecks(ctx: Context, input: PreviewChecksInput): Promise<ChecksPreview> {
  requireRole(ctx, "admin");
  personOnly(ctx);
  const { appliesTo, checks: all } = previewChecksInput.parse(input);
  const checks = all.filter((c) => isPackageCheck(c.kind));
  return inTenant(ctx, async (tx) => {
    const answers = (await targetsOf(tx, ctx.organizationId)).map((t) => ({
      ...t,
      answer: standardApplies({ appliesTo }, t.target),
    }));
    const apps = answers.flatMap(({ app: a, answer }) => (answer === "yes" ? [a] : []));
    const ids = apps.map((a) => a.id);
    const names = [...new Set(checks.flatMap((c) => c.names))];
    const matches = names.flatMap((name) => {
      const start = name.replace(/\*$/, "").toLowerCase();
      return [start, start.replace(/[-_.]+/g, "-")].map((key) =>
        name.endsWith("*")
          ? sql`${appPackage.nameKey} like ${`${key.replace(/[\\%_]/g, "\\$&")}%`}`
          : eq(appPackage.nameKey, key),
      );
    });
    const found =
      ids.length && names.length
        ? await tx
            .selectDistinct({
              appId: appPackage.appId,
              name: appPackage.name,
              ecosystem: appPackage.ecosystem,
              direct: appPackage.direct,
              dev: appPackage.dev,
            })
            .from(appPackage)
            .where(
              and(eq(appPackage.organizationId, ctx.organizationId), inArray(appPackage.appId, ids), or(...matches)),
            )
        : [];
    const lists = ids.length
      ? await tx
          .select({ appId: packageList.appId, missing: packageList.missing, cut: packageList.cut })
          .from(packageList)
          .where(and(eq(packageList.organizationId, ctx.organizationId), inArray(packageList.appId, ids)))
      : [];
    const byApp = Map.groupBy(found, (f) => f.appId);
    const complete = new Set(lists.filter((l) => !l.missing.length && !l.cut).map((l) => l.appId));
    const results = apps.map((a) => {
      const has = byApp.get(a.id) ?? [];
      const named = (list: string[], p: (typeof has)[number]) =>
        list.some((n) => isNamed(n, p.name, p.ecosystem === "pypi"));
      const what = checks.flatMap((c) => {
        const those = has.filter((p) => named(c.names, p));
        if (!isRequired(c.kind)) return those.filter((p) => !(p.dev && p.direct === false)).map((p) => p.name);
        if (those.some((p) => p.direct !== false) || !complete.has(a.id)) return [];
        return [`missing ${c.names.join(" or ")}`];
      });
      return { app: a, what: [...new Set(what)].sort() };
    });
    return {
      apps: apps.length,
      unsure: answers.filter((a) => a.answer === "unsure").length,
      breaks: results.filter((r) => r.what.length),
      unknown: checks.length ? results.filter((r) => !r.what.length && !complete.has(r.app.id)).map((r) => r.app) : [],
      later: checks.length < all.length,
    };
  });
}

/** Which apps break each policy, or couldn't be checked for it. Members only see the apps they added or own. */
export function listStandardResults(ctx: Context): Promise<StandardResult[]> {
  return inTenant(ctx, async (tx) => {
    const standardId = sql<string>`${finding.standard}->>'id'`;
    const mine = and(isNull(app.retiredAt), visibleTo(ctx));
    const rows = await tx
      .select({ standardId, id: app.id, name: app.name, findings: count() })
      .from(finding)
      .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
      .leftJoin(person, ownerJoin)
      .where(and(eq(finding.organizationId, ctx.organizationId), eq(finding.category, "standards"), isOpen, mine))
      .groupBy(standardId, app.id, app.name);
    const scans = await tx
      .selectDistinctOn([scan.appId], { id: app.id, name: app.name, standards: scan.standards })
      .from(scan)
      .innerJoin(app, and(eq(app.organizationId, scan.organizationId), eq(app.id, scan.appId)))
      .leftJoin(person, ownerJoin)
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          eq(scan.kind, "code"),
          inArray(scan.status, ["done", "failed"]),
          mine,
        ),
      )
      .orderBy(scan.appId, desc(scan.createdAt));
    const results = new Map<string, StandardResult>();
    const at = (s: string, { id, name }: { id: string; name: string }) => {
      const key = `${s} ${id}`;
      const one = results.get(key) ?? { standardId: s, app: { id, name }, findings: 0, unchecked: false };
      results.set(key, one);
      return one;
    };
    for (const r of rows) at(r.standardId, r).findings = r.findings;
    for (const s of scans) for (const u of s.standards?.unchecked ?? []) at(u.id, s).unchecked = true;
    return [...results.values()].sort((a, b) => a.app.name.localeCompare(b.app.name, "en"));
  });
}

async function versionsOf(tx: Tx, ctx: Context, standardId: string, version?: number) {
  return tx
    .select({ row: standardVersion, by: user.name })
    .from(standardVersion)
    .leftJoin(user, eq(user.id, standardVersion.publishedBy))
    .where(
      and(
        eq(standardVersion.organizationId, ctx.organizationId),
        eq(standardVersion.standardId, standardId),
        version === undefined ? undefined : eq(standardVersion.version, version),
      ),
    )
    .orderBy(desc(standardVersion.version))
    .limit(LIST);
}
const publisher = (row: Published, by: string | null) => (row.publishedBy ? (by ?? GONE) : null);

export const getStandard = (ctx: Context, id: string): Promise<StandardPage> =>
  inTenant(ctx, async (tx) => page(tx, ctx, id));

async function page(tx: Tx, ctx: Context, id: string): Promise<StandardPage> {
  const found = await liveOne(tx, ctx, id);
  const versions = await versionsOf(tx, ctx, id);
  return {
    warning: ctx.role === "admin" ? requiredTooLong(await live(tx, ctx)) : null,
    ...view(id, found, await namesOf(tx, ctx, [read(found)])),
    versions: versions.map(({ row, by }) => ({
      version: row.version,
      title: read(row).title,
      note: row.note,
      publishedBy: publisher(row, by),
      publishedAt: row.publishedAt.toISOString(),
    })),
  };
}

export const getStandardVersion = (ctx: Context, id: string, version: number): Promise<StandardVersion> =>
  inTenant(ctx, async (tx) => {
    await liveOne(tx, ctx, id);
    const [found] = await versionsOf(tx, ctx, id, version);
    if (!found) throw notFound("Version");
    const content = read(found.row);
    return {
      ...content,
      version,
      note: found.row.note,
      publishedBy: publisher(found.row, found.by),
      publishedAt: found.row.publishedAt.toISOString(),
      names: await namesOf(tx, ctx, [content]),
    };
  });

/** `hold` keeps others from publishing or deleting it until this is done. */
async function liveOne(tx: Tx, ctx: Context, id: string, hold = false): Promise<Published> {
  const own = tx.select({ version: standard.version }).from(standard).where(here(ctx, id));
  const [found] = await (hold ? own.for("update") : own);
  if (!found) throw notFound("Policy");
  const [row] = await versionsOf(tx, ctx, id, found.version);
  if (!row) throw new Error("The live version of a standard is missing");
  return row.row;
}

/** Stores the next version and makes it count. `before` is empty for the first one. */
async function store(
  tx: Tx,
  ctx: Context,
  id: string,
  before: Published | null,
  { content, note, proposalId }: { content: StandardContent; note: string; proposalId?: string | undefined },
) {
  const version = (before?.version ?? 0) + 1;
  const [row] = await tx
    .insert(standardVersion)
    .values({
      ...{ organizationId: ctx.organizationId, standardId: id, version, content, note },
      proposalId: proposalId ?? null,
      publishedBy: ctx.user.id,
      publishedAt: new Date(),
    })
    .returning();
  if (!row) throw new Error("The version was not stored");
  if (before) await tx.update(standard).set({ version }).where(here(ctx, id));
  if (proposalId) await close(tx, ctx, proposalId, { state: "published", standardId: id });
  const about = { version, ...(proposalId ? { proposalId } : {}) };
  const changed = diff(before ? logged(read(before)) : {}, logged(content));
  await audit(tx, ctx, {
    action: before ? "standard.updated" : "standard.created",
    entity: { type: "standard", id, name: content.title },
    ...(before ? { before: { ...changed?.before, version: before.version } } : {}),
    after: before ? { ...changed?.after, ...about } : { ...logged(content), ...about },
  });
}

async function add(tx: Tx, ctx: Context, input: NewStandard) {
  const [row] = await tx
    .insert(standard)
    .values({ organizationId: ctx.organizationId, version: 1 })
    .returning({ id: standard.id });
  if (!row) throw new Error("The standard was not created");
  await store(tx, ctx, row.id, null, { ...input, content: contentOf(input) });
  return row.id;
}

/** They all go along with every scan, so there's a limit to what they can name together. */
async function checkRoom(tx: Tx, ctx: Context, content: StandardContent, id?: string) {
  const namesIn = (c: StandardContent) => c.checks.reduce((n, x) => n + x.names.length, 0);
  if (!namesIn(content)) return;
  const others = (await live(tx, ctx)).filter((s) => s.id !== id);
  if (others.reduce((n, s) => n + namesIn(s), namesIn(content)) > MAX_CHECK_NAMES) {
    throw new AppError(
      409,
      `The checks of all policies can name ${MAX_CHECK_NAMES} things together. Take some out, or use a star, such as @aws-sdk/*.`,
    );
  }
}

/** The examples someone picked while setting up. */
export async function addStarters(tx: Tx, ctx: Context, keys: string[]) {
  for (const { key, ...s } of STARTER_STANDARDS)
    if (keys.includes(key)) await add(tx, ctx, createStandardInput.parse(s));
}

/** Writes and suggestions both take turns, so the limits hold. */
const lock = (tx: Tx, ctx: Context) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`standards:${ctx.organizationId}`}, 0))`);

export function createStandard(ctx: Context, input: NewStandard): Promise<StandardPage> {
  requireRole(ctx, "admin");
  personOnly(ctx);
  refuseSecrets(...words(input), input.note);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(standard).where(here(ctx));
    if (n >= MAX) throw new AppError(409, `You can have ${MAX} policies. Combine or delete some first.`);
    if (input.proposalId) await waiting(tx, ctx, input.proposalId, null);
    await checkIds(tx, ctx, contentOf(input));
    await checkRoom(tx, ctx, contentOf(input));
    return page(tx, ctx, await add(tx, ctx, input));
  });
}

/** Makes a new version. Going back to an old one does the same, with the old text. */
export function publishStandard(ctx: Context, id: string, input: NewStandardVersion): Promise<StandardPage> {
  requireRole(ctx, "admin");
  personOnly(ctx);
  refuseSecrets(...words(input), input.note);
  const { basedOn, ...rest } = input;
  const content = contentOf(rest);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const before = await liveOne(tx, ctx, id, true);
    if (before.version !== basedOn) {
      throw new AppError(409, "Someone else changed this policy while you were editing. Reload the page to see it.");
    }
    if (input.proposalId) await waiting(tx, ctx, input.proposalId, id);
    if (!standardChanges(read(before), content).length) {
      if (input.proposalId) throw new AppError(409, "The policy says this already. Decline the suggestion instead.");
      return page(tx, ctx, id);
    }
    await checkIds(tx, ctx, content, read(before));
    await checkRoom(tx, ctx, content, id);
    await store(tx, ctx, id, before, { content, note: input.note, proposalId: input.proposalId });
    return page(tx, ctx, id);
  });
}

export function deleteStandard(ctx: Context, id: string) {
  requireRole(ctx, "admin");
  personOnly(ctx);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const content = read(await liveOne(tx, ctx, id, true));
    await tx.update(standard).set({ deletedAt: new Date() }).where(here(ctx, id));
    const left = await tx
      .select({ id: standardProposal.id })
      .from(standardProposal)
      .where(
        and(
          eq(standardProposal.organizationId, ctx.organizationId),
          eq(standardProposal.standardId, id),
          eq(standardProposal.state, "waiting"),
        ),
      );
    for (const p of left) await close(tx, ctx, p.id, { state: "declined", decisionNote: "The policy was deleted." });
    await audit(tx, ctx, {
      action: "standard.deleted",
      entity: { type: "standard", id, name: content.title },
      before: { guidance: content.guidance },
    });
  });
}

const proposals = (tx: Tx, ctx: Context, id?: string) =>
  tx
    .select({
      row: standardProposal,
      by: user.name,
      decidedBy: decider.name,
      live: standardVersion,
      deletedAt: standard.deletedAt,
    })
    .from(standardProposal)
    .leftJoin(
      standard,
      and(eq(standard.organizationId, standardProposal.organizationId), eq(standard.id, standardProposal.standardId)),
    )
    .leftJoin(standardVersion, isLive)
    .leftJoin(user, eq(user.id, standardProposal.proposedBy))
    .leftJoin(decider, eq(decider.id, standardProposal.decidedBy))
    .where(
      and(
        eq(standardProposal.organizationId, ctx.organizationId),
        id ? eq(standardProposal.id, id) : undefined,
        // It's nobody else's business until it's published.
        ctx.role === "admin" ? undefined : eq(standardProposal.proposedBy, ctx.user.id),
      ),
    )
    .orderBy(desc(sql`${standardProposal.state} = 'waiting'`), desc(standardProposal.createdAt))
    .limit(LIST);
type Selected = Awaited<ReturnType<typeof proposals>>[number];

const proposalView = (ctx: Context, { row, by, decidedBy, live: now }: Selected): StandardProposal => ({
  id: row.id,
  standard: { id: row.standardId, title: read(now ?? row).title },
  state: row.state,
  reason: row.reason,
  proposedBy: by ?? GONE,
  agent: row.agent,
  isYours: row.proposedBy === ctx.user.id,
  basedOn: row.basedOn,
  createdAt: row.createdAt.toISOString(),
  decision: row.decidedAt && {
    by: decidedBy ?? GONE,
    note: row.decisionNote,
    at: row.decidedAt.toISOString(),
  },
});

/** Admins see everyone's. Everyone else sees their own. Never for agents: it's untrusted text until it's published. */
export function listProposals(ctx: Context): Promise<StandardProposal[]> {
  personOnly(ctx);
  return inTenant(ctx, async (tx) => (await proposals(tx, ctx)).map((p) => proposalView(ctx, p)));
}

async function proposalPage(tx: Tx, ctx: Context, id: string): Promise<StandardProposalDetail> {
  const [found] = await proposals(tx, ctx, id);
  if (!found) throw notFound("Suggestion");
  const { row } = found;
  const suggested = read(row);
  const [from] = row.standardId && row.basedOn ? await versionsOf(tx, ctx, row.standardId, row.basedOn) : [];
  const base = from ? read(from.row) : null;
  const now =
    found.live && base && !found.deletedAt ? { version: found.live.version, content: read(found.live) } : null;
  const compared = base && now ? mergeStandard(base, now.content, suggested) : null;
  return {
    ...proposalView(ctx, found),
    suggested,
    base,
    live: now,
    merged: compared?.merged ?? suggested,
    since: compared?.since ?? [],
    conflicts: compared?.conflicts ?? [],
    names: await namesOf(tx, ctx, [suggested, ...(base ? [base] : []), ...(now ? [now.content] : [])]),
  };
}
export function getProposal(ctx: Context, id: string): Promise<StandardProposalDetail> {
  personOnly(ctx);
  return inTenant(ctx, (tx) => proposalPage(tx, ctx, id));
}

/** Anyone can suggest, and so can an agent for them, once a tool or a route lets it. It changes nothing by itself. */
export function proposeStandard(
  ctx: Context,
  { standardId, basedOn, content, reason }: NewProposal,
): Promise<{ id: string }> {
  refuseSecrets(...words(content), reason);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const mine = eq(standardProposal.proposedBy, ctx.user.id);
    const [{ all, own } = { all: 0, own: 0 }] = await tx
      .select({ all: count(), own: sql<number>`count(*) filter (where ${mine})`.mapWith(Number) })
      .from(standardProposal)
      .where(and(eq(standardProposal.organizationId, ctx.organizationId), eq(standardProposal.state, "waiting")));
    if (own >= PROPOSALS_MAX.person) {
      throw new AppError(409, `You have ${PROPOSALS_MAX.person} suggestions waiting. Wait for an answer first.`);
    }
    if (all >= PROPOSALS_MAX.organization) {
      throw new AppError(409, "Too many suggestions are waiting. Ask an admin to answer some first.");
    }
    let from: StandardContent | undefined;
    if (standardId !== null && basedOn !== null) {
      const now = await liveOne(tx, ctx, standardId);
      const [base] = basedOn === now.version ? [{ row: now }] : await versionsOf(tx, ctx, standardId, basedOn);
      if (!base) throw new AppError(400, "There's no such version of this policy");
      from = read(base.row);
      if (!standardChanges(from, content).length) throw new AppError(400, "This doesn't change anything");
    }
    await checkIds(tx, ctx, content, from);
    const [row] = await tx
      .insert(standardProposal)
      .values({
        ...{ organizationId: ctx.organizationId, standardId, basedOn, content, reason },
        proposedBy: ctx.user.id,
        agent: ctx.token?.name.replace(/^agent: /, "") ?? null,
      })
      .returning();
    if (!row) throw new Error("The suggestion wasn't saved");
    await logProposal(tx, ctx, row, "standard.proposed", from?.title);
    const admins = await tx
      .select({ id: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, ctx.organizationId), eq(member.role, "admin")));
    await notify(
      tx,
      ctx.organizationId,
      admins.map((a) => a.id).filter((id) => id !== ctx.user.id),
      { type: "standard_proposed", standardProposalId: row.id, detail: from?.title ?? null },
    );
    return { id: row.id };
  });
}

/** Without its words: they're untrusted, and an entry can't be changed later. */
async function logProposal(tx: Tx, ctx: Context, row: Proposal, action: string, title?: string) {
  let name = title;
  if (name === undefined && row.standardId) {
    const [found] = await versionsOf(tx, ctx, row.standardId);
    name = found && read(found.row).title;
  }
  await audit(tx, ctx, {
    action,
    entity: { type: "standard", id: row.standardId ?? row.id, name: name ?? "A new policy" },
    after: { proposalId: row.id },
  });
}

/** Holds a suggestion that nobody has answered yet. `standardId` is what it has to be about. */
async function waiting(tx: Tx, ctx: Context, id: string, standardId?: string | null): Promise<Proposal> {
  const [row] = await tx
    .select()
    .from(standardProposal)
    .where(and(eq(standardProposal.organizationId, ctx.organizationId), eq(standardProposal.id, id)))
    .for("update");
  if (!row) throw notFound("Suggestion");
  if (row.state !== "waiting") throw new AppError(409, "This suggestion has an answer already. Reload the page.");
  if (standardId !== undefined && row.standardId !== standardId) {
    throw new AppError(400, "This suggestion is about another policy");
  }
  return row;
}

/** Answers a suggestion, and tells whoever sent it. */
async function close(tx: Tx, ctx: Context, id: string, to: Partial<Proposal> & Pick<Proposal, "state">) {
  const [row] = await tx
    .update(standardProposal)
    .set({ ...to, decidedBy: ctx.user.id, decidedAt: new Date() })
    .where(and(eq(standardProposal.organizationId, ctx.organizationId), eq(standardProposal.id, id)))
    .returning();
  if (!row || row.proposedBy === ctx.user.id) return;
  await notify(tx, ctx.organizationId, [row.proposedBy], {
    type: row.state === "published" ? "standard_published" : "standard_declined",
    standardProposalId: id,
    detail: read(row).title,
  });
}

export function declineProposal(ctx: Context, id: string, { note }: { note: string }): Promise<StandardProposalDetail> {
  requireRole(ctx, "admin");
  personOnly(ctx);
  refuseSecrets(note);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const row = await waiting(tx, ctx, id);
    await close(tx, ctx, id, { state: "declined", decisionNote: note });
    await logProposal(tx, ctx, row, "standard.proposal_declined");
    return proposalPage(tx, ctx, id);
  });
}

/** Only for whoever sent it. */
export function withdrawProposal(ctx: Context, id: string): Promise<StandardProposalDetail> {
  personOnly(ctx);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const row = await waiting(tx, ctx, id);
    if (row.proposedBy !== ctx.user.id) throw notFound("Suggestion");
    await close(tx, ctx, id, { state: "withdrawn" });
    await logProposal(tx, ctx, row, "standard.proposal_withdrawn");
    return proposalPage(tx, ctx, id);
  });
}
