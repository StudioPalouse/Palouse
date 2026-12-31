import { createHash, randomBytes } from "node:crypto";
import { type Db, schema, setScope, type Tx, withScope } from "@palouse/db";
import type { CreateInvitationInput, Invitation, Member, Module, Organization, Role } from "@palouse/schemas";
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { notify } from "./notifications.ts";
import { rename } from "./organizations.ts";
import { endTwoStepSkip } from "./security.ts";

const {
  aiCouncilMember,
  apiToken,
  invitation,
  member,
  organization,
  organizationSettings,
  person,
  session,
  twoFactor,
  user,
} = schema;
const INVITE_DAYS = 7;
/** Sent and not used yet, or asked for and not answered. */
const waiting = inArray(invitation.status, ["pending", "requested"]);

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export function newInvitationToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000) };
}

/** The ones this person can open. Every request is checked against this list, so leaving one out closes it. */
export function listOrganizations(db: Db, userId: string): Promise<Organization[]> {
  return withScope(db, { userId }, (tx) =>
    tx
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        role: member.role,
        requireTwoStep: organization.requireTwoStep,
        aiReview: organization.aiReview,
        modules: sql<Module[]>`coalesce(${organizationSettings.modules}, '{}')`,
        aiReviewPushes: sql<boolean>`coalesce(${organizationSettings.aiReviewPushes}, false)`,
        selfApproval: sql<boolean>`coalesce(${organizationSettings.selfApproval}, false)`,
        baseImages: sql<string[]>`coalesce(${organizationSettings.baseImages}, '[]'::jsonb)`,
        onCouncil: sql<boolean>`coalesce(${organizationSettings.modules} @> '{systems,ai}', false) and exists (
          select 1 from ${aiCouncilMember} seat
          where seat.organization_id = ${organization.id} and seat.user_id = ${userId})`,
        onboarded: sql<boolean>`${organization.onboardedAt} is not null`,
      })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .leftJoin(organizationSettings, eq(organizationSettings.organizationId, organization.id))
      .where(and(eq(member.userId, userId), isNull(organization.deletedAt), isNull(organization.suspendedAt)))
      .orderBy(asc(member.createdAt)),
  );
}
/** The names of the person's organizations that Studio Palouse closed, so the web app can say why they can't get in. */
export async function listSuspended(db: Db, userId: string): Promise<string[]> {
  const rows = await withScope(db, { userId }, (tx) =>
    tx
      .select({ name: organization.name })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(member.userId, userId), isNull(organization.deletedAt), isNotNull(organization.suspendedAt)))
      .orderBy(asc(organization.name)),
  );
  return rows.map((o) => o.name);
}

export async function listMembers(ctx: Context): Promise<Member[]> {
  const rows = await inTenant(ctx, (tx) =>
    tx
      .select({ member, name: user.name, email: user.email, twoStep: user.twoFactorEnabled })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, ctx.organizationId))
      .orderBy(asc(user.name)),
  );
  return rows.map((r) => ({
    id: r.member.id,
    name: r.name,
    email: r.email,
    role: r.member.role,
    joinedAt: r.member.createdAt.toISOString(),
    isYou: r.member.userId === ctx.user.id,
    twoStep: r.twoStep,
  }));
}

/** Locks the member list, so two admins can't remove each other at the same moment and leave none. */
async function memberForChange(tx: Tx, ctx: Context, id: string, losesAdmin: boolean) {
  const rows = await tx.select().from(member).where(eq(member.organizationId, ctx.organizationId)).for("update");
  const found = rows.find((m) => m.id === id);
  if (!found) throw notFound("Member");
  // Check again now that the list is locked: the person asking may have just lost the role.
  if (rows.find((m) => m.userId === ctx.user.id)?.role !== "admin") throw new AppError(403, "Only admins can do this");
  if (losesAdmin && found.role === "admin" && rows.filter((m) => m.role === "admin").length === 1) {
    throw new AppError(409, "Make someone else an admin first. An organization needs at least one.");
  }
  const [who] = await tx.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, found.userId));
  return { ...found, name: who?.name ?? "", email: who?.email ?? "" };
}

