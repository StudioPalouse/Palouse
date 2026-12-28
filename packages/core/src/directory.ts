import { schema, type Tx } from "@palouse/db";
import {
  type CreatePersonInput,
  type CreateTeamInput,
  moduleOn,
  type Person,
  type PersonDetail,
  type Team,
  type TeamDetail,
  type UpdatePersonInput,
  type UpdateTeamInput,
} from "@palouse/schemas";
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import { audit, changesTo } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { AppError, isDuplicate, notFound } from "./errors.ts";
import { artifactRefs, useCaseRefs } from "./submission-access.ts";
import { shownSystems } from "./system-access.ts";

const { aiRequest, aiRollout, app, appRequest, artifact, invitation, person, system, systemOwner, team, useCase } =
  schema;
export type PersonRow = typeof person.$inferSelect;
export type TeamRow = typeof team.$inferSelect;
const EMAIL_TAKEN = "Someone with that email address is already listed";
const NAME_TAKEN = "There's already a team with that name";
/** An error can only be turned into an answer once the transaction it broke is over. */
const orTaken = (constraint: string, message: string) => (error: unknown) => {
  throw isDuplicate(error, constraint) ? new AppError(409, message) : error;
};

/** Row-level security hides other tenants' rows here too, so their ids look like they don't exist. */
export async function checkTeam(tx: Tx, ctx: Context, teamId: string | null | undefined) {
  if (!teamId) return;
  const [row] = await tx
    .select({ id: team.id })
    .from(team)
    .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, teamId)));
  if (!row) throw new AppError(400, "Choose a team from the list");
}

async function loadPeople(tx: Tx, ctx: Context, where?: SQL): Promise<Person[]> {
  const rows = await tx
    .select({ person, team: { id: team.id, name: team.name } })
    .from(person)
    .leftJoin(team, and(eq(team.organizationId, person.organizationId), eq(team.id, person.teamId)))
    .where(and(eq(person.organizationId, ctx.organizationId), where))
    .orderBy(asc(person.name), asc(person.id));
  // Only admins see invitations anywhere else, and tokens never do, so nobody else is told here.
  const invited =
    ctx.role === "admin" && !ctx.token
      ? await tx
          .select({ email: invitation.email })
          .from(invitation)
          .where(
            and(
              eq(invitation.organizationId, ctx.organizationId),
              eq(invitation.status, "pending"),
              gt(invitation.expiresAt, new Date()),
            ),
          )
      : [];
  return rows.map(({ person: p, team: t }) => ({
    id: p.id,
    name: p.name,
    email: p.email,
    title: p.title,
    team: t,
    // Someone who's removed from the organization loses this link too.
    access: p.userId ? "member" : invited.some((i) => i.email === p.email) ? "invited" : "none",
  }));
}

/** People who can own apps and systems. They don't need a login. */
export const listPeople = (ctx: Context): Promise<Person[]> => inTenant(ctx, (tx) => loadPeople(tx, ctx));

async function onePerson(tx: Tx, ctx: Context, id: string) {
  const [found] = await loadPeople(tx, ctx, eq(person.id, id));
  if (!found) throw notFound("Person");
  return found;
}

export function getPerson(ctx: Context, id: string): Promise<PersonDetail> {
  requireModule(ctx, "systems");
  return inTenant(ctx, async (tx) => {
    const found = await onePerson(tx, ctx, id);
    const systems = await tx
      .select({ id: system.id, name: system.name, kind: systemOwner.kind, systemKind: system.kind })
      .from(systemOwner)
      .innerJoin(
        system,
        and(eq(system.organizationId, systemOwner.organizationId), eq(system.id, systemOwner.systemId)),
      )
      .where(and(shownSystems(ctx), eq(systemOwner.organizationId, ctx.organizationId), eq(systemOwner.personId, id)))
      .orderBy(asc(system.name), asc(systemOwner.kind));
    return {
      ...found,
      systems,
      apps: await appsInUse(tx, ctx, eq(app.ownerId, id)),
      artifacts: moduleOn(ctx.modules, "artifacts") ? await artifactRefs(tx, ctx, eq(artifact.ownerId, id)) : null,
    };
  });
}

const appsInUse = (tx: Tx, ctx: Context, where: SQL) =>
  tx
    .select({ id: app.id, name: app.name })
    .from(app)
    .where(and(eq(app.organizationId, ctx.organizationId), isNull(app.retiredAt), where))
    .orderBy(asc(app.name));

/** Anyone can add a person while filling in a form. The rest of what's kept about them is up to admins. */
export function createPerson(ctx: Context, input: CreatePersonInput): Promise<Person> {
  if (input.title || input.teamId) requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    await checkTeam(tx, ctx, input.teamId);
    return onePerson(tx, ctx, (await addPerson(tx, ctx, input)).id);
  });
}

/** Only call with a team that's in this organization. */
export async function addPerson(tx: Tx, ctx: Context, input: CreatePersonInput): Promise<PersonRow> {
  const [row] = await tx
    .insert(person)
    .values({ ...input, organizationId: ctx.organizationId })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new AppError(409, EMAIL_TAKEN);
  await audit(tx, ctx, { action: "person.created", entity: { type: "person", id: row.id } });
  return row;
}

