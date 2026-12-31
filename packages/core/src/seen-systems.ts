import { schema, type Tx } from "@palouse/db";
import { type Sign, systemsIn } from "@palouse/ingest";
import type { App, SystemNeed } from "@palouse/schemas";
import { and, asc, eq, inArray } from "drizzle-orm";
import { chunks } from "./chunks.ts";

const { app, appSystem, seenHost, seenSystem, system, systemAlias } = schema;
type SeenRow = typeof seenSystem.$inferSelect;
type Named = { id: string; name: string; key: string };

/** Finds the system that a name in the code stands for, also by a name it had before. */
export async function systemNames(tx: Tx, organizationId: string) {
  const systems = await tx
    .select({ id: system.id, name: system.name, key: system.nameKey })
    .from(system)
    .where(eq(system.organizationId, organizationId));
  const aliases = await tx.select().from(systemAlias).where(eq(systemAlias.organizationId, organizationId));
  const byKey = new Map(systems.map((s) => [s.key, s]));
  const byId = new Map(systems.map((s) => [s.id, s]));
  const other = new Map(aliases.map((a) => [`${a.kind} ${a.value}`, byId.get(a.systemId)]));
  return {
    named: (key: string): Named | undefined => byKey.get(key) ?? other.get(`name ${key}`),
    host: (host: string): Named | undefined => other.get(`host ${host}`),
    hosts: aliases.flatMap((a) => {
      const found = a.kind === "host" ? byId.get(a.systemId) : undefined;
      return found ? [{ host: a.value, name: found.name }] : [];
    }),
  };
}

/**
 * Keeps what a scan saw, and changes nothing about which systems the app uses. That's for a person to say. A scan that
 * couldn't read everything only adds: what it didn't see may still be there.
 */
export async function recordSeen(
  tx: Tx,
  { organizationId, appId }: { organizationId: string; appId: string },
  { list, complete }: { list: Sign[]; complete: boolean },
) {
  // Someone may be answering what the last scan asked. One of the two goes first.
  await tx
    .select({ id: app.id })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), eq(app.id, appId)))
    .for("no key update");
  const names = await systemNames(tx, organizationId);
  const seen = systemsIn(list, names.hosts);
  const mine = and(eq(seenSystem.organizationId, organizationId), eq(seenSystem.appId, appId));
  const before = await tx.select().from(seenSystem).where(mine);
  const now = seen.systems.map(({ key, ...s }): SeenRow => {
    const old = before.find((b) => b.nameKey === key);
    const signs = complete ? s.signs : [...new Set([...(old?.signs ?? []), ...s.signs])];
    // Someone said no to what was there then. A new sign may change their mind.
    const dismissed = !!old?.dismissed && s.signs.every((sign) => old.signs.includes(sign));
    // The old signs stay with a "no", so one that comes and goes doesn't ask again.
    const kept = dismissed ? [...new Set([...(old?.signs ?? []), ...signs])] : signs;
    return { organizationId, appId, nameKey: key, name: s.name, evidence: s.evidence, signs: kept, dismissed };
  });
  const found = new Set(now.map((s) => s.nameKey));
  const gone = before.filter((b) => !found.has(b.nameKey));
  // A "no" is remembered even when the code doesn't have it for a while.
  const stays = complete ? gone.filter((b) => b.dismissed) : gone;
  await tx.delete(seenSystem).where(mine);
  const rows = [...now, ...stays];
  if (rows.length) await tx.insert(seenSystem).values(rows);

  const theirs = and(eq(seenHost.organizationId, organizationId), eq(seenHost.appId, appId));
  if (complete) await tx.delete(seenHost).where(theirs);
  for (const some of chunks(seen.hosts)) {
    await tx
      .insert(seenHost)
      .values(some.map((h) => ({ ...h, organizationId, appId })))
      .onConflictDoNothing();
  }

  const ids = new Map(now.map((s) => [names.named(s.nameKey)?.id, s]));
  // Only a scan can say that a scan no longer finds something.
  const had = new Set(before.map((b) => names.named(b.nameKey)?.id));
  const links = await tx
    .select()
    .from(appSystem)
    .where(and(eq(appSystem.organizationId, organizationId), eq(appSystem.appId, appId)));
  for (const link of links) {
    const match = ids.get(link.systemId);
    if (!match && (!complete || link.missing || !had.has(link.systemId))) continue;
    await tx
      .update(appSystem)
      .set(match ? { missing: false, evidence: match.evidence } : { missing: true })
      .where(
        and(
          eq(appSystem.organizationId, organizationId),
          eq(appSystem.appId, appId),
          eq(appSystem.systemId, link.systemId),
        ),
      );
  }
}

