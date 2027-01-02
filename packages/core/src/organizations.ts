import { schema, type Tx } from "@palouse/db";
import {
  KEEP_DELETED_MONTHS,
  MODULES,
  type Module,
  type OnboardingInput,
  type ReviewDays,
  type UpdateOrganizationInput,
} from "@palouse/schemas";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { moveReviews, reviewDays } from "./app-owners.ts";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { claimAddress, slugify } from "./slug.ts";
import { addStarters } from "./standards.ts";

const { identityConnection, invitation, member, organization, organizationSettings, scan, sourceConnection, user } =
  schema;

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

async function saveModules(tx: Tx, ctx: Context, modules: Module[]) {
  await tx
    .insert(organizationSettings)
    .values({ organizationId: ctx.organizationId, modules })
    .onConflictDoUpdate({ target: organizationSettings.organizationId, set: { modules } });
}

/** Turning one off only hides it, so the ones that build on Systems keep what was chosen for them. */
async function changeModules(tx: Tx, ctx: Context, org: { id: string; name: string }, wanted: ModuleChanges) {
  const [settings] = await tx
    .select()
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, ctx.organizationId));
  const before = settings?.modules ?? [];
  const after = MODULES.filter((m) => wanted[m] ?? before.includes(m));
  if (after.length === before.length && after.every((m) => before.includes(m))) return;
  await saveModules(tx, ctx, after);
  await audit(tx, ctx, {
    action: "organization.modules_changed",
    entity: { type: "organization", id: org.id, name: org.name },
    before: { modules: before },
    after: { modules: after },
  });
}
async function changeBaseImages(tx: Tx, ctx: Context, org: { id: string; name: string }, wanted: string[]) {
  const [settings] = await tx
    .select()
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, ctx.organizationId));
  const before = settings?.baseImages ?? [];
  const after = [...new Set(wanted)];
  if (after.join("\n") === before.join("\n")) return;
  await tx
    .insert(organizationSettings)
    .values({ organizationId: ctx.organizationId, baseImages: after })
    .onConflictDoUpdate({ target: organizationSettings.organizationId, set: { baseImages: after } });
  await audit(tx, ctx, {
    action: "organization.base_images_changed",
    entity: { type: "organization", id: org.id, name: org.name },
    before: { baseImages: before },
    after: { baseImages: after },
  });
}

async function changeReviewOfPushes(tx: Tx, ctx: Context, org: { id: string; name: string }, wanted: boolean) {
  const [settings] = await tx
    .select({ on: organizationSettings.aiReviewPushes })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, ctx.organizationId));
  const before = settings?.on ?? false;
  if (wanted === before) return;
  await tx
    .insert(organizationSettings)
    .values({ organizationId: ctx.organizationId, aiReviewPushes: wanted })
    .onConflictDoUpdate({ target: organizationSettings.organizationId, set: { aiReviewPushes: wanted } });
  await audit(tx, ctx, {
    action: "organization.ai_review_changed",
    entity: { type: "organization", id: org.id, name: org.name },
    before: { aiReviewPushes: before },
    after: { aiReviewPushes: wanted },
  });
}

async function changeSelfApproval(tx: Tx, ctx: Context, org: { id: string; name: string }, wanted: boolean) {
  const [settings] = await tx
    .select({ on: organizationSettings.selfApproval })
    .from(organizationSettings)
    .where(eq(organizationSettings.organizationId, ctx.organizationId));
  const before = settings?.on ?? false;
  if (wanted === before) return;
  await tx
    .insert(organizationSettings)
    .values({ organizationId: ctx.organizationId, selfApproval: wanted })
    .onConflictDoUpdate({ target: organizationSettings.organizationId, set: { selfApproval: wanted } });
  await audit(tx, ctx, {
    action: "organization.self_approval_changed",
    entity: { type: "organization", id: org.id, name: org.name },
    before: { selfApproval: before },
    after: { selfApproval: wanted },
  });
}

