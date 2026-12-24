import { schema } from "@palouse/db";
import type { CreatePersonInput, CreateTeamInput, Person, Team } from "@palouse/schemas";
import { asc, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant } from "./context.ts";
import { AppError } from "./errors.ts";

const { person, team } = schema;

/** People who can own apps. They don't need a login. */
export async function listPeople(ctx: Context): Promise<Person[]> {
  const rows = await inTenant(ctx, (tx) =>
    tx.select().from(person).where(eq(person.organizationId, ctx.organizationId)).orderBy(asc(person.name)),
  );
  return rows.map((p) => ({ id: p.id, name: p.name, email: p.email, hasLogin: !!p.userId }));
}

export function createPerson(ctx: Context, input: CreatePersonInput): Promise<Person> {
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .insert(person)
      .values({ organizationId: ctx.organizationId, name: input.name, email: input.email ?? null })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new AppError(409, "Someone with that email address is already listed");
    await audit(tx, ctx, {
      action: "person.created",
      entity: { type: "person", id: row.id, name: row.name },
      after: { email: row.email },
    });
    return { id: row.id, name: row.name, email: row.email, hasLogin: false };
  });
}

export async function listTeams(ctx: Context): Promise<Team[]> {
  return inTenant(ctx, (tx) =>
    tx
      .select({ id: team.id, name: team.name })
      .from(team)
      .where(eq(team.organizationId, ctx.organizationId))
      .orderBy(asc(team.name)),
  );
}

export function createTeam(ctx: Context, input: CreateTeamInput): Promise<Team> {
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .insert(team)
      .values({ organizationId: ctx.organizationId, name: input.name })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new AppError(409, "There's already a team with that name");
    await audit(tx, ctx, { action: "team.created", entity: { type: "team", id: row.id, name: row.name } });
    return { id: row.id, name: row.name };
  });
}
