import { randomUUID } from "node:crypto";
import { newInvitationToken, slugify } from "@palouse/core";
import { createDb, schema } from "@palouse/db";
import { and, eq } from "drizzle-orm";

/**
 * First run: create the organization and invite its first admin. Runs again on
 * later starts with a fresh link until someone has an account, then never again.
 * Uses the owner login, because no tenant exists yet.
 */
export async function bootstrap(ownerUrl: string, input: { organization: string; adminEmail: string }) {
  const db = createDb(ownerUrl, 1);
  const { invitation, organization, user } = schema;
  try {
    const [anyone] = await db.select({ id: user.id }).from(user).limit(1);
    if (anyone) return null;
    return await db.transaction(async (tx) => {
      let [org] = await tx.select().from(organization).limit(1);
      if (!org) {
        const name = input.organization;
        [org] = await tx
          .insert(organization)
          .values({ id: randomUUID(), name, slug: slugify(name) })
          .returning();
      }
      if (!org) throw new Error("Could not create the organization");
      const email = input.adminEmail.trim().toLowerCase();
      await tx
        .update(invitation)
        .set({ status: "revoked" })
        .where(and(eq(invitation.organizationId, org.id), eq(invitation.status, "pending")));
      const { token, tokenHash, expiresAt } = newInvitationToken();
      await tx.insert(invitation).values({ organizationId: org.id, email, role: "admin", tokenHash, expiresAt });
      return { token, email, organization: org.name };
    });
  } finally {
    await db.close();
  }
}
