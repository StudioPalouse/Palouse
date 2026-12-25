import { schema, type Tx } from "@palouse/db";
import { KEEP_DELETED_MONTHS, type OnboardingInput, type UpdateOrganizationInput } from "@palouse/schemas";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { claimAddress, slugify } from "./slug.ts";
import { addStarters } from "./standards.ts";

const { invitation, member, organization, scan, sourceConnection, user } = schema;

async function lock(tx: Tx, ctx: Context) {
  const [org] = await tx
    .select()
    .from(organization)
    .where(and(eq(organization.id, ctx.organizationId), isNull(organization.deletedAt)))
    .for("update");
  if (!org) throw notFound("Organization");
  // Check again now that it's locked: the person asking may have just lost the role.
  const [me] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, ctx.organizationId), eq(member.userId, ctx.user.id)));
  if (me?.role !== "admin") throw new AppError(403, "Only admins can do this");
  return org;
}

export function updateOrganization(ctx: Context, input: UpdateOrganizationInput) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const org = await lock(tx, ctx);
    const { name = org.name, requireTwoStep = org.requireTwoStep, aiReview = org.aiReview } = input;
    await tx
      .update(organization)
      .set({ name, requireTwoStep, aiReview })
      .where(eq(organization.id, ctx.organizationId));
    // The address follows the name, but a change such as capital letters doesn't move it.
    if (slugify(name) !== slugify(org.name)) {
      await claimAddress(tx, { id: org.id, name }, (step, slug) =>
        step.update(organization).set({ slug }).where(eq(organization.id, ctx.organizationId)),
      );
    }
    if (name !== org.name) {
      await audit(tx, ctx, {
        action: "organization.renamed",
        entity: { type: "organization", id: org.id, name },
        before: { name: org.name },
        after: { name },
      });
    }
    if (requireTwoStep !== org.requireTwoStep) {
      await audit(tx, ctx, {
        action: "organization.two_step_changed",
        entity: { type: "organization", id: org.id, name },
        before: { requireTwoStep: org.requireTwoStep },
        after: { requireTwoStep },
      });
    }
    if (aiReview !== org.aiReview) {
      await audit(tx, ctx, {
        action: "organization.ai_review_changed",
        entity: { type: "organization", id: org.id, name },
        before: { aiReview: org.aiReview },
        after: { aiReview },
      });
    }
  });
}

/** The first choices for a new organization. Works once: afterwards each has its own page, which asks for a code. */
export function finishOnboarding(ctx: Context, input: OnboardingInput) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const org = await lock(tx, ctx);
    if (org.onboardedAt) throw new AppError(409, "This organization is already set up. Change it in its settings.");
    const { requireTwoStep } = input;
    await tx
      .update(organization)
      .set({ requireTwoStep, onboardedAt: new Date() })
      .where(eq(organization.id, ctx.organizationId));
    await audit(tx, ctx, {
      action: "organization.set_up",
      entity: { type: "organization", id: org.id, name: org.name },
      after: { requireTwoStep },
    });
    await addStarters(tx, ctx, input.standards);
  });
}

/**
 * Closes the organization to everyone right away. Its data stays for six months, in case this was a
 * mistake, and is then erased by erase_deleted_organizations() in the database.
 */
export function deleteOrganization(ctx: Context, typedName: string) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const org = await lock(tx, ctx);
    if (typedName !== org.name.trim()) {
      throw new AppError(400, `Type the name exactly as it's written: ${org.name}`);
    }
    const deletedAt = new Date();
    await tx.update(organization).set({ deletedAt }).where(eq(organization.id, ctx.organizationId));
    await tx
      .update(invitation)
      .set({ status: "revoked" })
      .where(
        and(eq(invitation.organizationId, ctx.organizationId), inArray(invitation.status, ["pending", "requested"])),
      );
    await tx
      .update(scan)
      .set({ status: "failed", error: "The organization was deleted", finishedAt: deletedAt, leaseUntil: null })
      .where(and(eq(scan.organizationId, ctx.organizationId), inArray(scan.status, ["queued", "running"])));
    // So that Palouse can't read their repos anymore.
    await tx.delete(sourceConnection).where(eq(sourceConnection.organizationId, ctx.organizationId));
    await audit(tx, ctx, {
      action: "organization.deleted",
      entity: { type: "organization", id: org.id, name: org.name },
    });
    const admins = await tx
      .select({ email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, ctx.organizationId), eq(member.role, "admin")));
    const erasedOn = new Date(deletedAt);
    erasedOn.setUTCMonth(erasedOn.getUTCMonth() + KEEP_DELETED_MONTHS);
    return { name: org.name, admins: admins.map((a) => a.email), erasedOn };
  });
}