/** Someone who stops being an admin shouldn't leave a way back in. */
const revokeInvitationsFrom = (tx: Tx, ctx: Context, userId: string) =>
  tx
    .update(invitation)
    .set({ status: "revoked" })
    .where(
      and(
        eq(invitation.organizationId, ctx.organizationId),
        eq(invitation.invitedBy, userId),
        eq(invitation.status, "pending"),
      ),
    );

export function changeRole(ctx: Context, id: string, role: Role) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const target = await memberForChange(tx, ctx, id, role !== "admin");
    if (target.role === role) return;
    await tx
      .update(member)
      .set({ role })
      .where(and(eq(member.organizationId, ctx.organizationId), eq(member.id, id)));
    if (target.role === "admin") await revokeInvitationsFrom(tx, ctx, target.userId);
    await audit(tx, ctx, {
      action: "member.role_changed",
      entity: { type: "user", id: target.userId },
      before: { role: target.role },
      after: { role },
    });
    if (target.userId !== ctx.user.id) {
      await notify(tx, ctx.organizationId, [target.userId], { type: "role_changed", detail: role });
    }
  });
}

export function removeMember(ctx: Context, id: string) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const target = await memberForChange(tx, ctx, id, true);
    await tx.delete(member).where(and(eq(member.organizationId, ctx.organizationId), eq(member.id, id)));
    await revokeInvitationsFrom(tx, ctx, target.userId);
    // They stay in the directory as an owner, without a login.
    await tx
      .update(person)
      .set({ userId: null })
      .where(and(eq(person.organizationId, ctx.organizationId), eq(person.userId, target.userId)));
    await audit(tx, ctx, {
      action: "member.removed",
      entity: { type: "user", id: target.userId },
      before: { role: target.role },
    });
  });
}

/**
 * For someone who lost their phone and backup codes. They set up a new one the next time they sign in.
 * An account can belong to several organizations, and one can't weaken it for the others.
 */
export function resetTwoStep(ctx: Context, id: string) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const target = await memberForChange(tx, ctx, id, false);
    if (target.userId === ctx.user.id) throw new AppError(409, "Change your own from your account page");
    if ((await listOrganizations(ctx.db, target.userId)).length > 1) {
      throw new AppError(409, "They belong to another organization too, so an admin here can't reset it.");
    }
    await tx.delete(twoFactor).where(eq(twoFactor.userId, target.userId));
    await tx.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, target.userId));
    await endTwoStepSkip(tx, target.userId);
    await tx.delete(session).where(eq(session.userId, target.userId));
    await tx
      .delete(apiToken)
      .where(and(eq(apiToken.organizationId, ctx.organizationId), eq(apiToken.userId, target.userId)));
    // This entry also ends the agents they connected here. See 0024_connected_agents.sql.
    await audit(tx, ctx, { action: "member.two_step_reset", entity: { type: "user", id: target.userId } });
    return { name: target.name, email: target.email };
  });
}

export async function listInvitations(ctx: Context): Promise<Invitation[]> {
  requireRole(ctx, "admin");
  const rows = await inTenant(ctx, (tx) =>
    tx
      .select()
      .from(invitation)
      .where(and(eq(invitation.organizationId, ctx.organizationId), waiting, gt(invitation.expiresAt, new Date())))
      .orderBy(asc(invitation.email)),
  );
  return rows.map((i) => ({
    id: i.id,
    email: i.email,
    role: i.role,
    requested: i.status === "requested",
    expiresAt: i.expiresAt.toISOString(),
  }));
}

