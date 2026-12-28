import { schema, type Tx } from "@palouse/db";
import { type CouncilStage, type CreateStageInput, STAGES_MAX, type UpdateStageInput } from "@palouse/schemas";
import { and, eq, inArray } from "drizzle-orm";
import { holdStages, seats, stages } from "./ai-access.ts";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { refuseSecrets } from "./secrets.ts";

const { aiCouncilMember, aiCouncilStage, aiRequestStep, member } = schema;
const one = (ctx: Context, id: string) =>
  and(eq(aiCouncilStage.organizationId, ctx.organizationId), eq(aiCouncilStage.id, id));

async function load(tx: Tx, ctx: Context): Promise<CouncilStage[]> {
  const people = await seats(tx, ctx);
  return (await stages(tx, ctx)).map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    rule: s.rule,
    lowestRisk: s.lowestRisk,
    members: people.filter((p) => p.stageId === s.id).map(({ id, name }) => ({ id, name })),
  }));
}

/** Everyone can see who decides. */
export function listCouncil(ctx: Context): Promise<CouncilStage[]> {
  requireModule(ctx, "ai");
  return inTenant(ctx, (tx) => load(tx, ctx));
}

/** Holds every stage, so two changes to the council take turns and a request can't be sent halfway through one. */
const change = <T>(ctx: Context, run: (tx: Tx, all: Awaited<ReturnType<typeof holdStages>>) => Promise<T>) => {
  requireModule(ctx, "ai");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => run(tx, await holdStages(tx, ctx, "update")));
};

/** Puts exactly these people in the stage. Returns who was there and who is now, by account. */
async function setMembers(tx: Tx, ctx: Context, stageId: string, memberIds: string[]) {
  const wanted = [...new Set(memberIds)];
  const people = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, ctx.organizationId), inArray(member.id, wanted)))
    .orderBy(member.id)
    .for("key share");
  if (people.length < wanted.length) throw new AppError(400, "Choose people from the Members page");
  const gone = await tx
    .delete(aiCouncilMember)
    .where(and(eq(aiCouncilMember.organizationId, ctx.organizationId), eq(aiCouncilMember.stageId, stageId)))
    .returning();
  if (people.length) {
    await tx
      .insert(aiCouncilMember)
      .values(people.map((p) => ({ organizationId: ctx.organizationId, stageId, userId: p.userId })));
  }
  return { before: gone.map((g) => g.userId).sort(), after: people.map((p) => p.userId).sort() };
}

const facts = (row: typeof aiCouncilStage.$inferSelect, memberUserIds: string[]) => ({
  name: row.name,
  description: row.description,
  rule: row.rule,
  lowestRisk: row.lowestRisk,
  memberUserIds,
});
const WRITTEN = ["name", "description"];

export function createStage(ctx: Context, input: CreateStageInput): Promise<{ id: string }> {
  const { memberIds = [], ...fields } = input;
  refuseSecrets(input.name, input.description);
  return change(ctx, async (tx, all) => {
    if (all.length >= STAGES_MAX) throw new AppError(409, `${STAGES_MAX} stages is the most a council can have.`);
    const position = Math.max(0, ...all.map((s) => s.position)) + 1;
    const [row] = await tx
      .insert(aiCouncilStage)
      .values({ ...fields, position, organizationId: ctx.organizationId })
      .returning();
    if (!row) throw new Error("The stage was not created");
    const { after } = await setMembers(tx, ctx, row.id, memberIds);
    await audit(tx, ctx, {
      action: "ai_stage.created",
      entity: { type: "ai_stage", id: row.id },
      after: { rule: row.rule, lowestRisk: row.lowestRisk, memberUserIds: after },
    });
    return { id: row.id };
  });
}

/** Requests that are waiting keep the rule and the name they started with. Who decides follows the council as it is now. */
export function updateStage(ctx: Context, id: string, input: UpdateStageInput): Promise<{ id: string }> {
  const { memberIds, ...fields } = input;
  refuseSecrets(input.name, input.description);
  return change(ctx, async (tx, all) => {
    const current = all.find((s) => s.id === id);
    if (!current) throw notFound("Stage");
    const [row] = Object.keys(fields).length
      ? await tx.update(aiCouncilStage).set(fields).where(one(ctx, id)).returning()
      : [current];
    if (!row) throw notFound("Stage");
    const people = memberIds ? await setMembers(tx, ctx, id, memberIds) : { before: [], after: [] };
    const changed = changesTo(facts(current, people.before), facts(row, people.after), WRITTEN);
    if (changed) await audit(tx, ctx, { action: "ai_stage.updated", entity: { type: "ai_stage", id }, ...changed });
    return { id };
  });
}

/** Requests that are waiting in it go to the admins. */
export function deleteStage(ctx: Context, id: string): Promise<void> {
  return change(ctx, async (tx, all) => {
    if (!all.some((s) => s.id === id)) throw notFound("Stage");
    await tx
      .update(aiRequestStep)
      .set({ stageId: null })
      .where(and(eq(aiRequestStep.organizationId, ctx.organizationId), eq(aiRequestStep.stageId, id)));
    await tx.delete(aiCouncilStage).where(one(ctx, id));
    await audit(tx, ctx, { action: "ai_stage.deleted", entity: { type: "ai_stage", id } });
  });
}

export function orderStages(ctx: Context, ids: string[]): Promise<void> {
  return change(ctx, async (tx, all) => {
    const before = all.map((s) => s.id);
    if (ids.length !== before.length || !before.every((id) => ids.includes(id))) {
      throw new AppError(409, "Someone just changed the stages. Look at them again, then try once more.");
    }
    if (ids.every((id, i) => id === before[i])) return;
    for (const [i, id] of ids.entries()) {
      await tx
        .update(aiCouncilStage)
        .set({ position: i + 1 })
        .where(one(ctx, id));
    }
    await audit(tx, ctx, {
      action: "ai_council.reordered",
      entity: { type: "ai_council", id: ctx.organizationId },
      before: { stageIds: before },
      after: { stageIds: ids },
    });
  });
}