/** "Team" alone would read as a team of people in the activity log. */
const AUDIT_NAME = { personal: "personalDays", team: "teamDays", "business-critical": "criticalDays" } as const;

async function changeReviewDays(tx: Tx, ctx: Context, org: { id: string; name: string }, wanted: ReviewDays) {
  const before = await reviewDays(tx, ctx.organizationId);
  const changed = (Object.keys(wanted) as (keyof ReviewDays)[]).filter((tier) => wanted[tier] !== before[tier]);
  if (!changed.length) return;
  await tx
    .insert(organizationSettings)
    .values({ organizationId: ctx.organizationId, reviewDays: wanted })
    .onConflictDoUpdate({ target: organizationSettings.organizationId, set: { reviewDays: wanted } });
  await moveReviews(tx, ctx.organizationId, before, wanted);
  const only = (days: ReviewDays) => Object.fromEntries(changed.map((tier) => [AUDIT_NAME[tier], days[tier]]));
  await audit(tx, ctx, {
    action: "organization.review_days_changed",
    entity: { type: "organization", id: org.id, name: org.name },
    before: only(before),
    after: only(wanted),
  });
}

type ModuleChanges = NonNullable<UpdateOrganizationInput["modules"]>;

/** The address follows the name, but a change such as capital letters doesn't move it. */
export async function rename(
  tx: Tx,
  who: Pick<Context, "organizationId" | "user">,
  org: { id: string; name: string },
  name: string,
) {
  if (name === org.name) return;
  await tx.update(organization).set({ name }).where(eq(organization.id, who.organizationId));
  if (slugify(name) !== slugify(org.name)) {
    await claimAddress(tx, { id: org.id, name }, (step, slug) =>
      step.update(organization).set({ slug }).where(eq(organization.id, who.organizationId)),
    );
  }
  await audit(tx, who, {
    action: "organization.renamed",
    entity: { type: "organization", id: org.id, name },
    before: { name: org.name },
    after: { name },
  });
}

export function updateOrganization(ctx: Context, input: UpdateOrganizationInput) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const org = await lock(tx, ctx);
    const { name = org.name, requireTwoStep = org.requireTwoStep, aiReview = org.aiReview } = input;
    await tx.update(organization).set({ requireTwoStep, aiReview }).where(eq(organization.id, ctx.organizationId));
    await rename(tx, ctx, org, name);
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
    // Turning the review off takes this along, so that turning it on again starts with the least.
    const pushes = aiReview ? input.aiReviewPushes : false;
    if (pushes !== undefined) await changeReviewOfPushes(tx, ctx, { id: org.id, name }, pushes);
    if (input.selfApproval !== undefined) {
      await changeSelfApproval(tx, ctx, { id: org.id, name }, input.selfApproval);
    }
    if (input.reviewDays) await changeReviewDays(tx, ctx, { id: org.id, name }, input.reviewDays);
    if (input.baseImages) await changeBaseImages(tx, ctx, { id: org.id, name }, input.baseImages);
    if (input.modules) await changeModules(tx, ctx, { id: org.id, name }, input.modules);
  });
}

/** The first choices for a new organization. Works once: afterwards each has its own page, which asks for a code. */
export function finishOnboarding(ctx: Context, input: OnboardingInput) {
  requireRole(ctx, "admin");
  return inTenant(ctx, async (tx) => {
    const org = await lock(tx, ctx);
    if (org.onboardedAt) throw new AppError(409, "This organization is already set up. Change it in its settings.");
    const { requireTwoStep, modules = [] } = input;
    await tx
      .update(organization)
      .set({ requireTwoStep, onboardedAt: new Date() })
      .where(eq(organization.id, ctx.organizationId));
    await audit(tx, ctx, {
      action: "organization.set_up",
      entity: { type: "organization", id: org.id, name: org.name },
      after: { requireTwoStep, modules },
    });
    await saveModules(tx, ctx, modules);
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
    // And can't read their apps in Entra.
    await tx.delete(identityConnection).where(eq(identityConnection.organizationId, ctx.organizationId));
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