/** Returns the token once. Only its hash is stored. A new invitation replaces an earlier one. */
export function createInvitation(ctx: Context, input: CreateInvitationInput) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const [existing] = await tx
      .select({ id: member.id })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, ctx.organizationId), eq(user.email, input.email)));
    if (existing) throw new AppError(409, "That person is already a member");
    await tx
      .update(invitation)
      .set({ status: "revoked" })
      .where(and(eq(invitation.organizationId, ctx.organizationId), eq(invitation.email, input.email), waiting));
    const { token, tokenHash, expiresAt } = newInvitationToken();
    const [row] = await tx
      .insert(invitation)
      .values({
        organizationId: ctx.organizationId,
        email: input.email,
        role: input.role,
        tokenHash,
        expiresAt,
        invitedBy: ctx.user.id,
      })
      .returning();
    const [org] = await tx.select().from(organization).where(eq(organization.id, ctx.organizationId));
    if (!row || !org) throw new Error("Invitation was not created");
    await audit(tx, ctx, {
      action: "member.invited",
      entity: { type: "invitation", id: row.id },
      after: { role: row.role },
    });
    return {
      token,
      organizationName: org.name,
      invitation: {
        id: row.id,
        email: row.email,
        role: row.role,
        requested: false,
        expiresAt: expiresAt.toISOString(),
      },
    };
  });
}

export function revokeInvitation(ctx: Context, id: string) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const [row] = await tx
      .update(invitation)
      .set({ status: "revoked" })
      .where(and(eq(invitation.organizationId, ctx.organizationId), eq(invitation.id, id), waiting))
      .returning();
    if (!row) throw notFound("Invitation");
    await audit(tx, ctx, {
      action: "invitation.revoked",
      entity: { type: "invitation", id },
    });
  });
}

const INVALID = "This invitation has expired or was already used. Ask for a new one.";

/** Reads an invitation using only the link, then moves the transaction into its organization. */
async function openInvitation(tx: Tx, token: string) {
  const tokenHash = hashToken(token);
  await setScope(tx, { invitationHash: tokenHash });
  const [row] = await tx.select().from(invitation).where(eq(invitation.tokenHash, tokenHash));
  if (row?.status !== "pending" || row.expiresAt < new Date()) throw new AppError(404, INVALID);
  await setScope(tx, { organizationId: row.organizationId });
  const [org] = await tx.select().from(organization).where(eq(organization.id, row.organizationId));
  if (!org || org.deletedAt) throw new AppError(404, INVALID);
  // Only setup makes an invitation that nobody sent, for the person who then names the organization.
  const firstAdmin = !row.invitedBy && row.role === "admin" && !org.onboardedAt;
  return { row, org, firstAdmin };
}

export function previewInvitation(db: Db, token: string) {
  return db.transaction(async (tx) => {
    const { row, org, firstAdmin } = await openInvitation(tx, token);
    const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, row.email));
    return { email: row.email, role: row.role, organizationName: org.name, hasAccount: !!existing, firstAdmin };
  });
}

export function acceptInvitation(db: Db, token: string, who: Context["user"], organizationName?: string) {
  return db.transaction(async (tx) => {
    const { row, org, firstAdmin } = await openInvitation(tx, token);
    if (organizationName && !firstAdmin) throw new AppError(403, "Only the first admin can name the organization here");
    if (row.email !== who.email.toLowerCase()) {
      throw new AppError(403, `This invitation is for ${row.email}. Sign in with that address to accept it.`);
    }
    // Claim it first: the link works once, even if it's opened twice at the same moment.
    const claimed = await tx
      .update(invitation)
      .set({ status: "accepted" })
      .where(
        and(
          eq(invitation.organizationId, org.id),
          eq(invitation.id, row.id),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, new Date()),
        ),
      )
      .returning({ id: invitation.id });
    if (!claimed.length) throw new AppError(404, INVALID);
    const [joined] = await tx
      .insert(member)
      .values({ organizationId: org.id, userId: who.id, role: row.role })
      .onConflictDoNothing()
      .returning();
    if (!joined) return { organizationId: org.id };
    // Link them to anything already registered under their email.
    await tx
      .insert(person)
      .values({ organizationId: org.id, name: who.name, email: row.email, userId: who.id })
      .onConflictDoUpdate({ target: [person.organizationId, person.email], set: { userId: sql`excluded.user_id` } });
    await audit(
      tx,
      { organizationId: org.id, user: who },
      { action: "member.joined", entity: { type: "user", id: who.id }, after: { role: row.role } },
    );
    if (organizationName) await rename(tx, { organizationId: org.id, user: who }, org, organizationName);
    await notify(tx, org.id, [row.invitedBy], { type: "member_joined", detail: who.name });
    return { organizationId: org.id };
  });
}
