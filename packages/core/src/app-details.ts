import { createHash } from "node:crypto";
import { schema, type Tx } from "@palouse/db";
import type { AppDetails } from "@palouse/schemas";
import { and, asc, eq, inArray } from "drizzle-orm";

const { app, appSystem, system } = schema;

/**
 * What a reviewer approves when there's no code to look at: the address, and the systems with how sensitive their data
 * is. `code` changes with any of that, so an approval of it stops counting. A new name for a system doesn't change it.
 */
export async function detailsByApp(tx: Tx, organizationId: string, appIds: string[]) {
  if (!appIds.length) return () => null;
  const apps = await tx
    .select({ id: app.id, deployedUrl: app.deployedUrl })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), inArray(app.id, appIds)));
  const systems = await tx
    .select({
      appId: appSystem.appId,
      id: system.id,
      name: system.name,
      classification: appSystem.classification,
    })
    .from(appSystem)
    .innerJoin(system, and(eq(system.organizationId, appSystem.organizationId), eq(system.id, appSystem.systemId)))
    .where(and(eq(appSystem.organizationId, organizationId), inArray(appSystem.appId, appIds)))
    .orderBy(asc(system.id));
  return (appId: string): { code: string; details: AppDetails } | null => {
    const found = apps.find((a) => a.id === appId);
    if (!found) return null;
    const mine = systems.filter((s) => s.appId === appId);
    const text = JSON.stringify([found.deployedUrl, mine.map((s) => [s.id, s.classification])]);
    return {
      code: createHash("sha256").update(text).digest("hex"),
      details: {
        deployedUrl: found.deployedUrl,
        systems: mine
          .map(({ name, classification }) => ({ name, classification }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      },
    };
  };
}
