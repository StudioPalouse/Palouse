import { randomUUID } from "node:crypto";
import { type Db, schema, setScope, type Tx } from "@palouse/db";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Context } from "./context.ts";
import { AppError } from "./errors.ts";
import { newInvitationToken } from "./members.ts";
import { notify } from "./notifications.ts";
import { claimAddress } from "./slug.ts";
import { domainOf, isWorkEmail, WORK_EMAIL } from "./work-email.ts";

const { invitation, member, organization, person, user } = schema;
const ASK_DAYS = 30;

/**
 * The organization that signed up with this address's domain. Only call it for an address whose owner
 * proved they can read its mail: it tells them that their company uses Palouse.
 */
async function organizationOf(tx: Tx, email: string) {
  if (!isWorkEmail(email)) throw new AppError(400, WORK_EMAIL);
  const domain = domainOf(email);
  await setScope(tx, { domain });
  const [org] = await tx
    .select()
    .from(organization)
    .where(and(eq(organization.domain, domain), isNull(organization.deletedAt)));
  return org ?? null;
}

export function previewSignUp(db: Db, email: string) {
  return db.transaction(async (tx) => {
    const org = await organizationOf(tx, email);
    const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
    return { email, hasAccount: !!existing, organizationName: org?.name ?? null };
  });
}

/** The first person from a company sets up its organization and becomes its admin. */
export function createOrganization(db: Db, who: Context["user"], name: string) {
  return db.transaction(async (tx) => {
    const domain = domainOf(who.email);
    // Two people from one company could do this at the same moment. The second waits, then finds the first's.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`domain:${domain}`}, 0))`);
    const taken = await organizationOf(tx, who.email);
    if (taken) throw new AppError(409, `${taken.name} is already on Palouse. Ask to join it instead.`);
    const id = randomUUID();
    await setScope(tx, { organizationId: id });
    await claimAddress(tx, { id, name }, (step, slug) => step.insert(organization).values({ id, name, domain, slug }));
    await tx.insert(member).values({ organizationId: id, userId: who.id, role: "admin" });
    await tx.insert(person).values({ organizationId: id, name: who.name, email: who.email, userId: who.id });
    await audit(
      tx,
      { organizationId: id, user: who },
      { action: "organization.created", entity: { type: "organization", id, name }, after: { domain } },
    );
    return { organizationId: id };
  });
}

/**
 * Someone else from a company that's already here asks to be let in. An admin decides. Until then it's an
 * invitation that nobody holds a link for.
 */
export function askToJoin(db: Db, email: string) {
  return db.transaction(async (tx) => {
    const org = await organizationOf(tx, email);
    if (!org) throw new AppError(409, "Nobody from your company is on Palouse yet. Open the link again to set it up.");
    await setScope(tx, { organizationId: org.id });
    // One at a time for each organization, so pressing the button twice asks once.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ask:${org.id}`}, 0))`);
    const [joined] = await tx
      .select({ id: member.id })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, org.id), eq(user.email, email)));
    if (joined) throw new AppError(409, `You're already in ${org.name}. Sign in to open it.`);
    const [open] = await tx
      .select({ status: invitation.status })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, org.id),
          eq(invitation.email, email),
          inArray(invitation.status, ["pending", "requested"]),
          gt(invitation.expiresAt, new Date()),
        ),
      );
    if (open?.status === "pending") {
      throw new AppError(409, `${org.name} already invited you. Look for the email, or ask an admin to send it again.`);
    }
    const admins = await tx
      .select({ id: user.id, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, org.id), eq(member.role, "admin")));
    if (open) return { organizationName: org.name, slug: org.slug, tell: [] };
    const [row] = await tx
      .insert(invitation)
      .values({
        organizationId: org.id,
        email,
        role: "member",
        status: "requested",
        tokenHash: newInvitationToken().tokenHash,
        expiresAt: new Date(Date.now() + ASK_DAYS * 86_400_000),
      })
      .returning({ id: invitation.id });
    if (!row) throw new Error("The request was not saved");
    await audit(
      tx,
      { organizationId: org.id, user: { id: null, name: "" } },
      { action: "member.asked", entity: { type: "invitation", id: row.id } },
    );
    const ids = admins.map((a) => a.id);
    await notify(tx, org.id, ids, { type: "join_requested", detail: email });
    return { organizationName: org.name, slug: org.slug, tell: admins.map((a) => a.email) };
  });
}
