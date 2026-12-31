import { type Db, schema, withScope } from "@palouse/db";
import {
  AGENTS_MAX,
  type AgentAccess,
  type AgentAsking,
  type ConnectedAgent,
  type Organization,
} from "@palouse/schemas";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireAnyModule } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { listOrganizations } from "./members.ts";

const { agentConnection, member, oauthClient, oauthConsent, oauthRefreshToken, user } = schema;
type Row = typeof agentConnection.$inferSelect;
const NAME_MAX = 80;
const LAST_USED_MINUTES = 10;

/**
 * Agents sign in through Better Auth, which knows nothing about organizations. It keeps one piece of text of ours with
 * what the person allowed and with every token that follows from it. This is that text: it names the connection. A token
 * is only as good as the connection it names, so deleting that row ends all of them.
 */
export type AgentRef = { organizationId: string; id: string };
export const writeAgentRef = ({ organizationId, id }: AgentRef) => `${organizationId}/${id}`;
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const REF = new RegExp(`^(${UUID})/(${UUID})$`);
export function readAgentRef(text: unknown): AgentRef | null {
  const [, organizationId, id] = (typeof text === "string" && REF.exec(text)) || [];
  return organizationId && id ? { organizationId, id } : null;
}

/** An agent chooses its own name, so it's one short line of ordinary characters. */
const shortName = (name: string | null) =>
  (name ?? "")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim()
    .slice(0, NAME_MAX)
    .trim() || "An agent without a name";
/** An agent whose id is an https address was read from there, so that website stands behind it. */
const websiteOf = (clientId: string) => {
  const url = URL.parse(clientId);
  return url?.protocol === "https:" ? url.hostname : null;
};

/** Who's asking to be connected. What it says about itself is a claim, so the page shows it as one. */
export async function agentAsking(
  db: Db,
  asked: { clientId: string; redirectUri: string; asksToWrite: boolean },
): Promise<AgentAsking> {
  const [client] = await db.select().from(oauthClient).where(eq(oauthClient.clientId, asked.clientId));
  if (!client || client.disabled) throw new AppError(404, "Palouse doesn't know this agent. Start again from there.");
  const to = URL.parse(asked.redirectUri);
  const web = to?.protocol === "https:" || to?.protocol === "http:";
  const here = !web || ["localhost", "127.0.0.1", "[::1]"].includes(to.hostname);
  return {
    name: shortName(client.name),
    website: websiteOf(client.clientId),
    returnsTo: here ? null : to.hostname,
    asksToWrite: asked.asksToWrite,
  };
}

const view = (row: Row, owner: string, ctx: Context): ConnectedAgent => ({
  id: row.id,
  name: row.name,
  website: row.website,
  access: row.access,
  owner,
  isYours: row.userId === ctx.user.id,
  connectedAt: row.connectedAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

/** Admins see everyone's, so they can disconnect one, as with API tokens. Everyone else sees their own. */
export async function listAgents(ctx: Context): Promise<ConnectedAgent[]> {
  const rows = await inTenant(ctx, (tx) =>
    tx
      .select({ agent: agentConnection, owner: user.name })
      .from(agentConnection)
      .innerJoin(user, eq(user.id, agentConnection.userId))
      .where(
        and(
          eq(agentConnection.organizationId, ctx.organizationId),
          ctx.role === "admin" ? undefined : eq(agentConnection.userId, ctx.user.id),
        ),
      )
      .orderBy(desc(agentConnection.connectedAt), desc(agentConnection.id)),
  );
  return rows.map((r) => view(r.agent, r.owner, ctx));
}

const mineWith = (ctx: Context, clientId: string) =>
  and(
    eq(agentConnection.organizationId, ctx.organizationId),
    eq(agentConnection.userId, ctx.user.id),
    eq(agentConnection.clientId, clientId),
  );

/** The connection this agent already has with this person here, or the id a new one will get. */
export async function agentIdFor(ctx: Context, clientId: string): Promise<string> {
  requireAnyModule(ctx);
  const mine = await inTenant(ctx, (tx) =>
    tx
      .select({ id: agentConnection.id, clientId: agentConnection.clientId })
      .from(agentConnection)
      .where(and(eq(agentConnection.organizationId, ctx.organizationId), eq(agentConnection.userId, ctx.user.id))),
  );
  const found = mine.find((c) => c.clientId === clientId);
  if (!found && mine.length >= AGENTS_MAX) {
    throw new AppError(409, `You have ${AGENTS_MAX} connected agents. Disconnect one you don't use first.`);
  }
  return found?.id ?? crypto.randomUUID();
}

/** Called once the person has allowed it. From here on its tokens work. */
export function connectAgent(
  ctx: Context,
  { id, clientId, access }: { id: string; clientId: string; access: AgentAccess },
): Promise<void> {
  return inTenant(ctx, async (tx) => {
    // Locked, so that leaving or connecting twice at the same moment can't end up half done.
    const [me] = await tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, ctx.organizationId), eq(member.userId, ctx.user.id)))
      .for("update");
    if (!me) throw new AppError(403, "You aren't a member of this organization");
    const [client] = await tx.select().from(oauthClient).where(eq(oauthClient.clientId, clientId));
    if (!client) throw notFound("Agent");
    const about = { name: shortName(client.name), website: websiteOf(clientId), access };
    const [before] = await tx.select().from(agentConnection).where(mineWith(ctx, clientId));
    if (before && before.id !== id) throw new AppError(409, "This agent was just connected. Start again from there.");
    if (before) {
      await tx
        .update(agentConnection)
        .set({ ...about, connectedAt: new Date() })
        .where(mineWith(ctx, clientId));
    } else {
      await tx
        .insert(agentConnection)
        .values({ id, organizationId: ctx.organizationId, userId: ctx.user.id, clientId, ...about });
    }
    await audit(tx, ctx, {
      action: "agent.connected",
      entity: { type: "agent", id, name: about.name },
      ...(before ? { before: { access: before.access } } : {}),
      after: { access },
    });
  });
}

