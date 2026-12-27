import { schema } from "@palouse/db";
import type { Entra } from "@palouse/ingest";
import { type FoundApp, type Integrations, systemKey, vendorKey, webUrl, withoutHidden } from "@palouse/schemas";
import { STARTER_SYSTEMS, STARTER_VENDORS, type StarterSystem } from "@palouse/schemas/starter-catalog";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";

const { identityConnection, system } = schema;
/** No tenant id: an entry in the activity log can't be taken out later. */
const NAME = "Microsoft Entra ID";
const mine = (ctx: Context) =>
  and(eq(identityConnection.organizationId, ctx.organizationId), eq(identityConnection.provider, "entra"));

function check(ctx: Context) {
  requireModule(ctx, "systems");
  requireRole(ctx, "admin");
}

export async function getIntegrations(ctx: Context, entra: Entra): Promise<Integrations> {
  check(ctx);
  const [row] = await inTenant(ctx, (tx) => tx.select().from(identityConnection).where(mine(ctx)));
  return {
    entra: {
      available: entra.configured,
      connection: row
        ? {
            tenantId: row.tenantId,
            connectedAt: row.createdAt.toISOString(),
            lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
          }
        : null,
    },
  };
}

/** Only call with a tenant that Microsoft confirmed this person administers. */
export function connectEntra(ctx: Context, tenantId: string): Promise<void> {
  check(ctx);
  return inTenant(ctx, async (tx) => {
    const fields = { tenantId, connectedBy: ctx.user.id, createdAt: new Date(), lastCheckedAt: null };
    const [row] = await tx
      .insert(identityConnection)
      .values({ organizationId: ctx.organizationId, provider: "entra", ...fields })
      .onConflictDoUpdate({ target: [identityConnection.organizationId, identityConnection.provider], set: fields })
      .returning({ id: identityConnection.id });
    if (!row) throw new Error("The connection wasn't saved");
    await audit(tx, ctx, {
      action: "connection.added",
      entity: { type: "connection", id: row.id, name: NAME },
      after: { provider: "entra" },
    });
  });
}

export function disconnectEntra(ctx: Context): Promise<void> {
  check(ctx);
  return inTenant(ctx, async (tx) => {
    const [row] = await tx.delete(identityConnection).where(mine(ctx)).returning({ id: identityConnection.id });
    if (!row) throw notFound("Connection");
    await audit(tx, ctx, { action: "connection.removed", entity: { type: "connection", id: row.id, name: NAME } });
  });
}

/** Words that admins add to an app's name and that aren't part of the product's. */
const NOISE = new Set("sso saml oidc oauth scim prod production sandbox test uat dev app login portal the".split(" "));
const appKey = (name: string) =>
  vendorKey(name.replace(/\([^()]*\)/g, " "))
    .split(" ")
    .filter((word) => !NOISE.has(word))
    .join(" ");
const starters = new Map(STARTER_SYSTEMS.map((s) => [appKey(s.name), s]));
const starterVendors = new Map(STARTER_VENDORS.map((name) => [vendorKey(name), name]));

/** The well-known system that an app is most likely to be ("Slack SSO"), or only its vendor ("Salesforce - Production"). */
export function matchApp(name: string): { system?: StarterSystem; vendor?: string } {
  const words = appKey(name).split(" ").filter(Boolean);
  // The longest start that fits, so "Zoom Video" is Zoom.
  const starts = words.map((_, i) => words.slice(0, words.length - i).join(" "));
  for (const start of starts) {
    const system = starters.get(start);
    if (system) return { system, vendor: system.vendor };
  }
  for (const start of starts) {
    const vendor = starterVendors.get(start);
    if (vendor) return { vendor };
  }
  return {};
}

/** What people here sign in to through Entra, and what each would be added as. Nothing is added until an admin picks. */
export async function findEntraApps(ctx: Context, entra: Entra): Promise<FoundApp[]> {
  check(ctx);
  const [connection] = await inTenant(ctx, (tx) => tx.select().from(identityConnection).where(mine(ctx)));
  if (!connection) throw new AppError(409, "Connect Microsoft Entra ID first");
  const apps = await entra.listApps(connection.tenantId);
  const here = await inTenant(ctx, async (tx) => {
    await tx
      .update(identityConnection)
      .set({ lastCheckedAt: new Date() })
      .where(and(mine(ctx), eq(identityConnection.id, connection.id)));
    return tx.select({ key: system.nameKey }).from(system).where(eq(system.organizationId, ctx.organizationId));
  });
  const have = new Set(here.map((s) => s.key));
  const found = new Map<string, FoundApp>();
  for (const app of apps) {
    const appName = withoutHidden(app.name).trim().slice(0, 120).toWellFormed().trim();
    if (!systemKey(appName)) continue;
    const match = matchApp(appName);
    const name = match.system?.name ?? appName;
    // One product often has several entries, for production and for testing.
    if (found.has(systemKey(name))) continue;
    // What someone typed at Microsoft becomes a link here, so it has to pass the same check as one typed here.
    const homepage = webUrl.safeParse(app.homepage).data;
    found.set(systemKey(name), {
      id: app.id,
      appName,
      name,
      vendorName: match.vendor ?? null,
      category: match.system?.category ?? null,
      url: match.system?.url ?? (homepage?.startsWith("https://") && homepage.length <= 500 ? homepage : null),
      known: !!match.system,
      listed: have.has(systemKey(name)) || have.has(systemKey(appName)),
    });
  }
  return [...found.values()].sort((a, b) => Number(a.listed) - Number(b.listed) || a.name.localeCompare(b.name));
}
