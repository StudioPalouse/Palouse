import { schema, type Tx } from "@palouse/db";
import type {
  AiDetails,
  AiProfile,
  AiProfileInput,
  AiTool,
  AiTools,
  AiUsageInput,
  CreateCapabilityInput,
  RolloutStatus,
  UpdateCapabilityInput,
} from "@palouse/schemas";
import { and, asc, desc, eq } from "drizzle-orm";
import { aiEditorFor, seenAiRequests, systemForAi } from "./ai-access.ts";
import { aiRequestsOn } from "./ai-requests.ts";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { refuseSecrets } from "./secrets.ts";
import { shownSystems } from "./system-access.ts";

const { aiCapability, aiProfile, aiRequest, aiRollout, aiUsage, system, team } = schema;
type ProfileRow = typeof aiProfile.$inferSelect;
type UsageRow = typeof aiUsage.$inferSelect;
/** About a year of weekly counts. */
const USAGE_SHOWN = 52;
const DAY = 86_400_000;

const profileOf = (row: ProfileRow): AiProfile => ({
  riskLevel: row.riskLevel,
  approvedAt: row.approvedAt?.toISOString() ?? null,
  reviewDue: row.reviewDue,
  expectedUsers: row.expectedUsers,
  conditions: row.conditions,
  notes: row.notes,
});
/** Out of the seats that are paid for, or else the people it was expected to have. */
function adoptionOf(usage: UsageRow | undefined, expected: number | null) {
  const of = usage?.licensedSeats || expected;
  return usage && of ? Math.min(1, usage.activeUsers / of) : null;
}
const average = (numbers: number[]) =>
  numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : null;

export async function loadTools(tx: Tx, ctx: Context) {
  const rows = await tx
    .select({ profile: aiProfile, name: system.name, vendorName: system.vendorName, lifecycle: system.lifecycle })
    .from(aiProfile)
    .innerJoin(system, and(eq(system.organizationId, aiProfile.organizationId), eq(system.id, aiProfile.systemId)))
    .where(and(eq(aiProfile.organizationId, ctx.organizationId), shownSystems(ctx)))
    .orderBy(asc(system.name));
  const capabilities = await tx
    .select({ systemId: aiCapability.systemId, ruling: aiCapability.ruling })
    .from(aiCapability)
    .where(eq(aiCapability.organizationId, ctx.organizationId));
  const usage = await tx
    .selectDistinctOn([aiUsage.systemId])
    .from(aiUsage)
    .where(eq(aiUsage.organizationId, ctx.organizationId))
    .orderBy(aiUsage.systemId, desc(aiUsage.day));
  const rollouts = await tx
    .select({ systemId: aiRollout.systemId, status: aiRollout.status })
    .from(aiRollout)
    .where(eq(aiRollout.organizationId, ctx.organizationId));
  const today = new Date().toISOString().slice(0, 10);
  return rows.map(({ profile, ...on }) => {
    const id = profile.systemId;
    const latest = usage.find((u) => u.systemId === id);
    const ruled = (ruling: string) => capabilities.filter((c) => c.systemId === id && c.ruling === ruling).length;
    const at = (status: string) => rollouts.filter((r) => r.systemId === id && r.status === status).length;
    const tool: AiTool = {
      ...on,
      id,
      riskLevel: profile.riskLevel,
      approvedAt: profile.approvedAt?.toISOString() ?? null,
      reviewDue: profile.reviewDue,
      overdue: !!profile.reviewDue && profile.reviewDue < today,
      capabilities: {
        approved: ruled("approved"),
        restricted: ruled("restricted"),
        prohibited: ruled("prohibited"),
      },
      usage: latest ? { day: latest.day, activeUsers: latest.activeUsers, licensedSeats: latest.licensedSeats } : null,
      adoption: adoptionOf(latest, profile.expectedUsers),
      teams: { adopted: at("adopted"), piloting: at("piloting") },
    };
    return { tool, profile };
  });
}

