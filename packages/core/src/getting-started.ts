import { schema } from "@palouse/db";
import type { GettingStarted } from "@palouse/schemas";
import { moduleOn } from "@palouse/schemas";
import { and, count, eq, gt, type SQL } from "drizzle-orm";
import { type Context, inTenant, requireAnyModule, requireRole } from "./context.ts";
import { listedSystems, withoutOwner } from "./system-access.ts";

const { invitation, member, organizationSettings, system } = schema;

/** What's left before the list of systems is useful. For admins, because they're the ones who can do it. */
export function getGettingStarted(ctx: Context): Promise<GettingStarted> {
  requireAnyModule(ctx);
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const systems = async (where?: SQL) =>
      (
        await tx
          .select({ n: count() })
          .from(system)
          .where(and(listedSystems(ctx), where))
      )[0]?.n ?? 0;
    const [settings] = await tx
      .select({ dismissedAt: organizationSettings.checklistDismissedAt })
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, ctx.organizationId));
    const [members] = await tx.select({ n: count() }).from(member).where(eq(member.organizationId, ctx.organizationId));
    const [invited] = await tx
      .select({ n: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, ctx.organizationId),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, new Date()),
        ),
      );
    const any = (await systems()) > 0;
    const nobodys = await systems(withoutOwner(tx));
    const steps = {
      systems: any,
      owners: any && nobodys === 0,
      team: (members?.n ?? 0) > 1 || (invited?.n ?? 0) > 0,
    };
    return {
      show: moduleOn(ctx.modules, "systems") && !settings?.dismissedAt && !Object.values(steps).every(Boolean),
      steps,
      withoutOwner: nobodys,
    };
  });
}

/** For every admin here. It says nothing about the organization's data, so it isn't in the activity log. */
export function dismissGettingStarted(ctx: Context): Promise<void> {
  requireAnyModule(ctx);
  requireRole(ctx, "admin");
  const checklistDismissedAt = new Date();
  return inTenant(ctx, async (tx) => {
    await tx
      .insert(organizationSettings)
      .values({ organizationId: ctx.organizationId, checklistDismissedAt })
      .onConflictDoUpdate({ target: organizationSettings.organizationId, set: { checklistDismissedAt } });
  });
}