export function disconnectAgent(ctx: Context, id: string): Promise<void> {
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .delete(agentConnection)
      .where(
        and(
          eq(agentConnection.organizationId, ctx.organizationId),
          eq(agentConnection.id, id),
          ctx.role === "admin" ? undefined : eq(agentConnection.userId, ctx.user.id),
        ),
      )
      .returning();
    if (!row) throw notFound("Connected agent");
    // They already stopped working. This leaves nothing behind.
    const ref = writeAgentRef(row);
    await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.referenceId, ref));
    await tx.delete(oauthConsent).where(eq(oauthConsent.referenceId, ref));
    await audit(tx, ctx, { action: "agent.disconnected", entity: { type: "agent", id, name: row.name } });
  });
}

/**
 * Works out who an agent acts for, on every call. Like an API token, the role comes from the membership as it is now.
 * Null when it was disconnected, the person left, or the organization is closed. `canWrite` is what the token allows:
 * the connection has to allow it too, so choosing less access later counts for tokens that are already out.
 */
export async function openAgent(
  db: Db,
  { ref, userId, clientId, canWrite }: { ref: unknown; userId: string; clientId: string; canWrite: boolean },
): Promise<{ ctx: Context; org: Organization; twoStep: boolean } | null> {
  const wanted = readAgentRef(ref);
  if (!wanted) return null;
  const { organizationId, id } = wanted;
  const now = new Date();
  const old = new Date(now.getTime() - LAST_USED_MINUTES * 60_000);
  const org = (await listOrganizations(db, userId)).find((o) => o.id === organizationId);
  const [who] = await db.select().from(user).where(eq(user.id, userId));
  if (!org || !who) return null;
  const found = await withScope(db, { organizationId }, async (tx) => {
    const itself = and(
      eq(agentConnection.organizationId, organizationId),
      eq(agentConnection.id, id),
      eq(agentConnection.userId, userId),
      eq(agentConnection.clientId, clientId),
    );
    const [row] = await tx.select().from(agentConnection).where(itself);
    if (row && (!row.lastUsedAt || row.lastUsedAt < old)) {
      await tx
        .update(agentConnection)
        .set({ lastUsedAt: now })
        .where(and(itself, or(isNull(agentConnection.lastUsedAt), lt(agentConnection.lastUsedAt, old))));
    }
    return row;
  });
  if (!found) return null;
  const scope = canWrite && found.access === "write" ? "write" : "read";
  return {
    ctx: {
      db,
      organizationId,
      user: { id: who.id, name: who.name, email: who.email },
      role: org.role,
      modules: org.modules,
      // Everything an API token isn't allowed to do, an agent isn't either.
      token: { id, name: `agent: ${found.name}`, scope, appId: null },
      readOnly: scope === "read",
    },
    org,
    twoStep: who.twoFactorEnabled,
  };
}

/** Whether a connection is still there, for refusing to give an agent another token. */
export async function agentIsConnected(db: Db, ref: unknown, userId: string): Promise<boolean> {
  const wanted = readAgentRef(ref);
  if (!wanted) return false;
  if (!(await listOrganizations(db, userId)).some((o) => o.id === wanted.organizationId)) return false;
  const rows = await withScope(db, { organizationId: wanted.organizationId }, (tx) =>
    tx
      .select({ id: agentConnection.id })
      .from(agentConnection)
      .where(
        and(
          eq(agentConnection.organizationId, wanted.organizationId),
          eq(agentConnection.id, wanted.id),
          eq(agentConnection.userId, userId),
        ),
      ),
  );
  return rows.length > 0;
}