async function lockPerson(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(person)
    .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, id)))
    .for("update");
  if (!row) throw notFound("Person");
  return row;
}

export function updatePerson(ctx: Context, id: string, input: UpdatePersonInput): Promise<Person> {
  requireModule(ctx, "systems");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const current = await lockPerson(tx, ctx, id);
    // Whoever joins with this address becomes this person, with what they own. That can't happen to two people.
    if (current.userId && input.email !== undefined && input.email !== current.email) {
      throw new AppError(409, "They sign in with this email address, so it can't be changed here");
    }
    await checkTeam(tx, ctx, input.teamId);
    await changePerson(tx, ctx, current, input);
    return onePerson(tx, ctx, id);
  }).catch(orTaken("person_organization_id_email_unique", EMAIL_TAKEN));
}

/** Only call with a person who's held, and a team that's in this organization. */
export async function changePerson(
  tx: Tx,
  ctx: Context,
  current: PersonRow,
  input: UpdatePersonInput,
): Promise<PersonRow> {
  const { id } = current;
  const [row] = await tx
    .update(person)
    .set(input)
    .where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, id)))
    .returning();
  if (!row) throw notFound("Person");
  const facts = ({ name, email, title, teamId }: PersonRow) => ({ name, email, title, teamId });
  const change = changesTo(facts(current), facts(row), ["name", "email", "title"]);
  if (change) await audit(tx, ctx, { action: "person.updated", entity: { type: "person", id }, ...change });
  return row;
}

/** The first few names, and how many more there are. */
export const listed = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");

export function deletePerson(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "systems");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const current = await lockPerson(tx, ctx, id);
    if (current.userId) throw new AppError(409, "They can sign in. Remove them on the Members page first.");
    const apps = await tx
      .select({ name: app.name })
      .from(app)
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.ownerId, id)))
      .orderBy(asc(app.name));
    if (apps.length) {
      throw new AppError(409, `They own ${listed(apps.map((a) => a.name))}. Choose another owner first.`);
    }
    const requests = and(eq(appRequest.organizationId, ctx.organizationId), eq(appRequest.ownerId, id));
    const open = await tx
      .select({ name: appRequest.name })
      .from(appRequest)
      .where(and(requests, inArray(appRequest.status, ["waiting", "asked"])))
      .orderBy(asc(appRequest.name));
    if (open.length) {
      const names = listed(open.map((r) => r.name));
      throw new AppError(409, `They're the owner in an open request: ${names}. Decide on it or change it first.`);
    }
    // Nobody can change a request that's been decided on, and it shouldn't keep someone listed forever.
    await tx.update(appRequest).set({ ownerId: null }).where(requests);
    const owned = await tx
      .delete(systemOwner)
      .where(and(eq(systemOwner.organizationId, ctx.organizationId), eq(systemOwner.personId, id)))
      .returning();
    const systems = await tx
      .select({ id: system.id, name: system.name })
      .from(system)
      .where(
        and(
          eq(system.organizationId, ctx.organizationId),
          inArray(
            system.id,
            owned.map((o) => o.systemId),
          ),
        ),
      );
    for (const { systemId, kind } of owned) {
      await audit(tx, ctx, {
        action: "system.owner_removed",
        entity: { type: "system", id: systemId, name: systems.find((s) => s.id === systemId)?.name ?? "" },
        before: { ownerId: id, kind },
      });
    }
    const artifacts = await tx
      .update(artifact)
      .set({ ownerId: null, updatedAt: new Date() })
      .where(and(eq(artifact.organizationId, ctx.organizationId), eq(artifact.ownerId, id)))
      .returning({ id: artifact.id });
    for (const { id: artifactId } of artifacts) {
      await audit(tx, ctx, {
        action: "artifact.updated",
        entity: { type: "artifact", id: artifactId },
        before: { ownerId: id },
        after: { ownerId: null },
      });
    }
    await tx.delete(person).where(and(eq(person.organizationId, ctx.organizationId), eq(person.id, id)));
    await audit(tx, ctx, { action: "person.deleted", entity: { type: "person", id } });
  });
}

async function loadTeams(tx: Tx, ctx: Context, id?: string): Promise<Team[]> {
  const people = await tx
    .select({ teamId: person.teamId, n: count() })
    .from(person)
    .where(and(eq(person.organizationId, ctx.organizationId), isNotNull(person.teamId)))
    .groupBy(person.teamId);
  const apps = await tx
    .select({ teamId: app.teamId, n: count() })
    .from(app)
    .where(and(eq(app.organizationId, ctx.organizationId), isNotNull(app.teamId), isNull(app.retiredAt)))
    .groupBy(app.teamId);
  const rows = await tx
    .select({ id: team.id, name: team.name, description: team.description })
    .from(team)
    .where(and(eq(team.organizationId, ctx.organizationId), id ? eq(team.id, id) : undefined))
    .orderBy(asc(team.name));
  const of = (counts: typeof people, teamId: string) => counts.find((c) => c.teamId === teamId)?.n ?? 0;
  return rows.map((t) => ({ ...t, people: of(people, t.id), apps: of(apps, t.id) }));
}

