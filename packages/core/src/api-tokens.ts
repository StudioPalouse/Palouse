import { randomBytes } from "node:crypto";
import { type Db, schema, withScope } from "@palouse/db";
import {
  type ApiToken,
  type CreateTokenInput,
  type NewApiToken,
  type Organization,
  TOKENS_MAX,
} from "@palouse/schemas";
import { and, desc, eq, gt, isNull, lt, or } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { hashToken, listOrganizations } from "./members.ts";
import { scannable } from "./scans.ts";

const { apiToken, app, member, user } = schema;
type Row = typeof apiToken.$inferSelect;

/** The same start every time, so that tools which look for leaked secrets can recognize one. */
const PREFIX = "palouse_";
const SHAPE = /^palouse_[\w-]{43}$/;
const LAST_USED_MINUTES = 10;

const view = (row: Row, owner: string, ctx: Context, appName: string | null): ApiToken => ({
  id: row.id,
  name: row.name,
  scope: row.scope,
  app: row.appId && appName !== null ? { id: row.appId, name: appName } : null,
  ending: row.ending,
  owner,
  isYours: row.userId === ctx.user.id,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

/** Admins see everyone's, so they can remove one. Everyone else sees their own. */
export async function listTokens(ctx: Context): Promise<ApiToken[]> {
  const rows = await inTenant(ctx, (tx) =>
    tx
      .select({ token: apiToken, owner: user.name, app: app.name })
      .from(apiToken)
      .leftJoin(app, and(eq(app.organizationId, apiToken.organizationId), eq(app.id, apiToken.appId)))
      .innerJoin(user, eq(user.id, apiToken.userId))
      .where(
        and(
          eq(apiToken.organizationId, ctx.organizationId),
          ctx.role === "admin" ? undefined : eq(apiToken.userId, ctx.user.id),
        ),
      )
      .orderBy(desc(apiToken.createdAt), desc(apiToken.id)),
  );
  return rows.map((r) => view(r.token, r.owner, ctx, r.app));
}

/** Returns the token once. Only its hash is stored. */
export function createToken(ctx: Context, input: CreateTokenInput): Promise<NewApiToken> {
  return inTenant(ctx, async (tx) => {
    // Locked, so that two requests at once can't both be the last one allowed.
    const [me] = await tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, ctx.organizationId), eq(member.userId, ctx.user.id)))
      .for("update");
    if (!me) throw new AppError(403, "You aren't a member of this organization");
    const mine = await tx
      .select({ id: apiToken.id })
      .from(apiToken)
      .where(and(eq(apiToken.organizationId, ctx.organizationId), eq(apiToken.userId, ctx.user.id)));
    if (mine.length >= TOKENS_MAX) {
      throw new AppError(409, `You have ${TOKENS_MAX} tokens. Remove one you don't use first.`);
    }
    // Only someone who could scan it, so a token can never do more than its person.
    const about = input.appId ? await scannable(tx, ctx, input.appId) : null;
    const token = PREFIX + randomBytes(32).toString("base64url");
    const [row] = await tx
      .insert(apiToken)
      .values({
        organizationId: ctx.organizationId,
        userId: ctx.user.id,
        name: input.name,
        scope: input.scope,
        appId: about?.app.id ?? null,
        hash: hashToken(token),
        ending: token.slice(-4),
        expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
      })
      .returning();
    if (!row) throw new Error("Token was not created");
    await audit(tx, ctx, {
      action: "token.created",
      entity: { type: "token", id: row.id, name: row.name },
      after: { scope: row.scope, ...(about ? { app: about.app.name } : {}), expiresAt: row.expiresAt.toISOString() },
    });
    return { ...view(row, ctx.user.name, ctx, about?.app.name ?? null), token };
  });
}

export function deleteToken(ctx: Context, id: string): Promise<void> {
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .delete(apiToken)
      .where(
        and(
          eq(apiToken.organizationId, ctx.organizationId),
          eq(apiToken.id, id),
          ctx.role === "admin" ? undefined : eq(apiToken.userId, ctx.user.id),
        ),
      )
      .returning();
    if (!row) throw notFound("Token");
    await audit(tx, ctx, { action: "token.removed", entity: { type: "token", id, name: row.name } });
  });
}

/**
 * Works out who a token acts for. The role comes from the membership as it is now, so a change or a removal
 * counts from the next request. Null when the token is unknown, has expired, or its organization is closed.
 */
export async function openToken(
  db: Db,
  token: string,
): Promise<{ ctx: Context; org: Organization; twoStep: boolean } | null> {
  if (!SHAPE.test(token)) return null;
  const hash = hashToken(token);
  const now = new Date();
  const [found] = await withScope(db, { tokenHash: hash }, (tx) =>
    tx
      .select()
      .from(apiToken)
      .where(and(eq(apiToken.hash, hash), gt(apiToken.expiresAt, now))),
  );
  if (!found) return null;
  const org = (await listOrganizations(db, found.userId)).find((o) => o.id === found.organizationId);
  const [who] = await db.select().from(user).where(eq(user.id, found.userId));
  if (!org || !who) return null;
  const old = new Date(now.getTime() - LAST_USED_MINUTES * 60_000);
  if (!found.lastUsedAt || found.lastUsedAt < old) {
    await withScope(db, { organizationId: org.id }, (tx) =>
      tx
        .update(apiToken)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(apiToken.organizationId, org.id),
            eq(apiToken.id, found.id),
            or(isNull(apiToken.lastUsedAt), lt(apiToken.lastUsedAt, old)),
          ),
        ),
    );
  }
  return {
    ctx: {
      db,
      organizationId: org.id,
      user: { id: who.id, name: who.name, email: who.email },
      role: org.role,
      modules: org.modules,
      token: { id: found.id, name: found.name, scope: found.scope, appId: found.appId },
      readOnly: found.scope !== "write" && found.scope !== "results:write",
    },
    org,
    twoStep: who.twoFactorEnabled,
  };
}