export function listAiTools(ctx: Context): Promise<AiTools> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    const tools = (await loadTools(tx, ctx)).map((t) => t.tool);
    const requests = await tx
      .select({ status: aiRequest.status, createdAt: aiRequest.createdAt, decidedAt: aiRequest.decidedAt })
      .from(aiRequest)
      .where(seenAiRequests(ctx));
    // One that was withdrawn wasn't decided.
    const days = requests.flatMap((r) =>
      r.decidedAt && (r.status === "approved" || r.status === "rejected")
        ? [(r.decidedAt.getTime() - r.createdAt.getTime()) / DAY]
        : [],
    );
    const taken = average(days);
    return {
      tools,
      summary: {
        capabilities: tools.reduce((n, t) => n + t.capabilities.approved + t.capabilities.restricted, 0),
        openRequests: requests.filter((r) => r.status === "in_review" || r.status === "changes_requested").length,
        daysToDecide: taken === null ? null : Math.round(taken * 10) / 10,
        adoption: average(tools.flatMap((t) => (t.adoption === null ? [] : [t.adoption]))),
        overdue: tools.filter((t) => t.overdue).length,
      },
    };
  });
}

const on = (ctx: Context, systemId: string) => ({
  profile: and(eq(aiProfile.organizationId, ctx.organizationId), eq(aiProfile.systemId, systemId)),
  capability: and(eq(aiCapability.organizationId, ctx.organizationId), eq(aiCapability.systemId, systemId)),
  usage: and(eq(aiUsage.organizationId, ctx.organizationId), eq(aiUsage.systemId, systemId)),
  rollout: and(eq(aiRollout.organizationId, ctx.organizationId), eq(aiRollout.systemId, systemId)),
});

async function detail(tx: Tx, ctx: Context, id: string): Promise<AiDetails> {
  const [found] = await tx
    .select({ id: system.id })
    .from(system)
    .where(and(shownSystems(ctx), eq(system.id, id)));
  if (!found) throw notFound("System");
  const where = on(ctx, id);
  const canEdit = !ctx.token && (await aiEditorFor(tx, ctx))(id);
  const requests = await aiRequestsOn(tx, ctx, id);
  const [profile] = await tx.select().from(aiProfile).where(where.profile);
  if (!profile) return { canEdit, profile: null, capabilities: [], usage: [], adoption: null, rollouts: [], requests };
  const capabilities = await tx
    .select({
      id: aiCapability.id,
      name: aiCapability.name,
      ruling: aiCapability.ruling,
      notes: aiCapability.notes,
      requestId: aiCapability.requestId,
    })
    .from(aiCapability)
    .where(where.capability)
    .orderBy(asc(aiCapability.name), asc(aiCapability.id));
  const usage = await tx.select().from(aiUsage).where(where.usage).orderBy(desc(aiUsage.day)).limit(USAGE_SHOWN);
  const rollouts = await tx
    .select({ team: { id: team.id, name: team.name }, status: aiRollout.status, adoptedAt: aiRollout.adoptedAt })
    .from(team)
    .leftJoin(
      aiRollout,
      and(eq(aiRollout.organizationId, team.organizationId), eq(aiRollout.teamId, team.id), eq(aiRollout.systemId, id)),
    )
    .where(eq(team.organizationId, ctx.organizationId))
    .orderBy(asc(team.name));
  return {
    canEdit,
    profile: profileOf(profile),
    capabilities,
    usage: usage.map(({ id: usageId, day, activeUsers, licensedSeats }) => ({
      id: usageId,
      day,
      activeUsers,
      licensedSeats,
    })),
    adoption: adoptionOf(usage[0], profile.expectedUsers),
    rollouts: rollouts.map((r) => ({
      team: r.team,
      status: r.status ?? "not_started",
      adoptedAt: r.adoptedAt?.toISOString() ?? null,
    })),
    requests,
  };
}

