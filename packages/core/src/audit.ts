import { createHash, randomUUID } from "node:crypto";
import { schema, type Tx } from "@palouse/db";
import type { AuditCheck, AuditEvent } from "@palouse/schemas";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { seenAiRequests } from "./ai-access.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { seenArtifacts, seenIncidents, seenUseCases } from "./submission-access.ts";

const { aiCapability, aiCouncilStage, aiRequest, artifact, auditEvent, incident, invitation, organization } = schema;
const { person, system, team, useCase, user, vendor } = schema;
type Row = typeof auditEvent.$inferSelect;
type Values = Record<string, unknown>;
/**
 * Entries can't be changed, so a name or an address in one could never be taken out. For people they hold only an id.
 * So they do for vendors, use cases, artifacts, incidents and AI tool requests, whose names are whatever someone typed.
 * The types keep it that way. Put ids in `before` and `after` too: see `LINKS`.
 */
type Entity =
  | {
      type:
        | "user"
        | "person"
        | "invitation"
        | "vendor"
        | "use_case"
        | "artifact"
        | "incident"
        | "ai_request"
        | "ai_stage"
        | "ai_council";
      id: string;
      name?: never;
    }
  | {
      type:
        | "agent"
        | "app"
        | "connection"
        | "design_system"
        | "organization"
        | "policy"
        | "request"
        | "standard"
        | "system"
        | "team"
        | "token";
      id: string;
      name: string;
    };
type Actor = { id: string } | { id: null; name: string };
/** Shown when the record that held the name is gone. */
const GONE = "Someone who left";
/** Values that hold ids, what they're shown as, and what to say when the record is gone. */
const LINKS: Record<string, { as: string; gone: string }> = {
  ownerId: { as: "owner", gone: GONE },
  vendorId: { as: "vendor", gone: "A vendor that was deleted" },
  teamId: { as: "team", gone: "A team that was deleted" },
  teamIds: { as: "teams", gone: "A team that was deleted" },
  ownerTeamId: { as: "ownerTeam", gone: "A team that was deleted" },
  supportTeamId: { as: "supportTeam", gone: "A team that was deleted" },
  systemId: { as: "system", gone: "A system that was deleted" },
  systemIds: { as: "systems", gone: "A system that was deleted" },
  resultSystemId: { as: "system", gone: "A system that was deleted" },
  requestId: { as: "request", gone: "A request that isn't shown now" },
  capabilityId: { as: "capability", gone: "One that was removed" },
  stageId: { as: "stage", gone: "A stage that was deleted" },
  stageIds: { as: "stages", gone: "A stage that was deleted" },
  memberUserIds: { as: "members", gone: GONE },
};
/** Deleted, declined, or part of a module that's off. */
const GONE_RECORD: Record<string, string> = {
  vendor: "A vendor that was deleted",
  use_case: "A use case that isn't shown now",
  artifact: "An artifact that isn't shown now",
  incident: "An incident that isn't shown now",
  ai_request: "An AI tool request that isn't shown now",
  ai_stage: "A stage that was deleted",
  ai_council: "the AI council",
};

const FIRST = "0".repeat(64);

/** JSON with sorted keys, because Postgres doesn't keep key order in jsonb. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hashOf({ actorToken, ...row }: Omit<Row, "hash">) {
  // Left out when it's empty, so entries from before it existed still match.
  const token = actorToken === null ? {} : { actorToken };
  return createHash("sha256")
    .update(
      canonical({ ...row, ...token, at: row.at.toISOString(), before: row.before ?? null, after: row.after ?? null }),
    )
    .digest("hex");
}

export type Entry = { action: string; entity: Entity; before?: Values; after?: Values };
type Writer = {
  organizationId: string;
  /** The id is empty when it wasn't someone with an account, such as Palouse finishing a scan. */
  user: Actor;
  token?: { name: string };
  /** For many changes in one transaction. Entries wait here, and whoever made it calls `auditAll` before the end. */
  held?: Entry[];
};

/** Call in the same transaction as the change, so neither can exist without the other. */
export async function audit(tx: Tx, ctx: Writer, event: Entry) {
  if (ctx.held) ctx.held.push(event);
  else await auditAll(tx, ctx, [event]);
}

