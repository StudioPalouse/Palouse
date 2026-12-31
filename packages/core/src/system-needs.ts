import { schema, type Tx } from "@palouse/db";
import { CLASSIFICATIONS, type Classification, type SystemNeed } from "@palouse/schemas";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { type audit, auditAll } from "./audit.ts";
import type { Context } from "./context.ts";
import { AppError } from "./errors.ts";
import { notify } from "./notifications.ts";
import { systemNames } from "./seen-systems.ts";
import { ownerJoin } from "./visible.ts";

const { app, appSystem, person, seenSystem, system, systemApproval } = schema;
type Row = typeof systemApproval.$inferSelect;
type Who = Parameters<typeof audit>[1];
/** `dismissed` is to count what people said isn't used too. */
type About = { appIds?: string[]; systemIds?: string[]; dismissed?: boolean };
export type Use = { appId: string; systemId: string; classification: Classification | null; evidence: string[] };
const pair = (r: { appId: string; systemId: string }) => `${r.appId} ${r.systemId}`;
const worse = (a: Classification, b: Classification) => CLASSIFICATIONS.indexOf(a) > CLASSIFICATIONS.indexOf(b);

/**
 * Which apps use which systems: what people listed, and what a scan found in the code and nobody has answered yet. The
 * second kind has no sensitivity, because only a person can say that.
 */
export async function usesOf(tx: Tx, organizationId: string, { appIds, systemIds, dismissed }: About): Promise<Use[]> {
  if (appIds?.length === 0 || systemIds?.length === 0) return [];
  const linked: Use[] = await tx
    .select({
      appId: appSystem.appId,
      systemId: appSystem.systemId,
      classification: appSystem.classification,
      evidence: appSystem.evidence,
    })
    .from(appSystem)
    .where(
      and(
        eq(appSystem.organizationId, organizationId),
        appIds ? inArray(appSystem.appId, appIds) : undefined,
        systemIds ? inArray(appSystem.systemId, systemIds) : undefined,
      ),
    );
  const uses = new Map(linked.map((u) => [pair(u), u]));
  const seen = await tx
    .select()
    .from(seenSystem)
    .where(
      and(
        eq(seenSystem.organizationId, organizationId),
        dismissed ? undefined : eq(seenSystem.dismissed, false),
        appIds ? inArray(seenSystem.appId, appIds) : undefined,
      ),
    );
  if (!seen.length) return linked;
  const names = await systemNames(tx, organizationId);
  for (const { appId, nameKey, evidence } of seen) {
    const systemId = names.named(nameKey)?.id;
    if (!systemId || (systemIds && !systemIds.includes(systemId))) continue;
    const use = { appId, systemId, classification: null, evidence };
    if (!uses.has(pair(use))) uses.set(pair(use), use);
  }
  return [...uses.values()];
}

/** The approval that counts for each app and system. One that ended is only there to look back on. */
export const currentRows = (tx: Tx, organizationId: string, { appIds, systemIds }: About) =>
  tx
    .select()
    .from(systemApproval)
    .where(
      and(
        eq(systemApproval.organizationId, organizationId),
        isNull(systemApproval.endedAt),
        appIds ? inArray(systemApproval.appId, appIds) : undefined,
        systemIds ? inArray(systemApproval.systemId, systemIds) : undefined,
      ),
    );

export const needOf = (row: Row): SystemNeed => ({
  id: row.id,
  state: row.state === "waiting" && !row.requestedBy ? "reason" : row.state,
});
/** The data is more sensitive now than what someone asked about. */
const outgrown = (row: Row, use: Use) =>
  !!row.requestedBy && !!row.classification && !!use.classification && worse(use.classification, row.classification);

/**
 * Where each app stands with the systems that need approval. Worked out from what the app uses now, so a system still
 * needs approval if nothing started a request for it.
 */