export const listTeams = (ctx: Context): Promise<Team[]> => inTenant(ctx, (tx) => loadTeams(tx, ctx));

async function oneTeam(tx: Tx, ctx: Context, id: string) {
  const [found] = await loadTeams(tx, ctx, id);
  if (!found) throw notFound("Team");
  return found;
}

export function getTeam(ctx: Context, id: string): Promise<TeamDetail> {
  requireModule(ctx, "systems");
  return inTenant(ctx, async (tx) => ({
    ...(await oneTeam(tx, ctx, id)),
    people: await loadPeople(tx, ctx, eq(person.teamId, id)),
    apps: await appsInUse(tx, ctx, eq(app.teamId, id)),
    useCases: moduleOn(ctx.modules, "use_cases") ? await useCaseRefs(tx, ctx, eq(useCase.teamId, id)) : null,
  }));
}

/** Anyone can add a team while filling in a form, as with people. */
export function createTeam(ctx: Context, input: CreateTeamInput): Promise<Team> {
  if (input.description) requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    return oneTeam(tx, ctx, (await addTeam(tx, ctx, input)).id);
  });
}

export async function addTeam(tx: Tx, ctx: Context, input: CreateTeamInput): Promise<TeamRow> {
  const [row] = await tx
    .insert(team)
    .values({ ...input, organizationId: ctx.organizationId })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new AppError(409, NAME_TAKEN);
  await audit(tx, ctx, { action: "team.created", entity: { type: "team", id: row.id, name: row.name } });
  return row;
}

async function lockTeam(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select()
    .from(team)
    .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, id)))
    .for("update");
  if (!row) throw notFound("Team");
  return row;
}

export function updateTeam(ctx: Context, id: string, input: UpdateTeamInput): Promise<Team> {
  requireModule(ctx, "systems");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const current = await lockTeam(tx, ctx, id);
    const [row] = await tx
      .update(team)
      .set(input)
      .where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, id)))
      .returning();
    if (!row) throw notFound("Team");
    const facts = ({ name, description }: typeof row) => ({ name, description });
    const change = changesTo(facts(current), facts(row), ["description"]);
    if (change)
      await audit(tx, ctx, { action: "team.updated", entity: { type: "team", id, name: row.name }, ...change });
    return oneTeam(tx, ctx, id);
  }).catch(orTaken("team_organization_id_name_unique", NAME_TAKEN));
}

/** Its people, apps, systems, use cases and requests for AI tools stay, without a team. */
export function deleteTeam(ctx: Context, id: string): Promise<void> {
  requireModule(ctx, "systems");
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const current = await lockTeam(tx, ctx, id);
    const apps = await tx
      .update(app)
      .set({ teamId: null, updatedAt: new Date() })
      .where(and(eq(app.organizationId, ctx.organizationId), eq(app.teamId, id)))
      .returning({ id: app.id, name: app.name });
    for (const { name, id: appId } of apps) {
      await audit(tx, ctx, {
        action: "app.updated",
        entity: { type: "app", id: appId, name },
        before: { team: current.name },
        after: { team: null },
      });
    }
    await tx
      .update(person)
      .set({ teamId: null })
      .where(and(eq(person.organizationId, ctx.organizationId), eq(person.teamId, id)));
    await tx
      .update(system)
      .set({ supportTeamId: null })
      .where(and(eq(system.organizationId, ctx.organizationId), eq(system.supportTeamId, id)));
    const useCases = await tx
      .update(useCase)
      .set({ teamId: null, updatedAt: new Date() })
      .where(and(eq(useCase.organizationId, ctx.organizationId), eq(useCase.teamId, id)))
      .returning({ id: useCase.id });
    for (const { id: useCaseId } of useCases) {
      await audit(tx, ctx, {
        action: "use_case.updated",
        entity: { type: "use_case", id: useCaseId },
        before: { teamId: id },
        after: { teamId: null },
      });
    }
    const requests = await tx
      .update(aiRequest)
      .set({ teamId: null })
      .where(and(eq(aiRequest.organizationId, ctx.organizationId), eq(aiRequest.teamId, id)))
      .returning({ id: aiRequest.id });
    for (const { id: requestId } of requests) {
      await audit(tx, ctx, {
        action: "ai_request.updated",
        entity: { type: "ai_request", id: requestId },
        before: { teamId: id },
        after: { teamId: null },
      });
    }
    await tx.delete(aiRollout).where(and(eq(aiRollout.organizationId, ctx.organizationId), eq(aiRollout.teamId, id)));
    await tx.delete(team).where(and(eq(team.organizationId, ctx.organizationId), eq(team.id, id)));
    await audit(tx, ctx, { action: "team.deleted", entity: { type: "team", id, name: current.name } });
  });
}
