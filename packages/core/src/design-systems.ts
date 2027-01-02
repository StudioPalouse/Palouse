import { createHash } from "node:crypto";
import { schema, type Tx } from "@palouse/db";
import {
  type CreateDesignSystemInput,
  DESIGN_FILES_MAX,
  DESIGN_IMAGE_MAX,
  DESIGN_IMAGE_TYPES,
  DESIGN_SYSTEMS_MAX,
  type DesignSystem,
  type DesignSystemContent,
  type DesignSystemInUse,
  type DesignSystemPage,
  type DesignSystemVersion,
  designChanges,
  designSystemContent,
  isUnchanged,
  type PublishDesignSystemInput,
  type SaveDesignDraftInput,
  STARTER_DESIGN_SYSTEM,
  type TeamDesignSystemInput,
  type UpdateDesignSystemInput,
} from "@palouse/schemas";
import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { type Image, imageType } from "./logos.ts";
import { refuseSecrets } from "./secrets.ts";
import { svgProblem } from "./svg.ts";

const { designSystem, designSystemFile, designSystemVersion, team, user } = schema;
type Row = typeof designSystem.$inferSelect;
type Organization = Pick<Context, "organizationId">;
const GONE = "Someone who has left";
const LIST = 200;

/** Only a person who is an admin. Nobody builds with a draft, so an agent may not hear of one either. */
function adminOnly(ctx: Context) {
  requireRole(ctx, "admin");
  if (ctx.token) throw new AppError(403, "A person has to do this in Palouse");
}
const seesDrafts = (ctx: Context) => ctx.role === "admin" && !ctx.token;
const read = (content: unknown): DesignSystemContent => designSystemContent.parse(content);
const words = (c: DesignSystemContent) => [
  c.rules,
  ...c.tokens.flatMap((t) => [t.name, t.value, t.purpose]),
  ...c.images.flatMap((i) => [i.name, i.purpose]),
  ...c.components.flatMap((x) => [x.name, x.purpose, x.avoid, x.replaces]),
];

const here = ({ organizationId }: Organization, id?: string) =>
  and(
    eq(designSystem.organizationId, organizationId),
    isNull(designSystem.deletedAt),
    id ? eq(designSystem.id, id) : undefined,
  );