export async function needsByApp(tx: Tx, organizationId: string, appIds: string[]) {
  const wanted = appIds.length
    ? await tx
        .select({ id: system.id })
        .from(system)
        .where(and(eq(system.organizationId, organizationId), eq(system.needsApproval, true)))
    : [];
  const about = { appIds, systemIds: wanted.map((s) => s.id) };
  const uses = await usesOf(tx, organizationId, about);
  const rows = new Map(
    (uses.length ? await currentRows(tx, organizationId, about) : []).map((row) => [pair(row), row]),
  );
  const needs = new Map<string, Map<string, SystemNeed>>();
  for (const use of uses) {
    const row = rows.get(pair(use));
    const need: SystemNeed = row && !outgrown(row, use) ? needOf(row) : { id: null, state: "reason" };
    needs.set(use.appId, (needs.get(use.appId) ?? new Map()).set(use.systemId, need));
  }
  return (appId: string): ReadonlyMap<string, SystemNeed> => needs.get(appId) ?? new Map();
}

/** Says what happened to some approvals in the activity log, and returns the apps they're about. */
async function log(tx: Tx, who: Who, action: string, rows: Row[]) {
  const ids = [...new Set(rows.map((r) => r.appId))];
  const found = ids.length
    ? await tx
        .select({ id: app.id, name: app.name, retiredAt: app.retiredAt, by: app.createdBy, owner: person.userId })
        .from(app)
        .leftJoin(person, ownerJoin)
        .where(and(eq(app.organizationId, who.organizationId), inArray(app.id, ids)))
    : [];
  const apps = new Map(found.map((a) => [a.id, a]));
  const events = rows.map(({ id, appId, systemId }) => ({
    action,
    entity: { type: "app" as const, id: appId, name: apps.get(appId)?.name ?? "" },
    after: { approvalId: id, systemId },
  }));
  if (who.held) who.held.push(...events);
  else await auditAll(tx, who, events);
  return apps;
}
async function end(tx: Tx, who: Who, rows: Row[]) {
  if (!rows.length) return;
  await tx
    .update(systemApproval)
    .set({ endedAt: new Date() })
    .where(
      and(
        eq(systemApproval.organizationId, who.organizationId),
        inArray(
          systemApproval.id,
          rows.map((r) => r.id),
        ),
      ),
    );
  await log(tx, who, "system_approval.ended", rows);
}

/**
 * Brings the approvals in line with what apps use now. Call it in the same transaction as any change to that. It ends
 * the ones for systems that an app stopped using, or whose data got more sensitive, and starts a request without a
 * reason where one is missing. It never approves anything.
 */
export async function syncSystemApprovals(tx: Tx, who: Who, about: About) {
  const { organizationId } = who;
  const rows = new Map((await currentRows(tx, organizationId, about)).map((row) => [pair(row), row]));
  const uses = new Map((await usesOf(tx, organizationId, about)).map((use) => [pair(use), use]));
  if (!rows.size && !uses.size) return;
  const ids = [...new Set([...rows.values(), ...uses.values()].map((r) => r.systemId))];
  const systems = new Map(
    (
      await tx
        .select({ id: system.id, name: system.name, needsApproval: system.needsApproval })
        .from(system)
        .where(and(eq(system.organizationId, organizationId), inArray(system.id, ids)))
    ).map((s) => [s.id, s]),
  );
  const over: Row[] = [];
  const start: Use[] = [];
  for (const row of rows.values()) {
    const use = uses.get(pair(row));
    if (!use || outgrown(row, use)) over.push(row);
    else if (!row.requestedBy && use.classification !== row.classification) {
      await tx
        .update(systemApproval)
        .set({ classification: use.classification })
        .where(and(eq(systemApproval.organizationId, organizationId), eq(systemApproval.id, row.id)));
    }
  }
  for (const use of uses.values()) {
    const row = rows.get(pair(use));
    if (systems.get(use.systemId)?.needsApproval && (!row || over.includes(row))) start.push(use);
  }
  if (!over.length && !start.length) return;
  await end(tx, who, over);
  const made = start.length
    ? await tx
        .insert(systemApproval)
        .values(start.map(({ evidence, ...use }) => ({ ...use, organizationId })))
        .onConflictDoNothing()
        .returning()
    : [];
  const apps = await log(tx, who, "system_approval.started", made);
  for (const { id, appId, systemId } of made) {
    const about = apps.get(appId);
    const tell = about?.owner ?? about?.by;
    // Whoever just did this sees it on the page.
    if (!about || about.retiredAt || tell === who.user.id) continue;
    await notify(tx, organizationId, [tell], {
      type: "system_approval_needed",
      appId,
      systemApprovalId: id,
      detail: systems.get(systemId)?.name ?? null,
    });
  }
}

