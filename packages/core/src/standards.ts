import { schema, type Tx } from "@palouse/db";
import { STARTER_STANDARDS, type Standard, type StandardInput } from "@palouse/schemas";
import { and, asc, count, eq } from "drizzle-orm";
import { audit, diff } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";

const { standard } = schema;
type Row = typeof standard.$inferSelect;
const MAX = 100;

/** Agents and everyone in the organization read these, so a key pasted by mistake must not get in. */
const SECRET =
  /-----BEGIN [A-Z ]*PRIVATE KEY|\b(sk|rk|pk)_live_\w{10}|\bsk-[\w-]{20}|\bgh[pousr]_\w{20}|\bgithub_pat_\w{20}|\bAKIA[0-9A-Z]{16}|\bxox[abprs]-[\w-]{10}|\bsb_secret_\w{10}|\bre_\w{16}|\bAIza[\w-]{30}|\beyJ[\w-]{10,2000}\.eyJ[\w-]{10}|\bpalouse_[\w-]{20}|:\/\/[^\s:/@]{1,100}:[^\s:/@]{1,200}@/;
function refuseSecrets(input: { title?: string | undefined; guidance?: string | undefined }) {
  if (SECRET.test(`${input.title ?? ""}\n${input.guidance ?? ""}`)) {
    throw new AppError(400, "This looks like it has a password or key in it. Say where to find it instead.");
  }
}

const view = (row: Row): Standard => ({
  id: row.id,
  title: row.title,
  guidance: row.guidance,
  updatedAt: row.updatedAt.toISOString(),
});

export const listStandards = (ctx: Context): Promise<Standard[]> =>
  inTenant(ctx, async (tx) =>
    (
      await tx
        .select()
        .from(standard)
        .where(eq(standard.organizationId, ctx.organizationId))
        .orderBy(asc(standard.title), asc(standard.id))
    ).map(view),
  );

async function add(tx: Tx, ctx: Context, input: StandardInput) {
  const [row] = await tx
    .insert(standard)
    .values({ organizationId: ctx.organizationId, title: input.title, guidance: input.guidance })
    .returning();
  if (!row) throw new Error("The standard was not created");
  await audit(tx, ctx, {
    action: "standard.created",
    entity: { type: "standard", id: row.id, name: row.title },
    after: { guidance: row.guidance },
  });
  return view(row);
}

/** The examples someone picked while setting up. */
export async function addStarters(tx: Tx, ctx: Context, keys: string[]) {
  for (const { key, ...s } of STARTER_STANDARDS) if (keys.includes(key)) await add(tx, ctx, s);
}

export function createStandard(ctx: Context, input: StandardInput) {
  requireRole(ctx, "admin");
  refuseSecrets(input);
  return inTenant(ctx, async (tx) => {
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(standard)
      .where(eq(standard.organizationId, ctx.organizationId));
    if (n >= MAX) throw new AppError(409, `You can have ${MAX} policies. Combine or delete some first.`);
    return add(tx, ctx, input);
  });
}

const one = (ctx: Context, id: string) => and(eq(standard.organizationId, ctx.organizationId), eq(standard.id, id));

export function updateStandard(ctx: Context, id: string, input: StandardInput) {
  requireRole(ctx, "admin");
  refuseSecrets(input);
  return inTenant(ctx, async (tx) => {
    const [before] = await tx.select().from(standard).where(one(ctx, id)).for("update");
    if (!before) throw notFound("Policy");
    const changed = diff({ title: before.title, guidance: before.guidance }, input);
    if (!changed) return view(before);
    const [row] = await tx
      .update(standard)
      .set({ ...input, updatedAt: new Date() })
      .where(one(ctx, id))
      .returning();
    await audit(tx, ctx, {
      action: "standard.updated",
      entity: { type: "standard", id, name: input.title },
      ...changed,
    });
    return view(row ?? before);
  });
}

export function deleteStandard(ctx: Context, id: string) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const [row] = await tx.delete(standard).where(one(ctx, id)).returning();
    if (!row) throw notFound("Policy");
    await audit(tx, ctx, {
      action: "standard.deleted",
      entity: { type: "standard", id, name: row.title },
      before: { guidance: row.guidance },
    });
  });
}