export function getAiDetails(ctx: Context, id: string): Promise<AiDetails> {
  requireModule(ctx, "ai");
  return inTenant(ctx, (tx) => detail(tx, ctx, id));
}

const facts = ({ organizationId, systemId, approvedAt, createdAt, ...rest }: ProfileRow) => rest;
const WRITTEN = ["conditions", "notes"];

/** Only call with a system that's held, for someone who may change it. */
export async function writeProfile(
  tx: Tx,
  ctx: Context,
  { id, name }: { id: string; name: string },
  input: AiProfileInput,
) {
  refuseSecrets(input.conditions, input.notes);
  const [before] = await tx.select().from(aiProfile).where(on(ctx, id).profile);
  const [row] = await tx
    .insert(aiProfile)
    .values({ ...input, organizationId: ctx.organizationId, systemId: id })
    .onConflictDoUpdate({ target: [aiProfile.organizationId, aiProfile.systemId], set: input })
    .returning();
  if (!row) throw new Error("The details were not saved");
  const entity = { type: "system" as const, id, name };
  if (!before) {
    const { riskLevel, reviewDue } = row;
    await audit(tx, ctx, { action: "ai_tool.added", entity, after: { riskLevel, reviewDue } });
    return row;
  }
  const change = changesTo(facts(before), facts(row), WRITTEN);
  if (change) await audit(tx, ctx, { action: "ai_tool.updated", entity, ...change });
  return row;
}

/** Puts a system on the list of AI tools, or changes what's kept about it there. */
export function saveAiProfile(ctx: Context, id: string, input: AiProfileInput): Promise<AiDetails> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    await writeProfile(tx, ctx, await systemForAi(tx, ctx, id), input);
    return detail(tx, ctx, id);
  });
}

/** Takes it off the list. What it may be used for, its usage and its teams are kept, and come back if it's added again. */
export function removeAiProfile(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    const { name } = await systemForAi(tx, ctx, id);
    const [gone] = await tx.delete(aiProfile).where(on(ctx, id).profile).returning();
    if (!gone) throw notFound("AI tool");
    await audit(tx, ctx, { action: "ai_tool.removed", entity: { type: "system", id, name } });
  });
}

/** Holds a system that's on the list of AI tools. */
async function toolToEdit(tx: Tx, ctx: Context, id: string) {
  const found = await systemForAi(tx, ctx, id);
  const [profile] = await tx.select({ systemId: aiProfile.systemId }).from(aiProfile).where(on(ctx, id).profile);
  if (!profile) throw new AppError(400, "Add this system to your AI tools first");
  return { type: "system" as const, id, name: found.name };
}

export function addCapability(ctx: Context, id: string, input: CreateCapabilityInput): Promise<AiDetails> {
  requireModule(ctx, "ai");
  refuseSecrets(input.name, input.notes);
  return inTenant(ctx, async (tx) => {
    const entity = await toolToEdit(tx, ctx, id);
    const [row] = await tx
      .insert(aiCapability)
      .values({ ...input, organizationId: ctx.organizationId, systemId: id })
      .returning();
    if (!row) throw new Error("The use was not added");
    const after = { capabilityId: row.id, ruling: row.ruling };
    await audit(tx, ctx, { action: "ai_tool.capability_added", entity, after });
    return detail(tx, ctx, id);
  });
}

const oneCapability = (ctx: Context, systemId: string, id: string) =>
  and(on(ctx, systemId).capability, eq(aiCapability.id, id));

