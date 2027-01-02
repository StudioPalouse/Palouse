import { schema, type Tx } from "@palouse/db";
import { DEFAULT_POLICY, inWords, policySchema } from "@palouse/policy";
import {
  type BuildContext,
  type BuildContextInput,
  type BuildParts,
  type BuildTarget,
  type SystemNote,
  systemKey,
  writeBuildContext,
} from "@palouse/schemas";
import { and, eq, inArray, sql } from "drizzle-orm";
import { type Context, inTenant } from "./context.ts";
import { designSystemFor } from "./design-systems.ts";
import { AppError, notFound } from "./errors.ts";
import { currentRules } from "./release.ts";
import { withoutSecrets } from "./secrets.ts";
import { appToBuild, standardsThatApply } from "./standards.ts";
import { shownSystems } from "./system-access.ts";
import { needsByApp } from "./system-needs.ts";

const { app, system, team } = schema;
const isId = (text: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text);

/** By its id or its whole name. Never by part of one, because this may not tell anyone which apps there are. */
async function findApp(tx: Tx, ctx: Context, wanted: string) {
  const rows = await tx
    .select({ id: app.id, name: app.name })
    .from(app)
    .where(
      and(
        eq(app.organizationId, ctx.organizationId),
        isId(wanted) ? eq(app.id, wanted) : eq(sql`lower(${app.name})`, wanted.toLowerCase()),
      ),
    )
    .limit(2);
  if (rows.length > 1) throw new AppError(409, "More than one app has that name. Use its id, from its address.");
  if (!rows[0]) throw notFound("App");
  return rows[0];
}

/** Null when there's no such team. */
async function findTeam(tx: Tx, ctx: Context, wanted: string) {
  const [found] = await tx
    .select({ id: team.id })
    .from(team)
    .where(
      and(
        eq(team.organizationId, ctx.organizationId),
        isId(wanted) ? eq(team.id, wanted) : eq(sql`lower(${team.name})`, wanted.toLowerCase()),
      ),
    );
  return found?.id ?? null;
}

/** Everything that goes into it, for an app that's here or one that isn't yet. */
export async function partsFor(tx: Tx, ctx: Context, input: BuildContextInput) {
  const { organizationId } = ctx;
  const about = input.app ? await findApp(tx, ctx, input.app) : null;
  let target: BuildTarget;
  let unknownSystems: string[] = [];
  let unknownTeam: string | null = null;
  let systems: { id: string; name: string; needsApproval: boolean; approvalNote: string }[];
  const columns = {
    id: system.id,
    name: system.name,
    nameKey: system.nameKey,
    needsApproval: system.needsApproval,
    approvalNote: system.approvalNote,
  };
  if (about) {
    target = await appToBuild(tx, ctx, about.id);
    const ids = target.systems?.map((s) => s.id) ?? [];
    systems = await tx
      .select(columns)
      .from(system)
      .where(and(shownSystems(ctx), inArray(system.id, ids)));
  } else {
    const keys = new Map(input.systems?.map((name) => [systemKey(name), name]));
    const found = await tx
      .select(columns)
      .from(system)
      .where(and(shownSystems(ctx), inArray(system.nameKey, [...keys.keys()])));
    systems = found;
    unknownSystems = [...keys].flatMap(([key, name]) => (found.some((s) => s.nameKey === key) ? [] : [name]));
    const teamId = input.team ? await findTeam(tx, ctx, input.team) : null;
    // Agents guess at names. What may be for this team still comes along, the same as when they name none.
    if (input.team && !teamId) unknownTeam = input.team;
    target = {
      riskTier: input.riskTier,
      teamId: teamId ?? undefined,
      builderTool: input.builderTool,
      systems: input.systems && found.map((s) => ({ id: s.id })),
    };
  }
  const { riskTier } = target;
  if (!riskTier) throw new AppError(400, "Name an app, or say which risk tier it will have");
  const live = await currentRules(tx, organizationId);
  const needs = about && (await needsByApp(tx, organizationId, [about.id]))(about.id);
  const notes = systems
    .map(
      ({ id, name, needsApproval, approvalNote }): SystemNote => ({
        ...{ id, name, needsApproval, approvalNote },
        state: needs ? (needs.get(id)?.state ?? "reason") : null,
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  const design = await designSystemFor(tx, ctx, target.teamId);
  const parts: BuildParts = {
    riskTier,
    // The ones stored may be older than the newest setting. This fills in what was left out.
    rules: { version: live?.version ?? null, words: inWords(live ? policySchema.parse(live.rules) : DEFAULT_POLICY) },
    systems: notes,
    designSystem: design,
    standards: await standardsThatApply(tx, ctx, target),
  };
  return { parts, about: { app: about, riskTier, systems: notes.map((n) => n.name), unknownSystems, unknownTeam } };
}

/**
 * What to know before building an app that's here, or one that isn't yet. Holds no finding and no person, and only
 * what's published: a suggestion that waits is never in it.
 */
export function getBuildContext(ctx: Context, input: BuildContextInput): Promise<BuildContext> {
  return inTenant(ctx, async (tx) => {
    const { parts, about } = await partsFor(tx, ctx, input);
    const { text, policies, leftOut } = writeBuildContext(parts);
    const { rules, designSystem: design } = parts;
    return {
      about,
      text: withoutSecrets(text),
      versions: {
        releaseRules: rules.version,
        policies,
        designSystem: design && { id: design.id, name: design.name, version: design.version },
      },
      leftOut,
    };
  });
}