/**
 * Refuses to let someone take a system that needs approval off an app while its code still has it. Otherwise saying
 * that it isn't used would be a way around the approval.
 */
export async function checkMayTakeOff(tx: Tx, ctx: Context, appId: string, systemIds: string[]) {
  if (!systemIds.length || (ctx.role !== "member" && !ctx.token)) return;
  const wanted = await tx
    .select({ id: system.id, name: system.name })
    .from(system)
    .where(
      and(eq(system.organizationId, ctx.organizationId), eq(system.needsApproval, true), inArray(system.id, systemIds)),
    );
  if (!wanted.length) return;
  const names = await systemNames(tx, ctx.organizationId);
  const seen = await tx
    .select({ key: seenSystem.nameKey })
    .from(seenSystem)
    .where(
      and(
        eq(seenSystem.organizationId, ctx.organizationId),
        eq(seenSystem.appId, appId),
        eq(seenSystem.dismissed, false),
      ),
    );
  const found = wanted.find((s) => seen.some(({ key }) => names.named(key)?.id === s.id));
  if (found) {
    throw new AppError(
      403,
      `${found.name} needs approval, and the last scan found it in the code. Ask a reviewer or an admin to take it off.`,
    );
  }
}

/** Asks again in every app about a system that someone said isn't used, because now the answer matters more. */
export async function askSeenAgain(tx: Tx, organizationId: string, systemId: string) {
  const names = await systemNames(tx, organizationId);
  const no = await tx
    .select({ key: seenSystem.nameKey })
    .from(seenSystem)
    .where(and(eq(seenSystem.organizationId, organizationId), eq(seenSystem.dismissed, true)))
    .groupBy(seenSystem.nameKey);
  const keys = no.map((r) => r.key).filter((key) => names.named(key)?.id === systemId);
  if (!keys.length) return;
  await tx
    .update(seenSystem)
    .set({ dismissed: false })
    .where(and(eq(seenSystem.organizationId, organizationId), inArray(seenSystem.nameKey, keys)));
}

/**
 * Moves the approvals of a system that's combined into another one. `uses` is from before. Where an app used both, a yes
 * only stays if each of them had one. Everything else about that app ends, and it's asked again.
 */
export async function moveSystemApprovals(tx: Tx, who: Who, from: string, to: string, uses: Use[]) {
  const { organizationId } = who;
  const rows = await currentRows(tx, organizationId, { systemIds: [from, to] });
  const apps = (systemId: string) =>
    new Set([...uses, ...rows].filter((u) => u.systemId === systemId).map((u) => u.appId));
  const over: Row[] = [];
  const there = apps(to);
  for (const appId of [...apps(from)].filter((a) => there.has(a))) {
    const [a, b] = [from, to].map((id) => rows.find((r) => r.appId === appId && r.systemId === id));
    const all = a?.state === "approved" && b?.state === "approved" && a.classification && b.classification;
    // The one for the more sensitive data covers what the app has now.
    const keep = all && (worse(a.classification ?? all, b.classification ?? all) ? a : b);
    over.push(...[a, b].flatMap((r) => (r && r !== keep ? [r] : [])));
  }
  await end(tx, who, over);
  await tx
    .update(systemApproval)
    .set({ systemId: to })
    .where(and(eq(systemApproval.organizationId, organizationId), eq(systemApproval.systemId, from)));
}

/** Apps in use, held so that nobody can change what they use until this is over. Always in one order. */
export async function holdApps(tx: Tx, organizationId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await tx
    .select({ id: app.id, retiredAt: app.retiredAt })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), inArray(app.id, ids)))
    .orderBy(sql`${app.id}`)
    .for("no key update");
  return rows.filter((r) => !r.retiredAt).map((r) => r.id);
}