export async function auditAll(tx: Tx, ctx: Omit<Writer, "held">, events: Entry[]) {
  if (!events.length) return;
  // Writers in one organization take turns, so the chain never forks.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`audit:${ctx.organizationId}`}, 0))`);
  const [last] = await tx
    .select({ seq: auditEvent.seq, hash: auditEvent.hash })
    .from(auditEvent)
    .where(eq(auditEvent.organizationId, ctx.organizationId))
    .orderBy(desc(auditEvent.seq))
    .limit(1);
  let { seq, hash } = last ?? { seq: 0, hash: FIRST };
  const at = new Date();
  const rows = events.map((event) => {
    seq++;
    const row = {
      id: randomUUID(),
      organizationId: ctx.organizationId,
      seq,
      at,
      actorUserId: ctx.user.id,
      actorName: ctx.user.id === null ? ctx.user.name : "",
      actorToken: ctx.token?.name ?? null,
      action: event.action,
      entityType: event.entity.type,
      entityId: event.entity.id,
      entityName: event.entity.name ?? "",
      before: event.before ?? null,
      after: event.after ?? null,
      prevHash: hash,
    };
    hash = hashOf(row);
    return { ...row, hash };
  });
  // Postgres takes at most 65,535 values in one statement.
  for (let i = 0; i < rows.length; i += 1_000) await tx.insert(auditEvent).values(rows.slice(i, i + 1_000));
}

/** Only the fields that changed, or null if none did. */
export function diff(before: Values, after: Values) {
  const keys = Object.keys(after).filter((k) => canonical(before[k]) !== canonical(after[k]));
  if (!keys.length) return null;
  const pick = (from: Values) => Object.fromEntries(keys.map((k) => [k, from[k] ?? null]));
  return { before: pick(before), after: pick(after) };
}

/**
 * What changed, without the words people typed in `written`. Those could hold a name or an address, and an entry can't
 * be changed later, so it only says that they changed.
 */
export function changesTo(before: Values, after: Values, written: readonly string[]) {
  const change = diff(before, after);
  if (!change) return null;
  const typed = Object.keys(change.after).filter((k) => written.includes(k));
  const pick = (from: Values) => Object.fromEntries(Object.entries(from).filter(([k]) => !written.includes(k)));
  return { before: pick(change.before), after: { ...pick(change.after), ...(typed.length ? { changed: typed } : {}) } };
}

export async function listAudit(
  ctx: Context,
  opts: { before?: number | undefined; about?: string | undefined; limit?: number } = {},
): Promise<AuditEvent[]> {
  requireRole(ctx, "admin", "reviewer");
  return inTenant(ctx, async (tx) => {
    const rows = await tx
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.organizationId, ctx.organizationId),
          opts.before ? lt(auditEvent.seq, opts.before) : undefined,
          opts.about ? eq(auditEvent.entityId, opts.about) : undefined,
        ),
      )
      .orderBy(desc(auditEvent.seq))
      .limit(opts.limit ?? 50);
    const names = await namesFor(tx, ctx, rows);
    return rows.map((row) => shown(row, names));
  });
}

/**
 * Looks up everyone the entries mention. Only people in this organization's own entries, so nobody else's. What someone
 * called a use case or an artifact is only there for people who can open it.
 */
