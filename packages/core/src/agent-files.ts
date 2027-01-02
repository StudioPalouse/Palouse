import { createHash } from "node:crypto";
import { schema } from "@palouse/db";
import { type AgentFileCopy, type AgentFiles, writeAgentFiles } from "@palouse/schemas";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getApp } from "./apps.ts";
import { partsFor } from "./build-context.ts";
import { type Context, inTenant } from "./context.ts";
import { withoutSecrets } from "./secrets.ts";

const { organization, scan } = schema;

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * Files for the agents and builders that don't connect to Palouse. They hold what's published and nothing about the
 * app's findings or people. Which copies are in the repo is only for whoever can see what's in the code.
 */
export async function getAgentFiles(ctx: Context, appId: string): Promise<AgentFiles> {
  const { id, canEdit } = await getApp(ctx, appId);
  return inTenant(ctx, async (tx) => {
    const { parts } = await partsFor(tx, ctx, { app: id });
    const [org] = await tx
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, ctx.organizationId));
    // Where an approval stands changes from day to day, and a file in a repo doesn't.
    const systems = parts.systems.map((s) => ({ ...s, state: null }));
    const { from, files } = writeAgentFiles(org?.name ?? "", { ...parts, systems }, withoutSecrets, hash);
    if (!canEdit) return { files, copies: null };
    const [last] = await tx
      .select({ seen: scan.agentFiles })
      .from(scan)
      .where(
        and(
          eq(scan.organizationId, ctx.organizationId),
          eq(scan.appId, id),
          eq(scan.kind, "code"),
          isNotNull(scan.agentFiles),
        ),
      )
      .orderBy(desc(scan.createdAt))
      .limit(1);
    const copies = last?.seen?.map(
      (s): AgentFileCopy => ({
        path: s.path,
        state: s.from === null ? "broken" : s.from !== from ? "outdated" : s.edited ? "edited" : "current",
      }),
    );
    return { files, copies: copies ?? null };
  });
}