/** What to ask people about, for the app list and the app's page. */
export async function seenByApp(tx: Tx, organizationId: string, appIds: string[]) {
  if (!appIds.length) return () => ({ systems: [], hosts: [] });
  const rows = await tx
    .select()
    .from(seenSystem)
    .where(
      and(
        eq(seenSystem.organizationId, organizationId),
        inArray(seenSystem.appId, appIds),
        eq(seenSystem.dismissed, false),
      ),
    )
    .orderBy(asc(seenSystem.name));
  const hosts = await tx
    .select()
    .from(seenHost)
    .where(and(eq(seenHost.organizationId, organizationId), inArray(seenHost.appId, appIds)))
    .orderBy(asc(seenHost.host));
  const names = await systemNames(tx, organizationId);
  return (appId: string, linked: Set<string>, needs: ReadonlyMap<string, SystemNeed>): NonNullable<App["seen"]> => {
    const systems = new Map<string, NonNullable<App["seen"]>["systems"][number]>();
    for (const r of rows) {
      if (r.appId !== appId) continue;
      const known = names.named(r.nameKey);
      // Two names for one system are one question.
      if (known && (linked.has(known.id) || systems.has(known.id))) continue;
      systems.set(known?.id ?? r.nameKey, {
        key: r.nameKey,
        name: known?.name ?? r.name,
        evidence: r.evidence,
        approval: (known && needs.get(known.id)) ?? null,
      });
    }
    return {
      systems: [...systems.values()],
      hosts: hosts
        .filter((h) => h.appId === appId && !names.host(h.host))
        .map(({ host, places }) => ({ host, places })),
    };
  };
}

/** Taking a system off an app says that it doesn't use it, so the next scan doesn't bring it straight back. */
export async function dismissSeen(tx: Tx, at: { organizationId: string; appId: string }, systemIds: string[]) {
  const names = await systemNames(tx, at.organizationId);
  const mine = and(eq(seenSystem.organizationId, at.organizationId), eq(seenSystem.appId, at.appId));
  const rows = await tx.select().from(seenSystem).where(mine);
  const keys = rows.map((r) => r.nameKey).filter((k) => systemIds.includes(names.named(k)?.id ?? ""));
  if (keys.length)
    await tx
      .update(seenSystem)
      .set({ dismissed: true })
      .where(and(mine, inArray(seenSystem.nameKey, keys)));
}

/** What was seen in other code says nothing about an app that's linked to a new repo. */
export async function forgetSeen(tx: Tx, at: { organizationId: string; appId: string }) {
  for (const table of [seenSystem, seenHost]) {
    await tx.delete(table).where(and(eq(table.organizationId, at.organizationId), eq(table.appId, at.appId)));
  }
}

/** Code goes on using a name after the system got another one here. */
export async function rememberName(tx: Tx, organizationId: string, key: string, systemId: string) {
  await tx
    .insert(systemAlias)
    .values({ organizationId, kind: "name", value: key, systemId })
    .onConflictDoUpdate({
      target: [systemAlias.organizationId, systemAlias.kind, systemAlias.value],
      set: { systemId },
    });
}