const isLive = and(
  eq(designSystemVersion.organizationId, designSystem.organizationId),
  eq(designSystemVersion.designSystemId, designSystem.id),
  eq(designSystemVersion.version, designSystem.version),
);
/** Writes take turns, so there's always one default and the limit holds. */
const lock = (tx: Tx, { organizationId }: Organization) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`design-systems:${organizationId}`}, 0))`);

async function held(tx: Tx, ctx: Context, id: string): Promise<Row> {
  await lock(tx, ctx);
  const [row] = await tx.select().from(designSystem).where(here(ctx, id)).for("update");
  if (!row) throw notFound("Design system");
  return row;
}

async function load(tx: Tx, ctx: Context, id?: string) {
  const rows = await tx
    .select({ row: designSystem, live: designSystemVersion })
    .from(designSystem)
    .leftJoin(designSystemVersion, isLive)
    .where(here(ctx, id))
    .orderBy(desc(designSystem.isDefault), asc(designSystem.name), asc(designSystem.id));
  const teams = await tx
    .select({ id: team.id, name: team.name, on: team.designSystemId, pinned: team.designSystemVersion })
    .from(team)
    .where(and(eq(team.organizationId, ctx.organizationId), isNotNull(team.designSystemId)))
    .orderBy(asc(team.name));
  return rows.map(({ row, live }) => {
    const content = live && read(live.content);
    const view: DesignSystem = {
      id: row.id,
      name: row.name,
      isDefault: row.isDefault,
      version: row.version,
      tokens: content?.tokens.length ?? 0,
      publishedAt: live?.publishedAt.toISOString() ?? null,
      teams: teams.flatMap((t) => (t.on === row.id ? [{ id: t.id, name: t.name, pinned: t.pinned }] : [])),
      hasDraft: seesDrafts(ctx) && row.draft !== null,
    };
    return { row, view, content };
  });
}

/** Until something is published there's nothing to follow, so only admins see one that's being set up. */
export const listDesignSystems = (ctx: Context): Promise<DesignSystem[]> =>
  inTenant(ctx, async (tx) =>
    (await load(tx, ctx)).map((d) => d.view).filter((d) => d.version !== null || seesDrafts(ctx)),
  );

const versionsOf = (tx: Tx, ctx: Context, id: string, version?: number) =>
  tx
    .select({ row: designSystemVersion, by: user.name })
    .from(designSystemVersion)
    .leftJoin(user, eq(user.id, designSystemVersion.publishedBy))
    .where(
      and(
        eq(designSystemVersion.organizationId, ctx.organizationId),
        eq(designSystemVersion.designSystemId, id),
        version === undefined ? undefined : eq(designSystemVersion.version, version),
      ),
    )
    .orderBy(desc(designSystemVersion.version))
    .limit(LIST);
const refOf = ({ row, by }: Awaited<ReturnType<typeof versionsOf>>[number]) => ({
  version: row.version,
  note: row.note,
  publishedBy: by ?? GONE,
  publishedAt: row.publishedAt.toISOString(),
});

async function page(tx: Tx, ctx: Context, id: string): Promise<DesignSystemPage> {
  const [found] = await load(tx, ctx, id);
  if (!found || (found.view.version === null && !seesDrafts(ctx))) throw notFound("Design system");
  const { row, view, content } = found;
  const [by] = row.draftBy ? await tx.select({ name: user.name }).from(user).where(eq(user.id, row.draftBy)) : [];
  return {
    ...view,
    content,
    draft:
      seesDrafts(ctx) && row.draft && row.draftAt
        ? {
            content: read(row.draft),
            revision: row.draftRevision,
            savedBy: by?.name ?? GONE,
            savedAt: row.draftAt.toISOString(),
          }
        : null,
    versions: (await versionsOf(tx, ctx, id)).map(refOf),
  };
}
export const getDesignSystem = (ctx: Context, id: string) => inTenant(ctx, (tx) => page(tx, ctx, id));

export const getDesignSystemVersion = (ctx: Context, id: string, version: number): Promise<DesignSystemVersion> =>
  inTenant(ctx, async (tx) => {
    await page(tx, ctx, id);
    const [found] = await versionsOf(tx, ctx, id, version);
    if (!found) throw notFound("Version");
    return { ...refOf(found), content: read(found.row.content) };
  });

const entity = ({ id, name }: { id: string; name: string }) => ({ type: "design_system" as const, id, name });
async function refuseTaken(tx: Tx, ctx: Context, name: string, id?: string) {
  const all = await tx.select({ id: designSystem.id, name: designSystem.name }).from(designSystem).where(here(ctx));
  if (all.some((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase())) {
    throw new AppError(409, "There's already a design system with that name");
  }
  return all.length;
}

/** Starts as a draft. The first one is the default, which does nothing until it's published. */
export function createDesignSystem(ctx: Context, { name, start }: CreateDesignSystemInput): Promise<DesignSystemPage> {
  adminOnly(ctx);
  refuseSecrets(name);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const others = await refuseTaken(tx, ctx, name);
    if (others >= DESIGN_SYSTEMS_MAX) {
      throw new AppError(409, `You can have ${DESIGN_SYSTEMS_MAX} design systems. Delete one first.`);
    }
    const [row] = await tx
      .insert(designSystem)
      .values({
        organizationId: ctx.organizationId,
        name,
        isDefault: others === 0,
        draft: start === "starter" ? STARTER_DESIGN_SYSTEM : { tokens: [], rules: "", images: [], components: [] },
        draftRevision: 1,
        draftBy: ctx.user.id,
        draftAt: new Date(),
      })
      .returning();
    if (!row) throw new Error("The design system was not created");
    await audit(tx, ctx, { action: "design_system.created", entity: entity(row), after: { start } });
    return page(tx, ctx, row.id);
  });
}

export function updateDesignSystem(ctx: Context, id: string, input: UpdateDesignSystemInput) {
  adminOnly(ctx);
  refuseSecrets(input.name ?? "");
  return inTenant(ctx, async (tx) => {
    const before = await held(tx, ctx, id);
    const name = input.name ?? before.name;
    const isDefault = input.isDefault ?? before.isDefault;
    if (name === before.name && isDefault === before.isDefault) return page(tx, ctx, id);
    await refuseTaken(tx, ctx, name, id);
    if (isDefault && !before.isDefault) {
      // Teams that follow the default would be left with nothing.
      if (before.version === null) throw new AppError(409, "Publish it first. Then you can make it the default.");
      await tx.update(designSystem).set({ isDefault: false }).where(here(ctx));
    }
    await tx.update(designSystem).set({ name, isDefault }).where(here(ctx, id));
    await audit(tx, ctx, {
      action: "design_system.updated",
      entity: entity({ id, name }),
      before: { name: before.name, isDefault: before.isDefault },
      after: { name, isDefault },
    });
    return page(tx, ctx, id);
  });
}

const CHANGED = "Someone else changed this draft while you were editing. Reload the page to see it.";

/** One draft at a time. It counts for nobody, so it isn't in the log until it's published. */
export function saveDesignDraft(ctx: Context, id: string, { content, revision }: SaveDesignDraftInput) {
  adminOnly(ctx);
  refuseSecrets(...words(content));
  return inTenant(ctx, async (tx) => {
    const row = await held(tx, ctx, id);
    if ((row.draft ? row.draftRevision : null) !== revision) throw new AppError(409, CHANGED);
    const files = [...new Set(content.images.map((i) => i.id))];
    const known = await tx
      .select({ id: designSystemFile.id })
      .from(designSystemFile)
      .where(
        and(
          eq(designSystemFile.organizationId, ctx.organizationId),
          eq(designSystemFile.designSystemId, id),
          inArray(designSystemFile.id, files),
        ),
      );
    if (known.length < files.length) throw new AppError(400, "One of the files isn't here. Add it again.");
    await tx
      .update(designSystem)
      .set({ draft: content, draftRevision: row.draftRevision + 1, draftBy: ctx.user.id, draftAt: new Date() })
      .where(here(ctx, id));
    return page(tx, ctx, id);
  });
}

export function discardDesignDraft(ctx: Context, id: string): Promise<DesignSystemPage> {
  adminOnly(ctx);
  return inTenant(ctx, async (tx) => {
    const row = await held(tx, ctx, id);
    if (row.version === null) throw new AppError(409, "Nothing is published yet. Delete the design system instead.");
    await tx.update(designSystem).set({ draft: null, draftBy: null, draftAt: null }).where(here(ctx, id));
    return page(tx, ctx, id);
  });
}

/** Makes the draft the next version. Going back is the same: save an old version as the draft, then publish it. */
export function publishDesignSystem(ctx: Context, id: string, { revision, note }: PublishDesignSystemInput) {
  adminOnly(ctx);
  refuseSecrets(note);
  return inTenant(ctx, async (tx) => {
    const row = await held(tx, ctx, id);
    if (!row.draft || row.draftRevision !== revision) throw new AppError(409, CHANGED);
    const content = read(row.draft);
    if (!content.tokens.length && !content.rules && !content.images.length && !content.components.length) {
      throw new AppError(400, "Add a token, a usage rule, a component or a logo first");
    }
    const [live] = row.version === null ? [] : await versionsOf(tx, ctx, id, row.version);
    const changes = designChanges(live ? read(live.row.content) : null, content);
    if (isUnchanged(changes)) throw new AppError(409, "This draft is the same as the published version");
    const version = (row.version ?? 0) + 1;
    await tx.insert(designSystemVersion).values({
      ...{ organizationId: ctx.organizationId, designSystemId: id, version, content, note },
      publishedBy: ctx.user.id,
      publishedAt: new Date(),
    });
    await tx.update(designSystem).set({ version, draft: null, draftBy: null, draftAt: null }).where(here(ctx, id));
    await audit(tx, ctx, {
      action: "design_system.published",
      entity: entity(row),
      ...(row.version === null ? {} : { before: { version: row.version } }),
      after: {
        version,
        tokensAdded: changes.added.length,
        tokensChanged: changes.changed.length,
        tokensRemoved: changes.removed.length,
        rulesChanged: changes.rules,
        componentsAdded: changes.components.added.length,
        componentsChanged: changes.components.changed.length,
        componentsRemoved: changes.components.removed.length,
        filesAdded: changes.images.added.length,
        filesChanged: changes.images.changed.length,
        filesRemoved: changes.images.removed.length,
      },
    });
    return page(tx, ctx, id);
  });
}

/** Adds a file, to name in the draft. The same file again is the one that's there. */
export async function addDesignFile(ctx: Context, id: string, dataUrl: string): Promise<{ id: string }> {
  adminOnly(ctx);
  const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  if (image.length > DESIGN_IMAGE_MAX) throw new AppError(400, "Use a file of 1 MB or less");
  // Whatever starts like text with tags is judged as an SVG, so one with a problem hears what it is.
  const drawn = /^(\xef\xbb\xbf)?\s*</.test(image.subarray(0, 200).toString("latin1"));
  const contentType = DESIGN_IMAGE_TYPES.find((t) => t === (drawn ? "image/svg+xml" : imageType(image)));
  if (!contentType) throw new AppError(400, "Use a PNG, SVG or WebP file");
  if (drawn) {
    const problem = svgProblem(image);
    if (problem) throw new AppError(400, `This SVG can't be used. ${problem}.`);
    refuseSecrets(image.toString("utf8"));
  }
  const sha256 = createHash("sha256").update(image).digest("hex");
  return inTenant(ctx, async (tx) => {
    const row = await held(tx, ctx, id);
    const mine = and(eq(designSystemFile.organizationId, ctx.organizationId), eq(designSystemFile.designSystemId, id));
    const [same] = await tx
      .select({ id: designSystemFile.id })
      .from(designSystemFile)
      .where(and(mine, eq(designSystemFile.sha256, sha256)));
    if (same) return same;
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(designSystemFile).where(mine);
    if (n >= DESIGN_FILES_MAX) {
      throw new AppError(409, `This design system has had ${DESIGN_FILES_MAX} files. Add a new one to go on.`);
    }
    const [added] = await tx
      .insert(designSystemFile)
      .values({
        ...{ organizationId: ctx.organizationId, designSystemId: id, contentType, sha256, image },
        addedBy: ctx.user.id,
      })
      .returning({ id: designSystemFile.id });
    if (!added) throw new Error("The file was not stored");
    await audit(tx, ctx, {
      action: "design_system.file_added",
      entity: entity(row),
      after: { fileId: added.id, contentType },
    });
    return added;
  });
}