export function updateCapability(
  ctx: Context,
  id: string,
  capabilityId: string,
  input: UpdateCapabilityInput,
): Promise<AiDetails> {
  requireModule(ctx, "ai");
  refuseSecrets(input.name, input.notes);
  return inTenant(ctx, async (tx) => {
    const entity = await toolToEdit(tx, ctx, id);
    const where = oneCapability(ctx, id, capabilityId);
    const [before] = await tx.select().from(aiCapability).where(where);
    const [row] = await tx.update(aiCapability).set(input).where(where).returning();
    if (!before || !row) throw notFound("Use");
    const kept = ({ name, ruling, notes }: typeof row) => ({ name, ruling, notes });
    const change = changesTo(kept(before), kept(row), ["name", "notes"]);
    if (change) {
      await audit(tx, ctx, {
        action: "ai_tool.capability_updated",
        entity,
        before: change.before,
        after: { capabilityId, ...change.after },
      });
    }
    return detail(tx, ctx, id);
  });
}

export function removeCapability(ctx: Context, id: string, capabilityId: string): Promise<void> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    const entity = await toolToEdit(tx, ctx, id);
    const [gone] = await tx
      .delete(aiCapability)
      .where(oneCapability(ctx, id, capabilityId))
      .returning();
    if (!gone) throw notFound("Use");
    const before = { capabilityId, ruling: gone.ruling };
    await audit(tx, ctx, { action: "ai_tool.capability_removed", entity, before });
  });
}

/** A second count for the same day replaces the first. */
export function recordAiUsage(ctx: Context, id: string, input: AiUsageInput): Promise<AiDetails> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    const entity = await toolToEdit(tx, ctx, id);
    const [before] = await tx
      .select()
      .from(aiUsage)
      .where(and(on(ctx, id).usage, eq(aiUsage.day, input.day)));
    await tx
      .insert(aiUsage)
      .values({ ...input, organizationId: ctx.organizationId, systemId: id })
      .onConflictDoUpdate({ target: [aiUsage.organizationId, aiUsage.systemId, aiUsage.day], set: input });
    const { day, activeUsers, licensedSeats } = input;
    const was = before && { day, activeUsers: before.activeUsers, licensedSeats: before.licensedSeats };
    if (was?.activeUsers !== activeUsers || was.licensedSeats !== licensedSeats) {
      await audit(tx, ctx, {
        action: "ai_tool.usage_recorded",
        entity,
        ...(was ? { before: was } : {}),
        after: { day, activeUsers, licensedSeats },
      });
    }
    return detail(tx, ctx, id);
  });
}

export function removeAiUsage(ctx: Context, id: string, usageId: string): Promise<void> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    const entity = await toolToEdit(tx, ctx, id);
    const [gone] = await tx
      .delete(aiUsage)
      .where(and(on(ctx, id).usage, eq(aiUsage.id, usageId)))
      .returning();
    if (!gone) throw notFound("Usage");
    const { day, activeUsers, licensedSeats } = gone;
    await audit(tx, ctx, { action: "ai_tool.usage_removed", entity, before: { day, activeUsers, licensedSeats } });
  });
}

export function setAiRollout(ctx: Context, id: string, teamId: string, status: RolloutStatus): Promise<AiDetails> {
  requireModule(ctx, "ai");
  return inTenant(ctx, async (tx) => {
    const entity = await toolToEdit(tx, ctx, id);
    const [theirs] = await tx
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, teamId)))
      .for("key share");
    if (!theirs) throw notFound("Team");
    const [before] = await tx
      .select()
      .from(aiRollout)
      .where(and(on(ctx, id).rollout, eq(aiRollout.teamId, teamId)));
    const was = before?.status ?? "not_started";
    if (was === status) return detail(tx, ctx, id);
    const next = { status, adoptedAt: status === "adopted" ? new Date() : null };
    await tx
      .insert(aiRollout)
      .values({ ...next, organizationId: ctx.organizationId, systemId: id, teamId })
      .onConflictDoUpdate({ target: [aiRollout.organizationId, aiRollout.systemId, aiRollout.teamId], set: next });
    await audit(tx, ctx, {
      action: "ai_tool.rollout_changed",
      entity,
      before: { teamId, status: was },
      after: { teamId, status },
    });
    return detail(tx, ctx, id);
  });
}
