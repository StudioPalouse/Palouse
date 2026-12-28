import { schema, type Tx } from "@palouse/db";
import type { PersonRef } from "@palouse/schemas";
import { and, asc, eq } from "drizzle-orm";
import { type Context, requireModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { ifOn } from "./submission-access.ts";
import { ownedSystemIds, shownSystems } from "./system-access.ts";

const { aiCouncilMember, aiCouncilStage, aiRequest, member, system, user } = schema;

/** Everyone sees every request, so nobody asks for the same tool twice. Every query that shows one starts from this. */
export const seenAiRequests = (ctx: Context) => and(eq(aiRequest.organizationId, ctx.organizationId), ifOn(ctx, "ai"));

/** Everyone in a stage who's still in the organization. `id` is of the membership. */
export const seats = (tx: Tx, ctx: Context) =>
  tx
    .select({ stageId: aiCouncilMember.stageId, userId: aiCouncilMember.userId, id: member.id, name: user.name })
    .from(aiCouncilMember)
    .innerJoin(
      member,
      and(eq(member.organizationId, aiCouncilMember.organizationId), eq(member.userId, aiCouncilMember.userId)),
    )
    .innerJoin(user, eq(user.id, aiCouncilMember.userId))
    .where(eq(aiCouncilMember.organizationId, ctx.organizationId))
    .orderBy(asc(user.name), asc(member.id));

/** All of them, in the order they decide. `held` keeps them as they are until the change is saved. */
export const stages = (tx: Tx, ctx: Context) =>
  tx
    .select()
    .from(aiCouncilStage)
    .where(eq(aiCouncilStage.organizationId, ctx.organizationId))
    .orderBy(asc(aiCouncilStage.position), asc(aiCouncilStage.id));
export const holdStages = (tx: Tx, ctx: Context, strength: "share" | "update") =>
  tx
    .select()
    .from(aiCouncilStage)
    .where(eq(aiCouncilStage.organizationId, ctx.organizationId))
    .orderBy(asc(aiCouncilStage.id))
    .for(strength)
    .then((rows) => rows.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1)));

/** Says whether this person may edit what's kept about AI tools: admins, the council, and a system's owners. */
export async function aiEditorFor(tx: Tx, ctx: Context) {
  if (ctx.role === "admin") return () => true;
  const [seat] = await tx
    .select({ stageId: aiCouncilMember.stageId })
    .from(aiCouncilMember)
    .where(and(eq(aiCouncilMember.organizationId, ctx.organizationId), eq(aiCouncilMember.userId, ctx.user.id)))
    .limit(1);
  if (seat) return () => true;
  const owned = await ownedSystemIds(tx, ctx);
  return (systemId: string) => owned.has(systemId);
}

/** Holds a system for a change to what AI governance keeps about it. */
export async function systemForAi(tx: Tx, ctx: Context, id: string): Promise<PersonRef> {
  requireModule(ctx, "ai");
  const [row] = await tx
    .select({ id: system.id, name: system.name })
    .from(system)
    .where(and(shownSystems(ctx), eq(system.id, id)))
    .for("update");
  if (!row) throw notFound("System");
  if (!(await aiEditorFor(tx, ctx))(id)) {
    throw new AppError(403, "Only admins, the AI council and this system's owners can change this");
  }
  return row;
}