/** Everyone can have one that a published version names. Only admins have the others. */
export const getDesignFile = (ctx: Context, id: string, fileId: string): Promise<Image> =>
  inTenant(ctx, async (tx) => {
    const published = tx
      .select({ version: designSystemVersion.version })
      .from(designSystemVersion)
      .where(
        and(
          eq(designSystemVersion.organizationId, ctx.organizationId),
          eq(designSystemVersion.designSystemId, id),
          sql`${designSystemVersion.content}->'images' @> ${JSON.stringify([{ id: fileId }])}::jsonb`,
        ),
      );
    const [found] = await tx
      .select({ contentType: designSystemFile.contentType, image: designSystemFile.image })
      .from(designSystemFile)
      .innerJoin(
        designSystem,
        and(
          eq(designSystem.organizationId, designSystemFile.organizationId),
          eq(designSystem.id, designSystemFile.designSystemId),
        ),
      )
      .where(and(here(ctx, id), eq(designSystemFile.id, fileId), seesDrafts(ctx) ? undefined : exists(published)));
    if (!found) throw notFound("File");
    return found;
  });

/** Its versions stay. Teams that chose it get the default again. */
export function deleteDesignSystem(ctx: Context, id: string): Promise<void> {
  adminOnly(ctx);
  return inTenant(ctx, async (tx) => {
    const row = await held(tx, ctx, id);
    if (row.isDefault && (await load(tx, ctx)).length > 1) {
      throw new AppError(409, "This is the default. Make another one the default first.");
    }
    const teams = await tx
      .update(team)
      .set({ designSystemId: null, designSystemVersion: null })
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.designSystemId, id)))
      .returning({ id: team.id });
    await tx
      .update(designSystem)
      .set({ deletedAt: new Date(), isDefault: false, draft: null, draftBy: null, draftAt: null })
      .where(here(ctx, id));
    await audit(tx, ctx, {
      action: "design_system.deleted",
      entity: entity(row),
      before: { version: row.version, teamIds: teams.map((t) => t.id) },
    });
  });
}