async function namesFor(tx: Tx, ctx: Context, rows: Row[]) {
  const about = (type: string) => rows.filter((r) => r.entityType === type).map((r) => r.entityId);
  const inValues = (...keys: string[]) =>
    rows
      .flatMap((r) => keys.flatMap((k) => [r.before?.[k], r.after?.[k]].flat()))
      .filter((id) => typeof id === "string");
  const owners = inValues("ownerId");
  const here = <T extends { organizationId: AnyPgColumn; id: AnyPgColumn }>(table: T, ids: string[]) =>
    and(eq(table.organizationId, ctx.organizationId), inArray(table.id, ids));
  const [users, people, teams, vendors, useCases, artifacts, incidents, invitations, [org], ...others] =
    await Promise.all([
      tx
        .select({ id: user.id, name: user.name, email: user.email })
        .from(user)
        .where(
          inArray(user.id, [
            ...rows.flatMap((r) => r.actorUserId ?? []),
            ...about("user"),
            ...inValues("memberUserIds"),
          ]),
        ),
      tx
        .select({ id: person.id, name: person.name })
        .from(person)
        .where(and(eq(person.organizationId, ctx.organizationId), inArray(person.id, [...about("person"), ...owners]))),
      tx
        .select({ id: team.id, name: team.name })
        .from(team)
        .where(
          and(
            eq(team.organizationId, ctx.organizationId),
            inArray(team.id, inValues("teamId", "teamIds", "supportTeamId", "ownerTeamId")),
          ),
        ),
      tx
        .select({ id: vendor.id, name: vendor.name })
        .from(vendor)
        .where(
          and(
            eq(vendor.organizationId, ctx.organizationId),
            inArray(vendor.id, [...about("vendor"), ...inValues("vendorId")]),
          ),
        ),
      tx
        .select({ id: useCase.id, name: useCase.title })
        .from(useCase)
        .where(and(seenUseCases(ctx), inArray(useCase.id, about("use_case")))),
      tx
        .select({ id: artifact.id, name: artifact.name })
        .from(artifact)
        .where(and(seenArtifacts(tx, ctx), inArray(artifact.id, about("artifact")))),
      tx
        .select({ id: incident.id, name: incident.title })
        .from(incident)
        .where(and(seenIncidents(ctx), inArray(incident.id, about("incident")))),
      tx
        .select({ id: invitation.id, name: invitation.email })
        .from(invitation)
        .where(and(eq(invitation.organizationId, ctx.organizationId), inArray(invitation.id, about("invitation")))),
      tx.select({ name: organization.name }).from(organization).where(eq(organization.id, ctx.organizationId)),
      tx
        .select({ id: aiRequest.id, name: aiRequest.title })
        .from(aiRequest)
        .where(and(seenAiRequests(ctx), inArray(aiRequest.id, [...about("ai_request"), ...inValues("requestId")]))),
      tx
        .select({ id: aiCouncilStage.id, name: aiCouncilStage.name })
        .from(aiCouncilStage)
        .where(here(aiCouncilStage, [...about("ai_stage"), ...inValues("stageId", "stageIds")])),
      tx
        .select({ id: aiCapability.id, name: aiCapability.name })
        .from(aiCapability)
        .where(here(aiCapability, inValues("capabilityId"))),
      tx
        .select({ id: system.id, name: system.name })
        .from(system)
        .where(here(system, inValues("systemId", "systemIds", "resultSystemId"))),
    ]);
  return {
    names: new Map(
      [
        ...users,
        ...people,
        ...teams,
        ...vendors,
        ...useCases,
        ...artifacts,
        ...incidents,
        ...invitations,
        ...others.flat(),
      ].map((r) => [r.id, r.name]),
    ),
    emails: new Map(users.map((r) => [r.id, r.email])),
    organization: org?.name ?? "",
  };
}

function shown(row: Row, found: Awaited<ReturnType<typeof namesFor>>): AuditEvent {
  const { organizationId, actorUserId, actorToken, prevHash, hash, ...rest } = row;
  const nameOf = (id: string, gone = GONE) => found.names.get(id) ?? gone;
  /** Swaps each id for a name: ownerId becomes owner. */
  const withNames = (values: Values | null) =>
    values &&
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => {
        const link = LINKS[key];
        if (!link) return [key, value];
        const named = (id: unknown) => nameOf(String(id), link.gone);
        return [link.as, Array.isArray(value) ? value.map(named) : value ? named(value) : null];
      }),
    );
  // Someone who asks to join has no account yet, only the address they asked with.
  const asked = row.action === "member.asked" && !row.actorName;
  const actor = row.actorName || (asked ? nameOf(row.entityId) : nameOf(actorUserId ?? ""));
  return {
    ...rest,
    // An agent's name says that it's one. See openAgent.
    actorName:
      actorToken === null
        ? actor
        : `${actor} (${actorToken.startsWith("agent: ") ? actorToken : `token: ${actorToken}`})`,
    // Two people can share a name, so the address says which one it was.
    actorEmail: found.emails.get(actorUserId ?? "") ?? null,
    entityName: asked ? found.organization : row.entityName || nameOf(row.entityId, GONE_RECORD[row.entityType]),
    before: withNames(row.before),
    after: withNames(row.after),
    at: row.at.toISOString(),
  };
}

/**
 * Recompute the whole chain. Reports the first event that was changed, reordered or taken out of the middle.
 * It can't tell if the newest events were cut off the end, because nothing after them points back.
 */
export async function verifyAudit(ctx: Context): Promise<AuditCheck> {
  requireRole(ctx, "admin", "reviewer");
  return inTenant(ctx, async (tx) => {
    let prev = { seq: 0, hash: FIRST };
    for (;;) {
      const rows = await tx
        .select()
        .from(auditEvent)
        .where(and(eq(auditEvent.organizationId, ctx.organizationId), gt(auditEvent.seq, prev.seq)))
        .orderBy(asc(auditEvent.seq))
        .limit(1000);
      for (const { hash, ...row } of rows) {
        if (row.seq !== prev.seq + 1 || row.prevHash !== prev.hash || hashOf(row) !== hash) {
          return { ok: false, brokenAt: prev.seq + 1 };
        }
        prev = { seq: row.seq, hash };
      }
      if (rows.length < 1000) return { ok: true, count: prev.seq };
    }
  });
}