/** Which one a team builds with, and whether it follows the newest version. */
export function setTeamDesignSystem(ctx: Context, teamId: string, input: TeamDesignSystemInput): Promise<void> {
  adminOnly(ctx);
  return inTenant(ctx, async (tx) => {
    await lock(tx, ctx);
    const mine = and(eq(team.organizationId, ctx.organizationId), eq(team.id, teamId));
    const [before] = await tx.select().from(team).where(mine).for("update");
    if (!before) throw notFound("Team");
    const { designSystemId, version } = input;
    const nameOf = async (id: string | null) => {
      if (!id) return null;
      const [found] = await tx.select({ name: designSystem.name }).from(designSystem).where(here(ctx, id));
      return found?.name ?? null;
    };
    if (designSystemId) {
      const [live] = await tx.select().from(designSystem).where(here(ctx, designSystemId));
      if (!live) throw new AppError(400, "Choose a design system from the list");
      if (live.version === null) throw new AppError(409, "Publish it first. Then teams can use it.");
      if (version && version > live.version) throw new AppError(400, "There's no such version");
    }
    if (before.designSystemId === designSystemId && before.designSystemVersion === version) return;
    await tx.update(team).set({ designSystemId, designSystemVersion: version }).where(mine);
    await audit(tx, ctx, {
      action: "team.design_system_changed",
      entity: { type: "team", id: teamId, name: before.name },
      before: { designSystem: await nameOf(before.designSystemId), version: before.designSystemVersion },
      after: { designSystem: await nameOf(designSystemId), version },
    });
  });
}

/** What an app of this team is built with: the team's choice, or the organization's default. */
export async function designSystemFor(
  tx: Tx,
  ctx: Organization,
  teamId: string | null | undefined,
): Promise<DesignSystemInUse | null> {
  const [choice] = teamId
    ? await tx
        .select({ id: team.designSystemId, version: team.designSystemVersion })
        .from(team)
        .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, teamId)))
    : [];
  const [found] = await tx
    .select()
    .from(designSystem)
    .where(and(here(ctx), choice?.id ? eq(designSystem.id, choice.id) : eq(designSystem.isDefault, true)));
  if (!found || found.version === null) return null;
  const version = (choice?.id && choice.version) || found.version;
  const [row] = await tx
    .select({ content: designSystemVersion.content })
    .from(designSystemVersion)
    .where(
      and(
        eq(designSystemVersion.organizationId, ctx.organizationId),
        eq(designSystemVersion.designSystemId, found.id),
        eq(designSystemVersion.version, version),
      ),
    );
  return row ? { id: found.id, name: found.name, version, newest: found.version, content: read(row.content) } : null;
}
