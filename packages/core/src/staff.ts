import { randomUUID } from "node:crypto";
import { type Db, schema, setScope, type Tx } from "@palouse/db";
import {
  type AddStaffInput,
  type Customer,
  type CustomerChange,
  type CustomerDetail,
  type CustomerList,
  KEEP_DELETED_MONTHS,
  type MemberChange,
  type StaffAction,
  type StaffJobs,
  type StaffMember,
} from "@palouse/schemas";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { AppError, notFound } from "./errors.ts";
import { endTwoStepSkip } from "./security.ts";

/**
 * For the admin portal, which people at Studio Palouse use to run the hosted version. Everything here needs the
 * palouse_staff login. The database decides what that can see and change, in the migration called "staff".
 */
export type StaffContext = {
  /** Reads across customers. */
  db: Db;
  /** The same login, looking at staff accounts instead of customers' ones. */
  accounts: Db;
  user: { id: string; name: string; email: string };
};

const { apiToken, member, organization, scan, session, staffAction, twoFactor, user } = schema;
/** What customers see in their activity log instead of the name of whoever did it. */
const US = { id: null, name: "Palouse Support" };
const LIST_MAX = 200;

type Raw = Record<string, unknown>;
const iso = (value: unknown) => (value ? new Date(String(value)).toISOString() : null);
/** Someone with two-step sign-in is only in once they've entered a code. Both kinds carry the person's id then. */
const signedIn = sql`e.ok and e.type in ('sign_in', 'two_step_code', 'backup_code')`;

function customerOf(row: Raw): Customer {
  return {
    id: String(row.id),
    name: String(row.name),
    domain: row.domain ? String(row.domain) : null,
    state: row.deleted_at ? "deleted" : row.suspended_at ? "suspended" : "active",
    createdAt: iso(row.created_at) ?? "",
    people: Number(row.people),
    apps: Number(row.apps),
    scans: Number(row.scans),
    failedScans: Number(row.failed_scans),
    lastSignInAt: iso(row.last_sign_in_at),
  };
}
const customers = (where: ReturnType<typeof sql>) => sql`
  select o.*,
    (select count(*) from member m where m.organization_id = o.id) as people,
    (select count(*) from app a where a.organization_id = o.id and a.retired_at is null) as apps,
    s.scans, s.failed_scans,
    (select max(e.at) from security_event e join member m on m.user_id = e.user_id
      where m.organization_id = o.id and ${signedIn}) as last_sign_in_at
  from organization o
  cross join lateral (
    select count(*) as scans, count(*) filter (where status = 'failed') as failed_scans
    from scan where organization_id = o.id and created_at > now() - interval '30 days'
  ) s
  where ${where}
  order by o.created_at desc, o.id
  limit ${LIST_MAX}`;

export async function listCustomers(ctx: StaffContext, search: string): Promise<CustomerList> {
  const q = search.toLowerCase();
  const matches = sql`(${q} = '' or position(${q} in lower(o.name)) > 0 or position(${q} in coalesce(o.domain, '')) > 0
    or exists (select 1 from member m join "user" u on u.id = m.user_id
      where m.organization_id = o.id and position(${q} in lower(u.email)) > 0))`;
  const [rows, [totals]] = await Promise.all([
    ctx.db.execute<Raw>(customers(matches)),
    ctx.db.execute<Raw>(sql`select
      (select count(*) from organization o where ${matches}) as matching,
      (select count(*) from organization where deleted_at is null and suspended_at is null) as active,
      (select count(*) from organization where deleted_at is null and suspended_at is not null) as suspended,
      (select count(*) from organization where created_at > now() - interval '30 days') as recent,
      (select count(distinct m.user_id) from member m join organization o on o.id = m.organization_id
        where o.deleted_at is null) as people,
      (select count(*) from scan where created_at > now() - interval '7 days') as scans,
      (select count(*) from scan where created_at > now() - interval '7 days' and status = 'failed') as failed_scans,
      (select count(*) from scan where status = 'queued') as waiting,
      (select min(created_at) from scan where status = 'queued') as waiting_since`),
  ]);
  return {
    customers: rows.map(customerOf),
    matching: Number(totals?.matching),
    totals: {
      active: Number(totals?.active),
      suspended: Number(totals?.suspended),
      recent: Number(totals?.recent),
      people: Number(totals?.people),
      scans: Number(totals?.scans),
      failedScans: Number(totals?.failed_scans),
      waiting: Number(totals?.waiting),
      waitingSince: iso(totals?.waiting_since),
    },
  };
}

export async function getCustomer(ctx: StaffContext, id: string): Promise<CustomerDetail> {
  const [[row], members, scans, actions] = await Promise.all([
    ctx.db.execute<Raw>(customers(sql`o.id = ${id}`)),
    ctx.db.execute<Raw>(sql`
      select m.id, m.role, m.created_at, u.name, u.email, u.two_factor_enabled,
        (select max(e.at) from security_event e where e.user_id = u.id and ${signedIn}) as last_sign_in_at
      from member m join "user" u on u.id = m.user_id where m.organization_id = ${id} order by lower(u.name), m.id`),
    ctx.db
      .select({
        id: scan.id,
        status: scan.status,
        error: scan.error,
        createdAt: scan.createdAt,
        startedAt: scan.startedAt,
        finishedAt: scan.finishedAt,
      })
      .from(scan)
      .where(eq(scan.organizationId, id))
      .orderBy(desc(scan.createdAt))
      .limit(20),
    listStaffActions(ctx, id),
  ]);
  if (!row) throw notFound("Organization");
  const erased = row.deleted_at ? new Date(String(row.deleted_at)) : null;
  erased?.setUTCMonth(erased.getUTCMonth() + KEEP_DELETED_MONTHS);
  return {
    ...customerOf(row),
    slug: String(row.slug),
    requireTwoStep: row.require_two_step === true,
    onboarded: !!row.onboarded_at,
    suspendedAt: iso(row.suspended_at),
    deletedAt: iso(row.deleted_at),
    erasedOn: erased?.toISOString() ?? null,
    members: members.map((m) => ({
      id: String(m.id),
      name: String(m.name),
      email: String(m.email),
      role: m.role as CustomerDetail["members"][number]["role"],
      twoStep: m.two_factor_enabled === true,
      joinedAt: iso(m.created_at) ?? "",
      lastSignInAt: iso(m.last_sign_in_at),
    })),
    recentScans: scans.map((s) => ({
      ...s,
      createdAt: s.createdAt.toISOString(),
      startedAt: iso(s.startedAt?.toISOString()),
      finishedAt: iso(s.finishedAt?.toISOString()),
    })),
    actions,
  };
}

export async function listStaffJobs(ctx: StaffContext): Promise<StaffJobs> {
  const [failed, [late]] = await Promise.all([
    ctx.db.execute<Raw>(sql`
      select j.id, j.type, j.attempts, j.finished_at, o.id as organization_id, o.name
      from job j left join organization o on o.id = j.organization_id
      where j.status = 'failed' order by j.finished_at desc limit 100`),
    ctx.db.execute<Raw>(sql`
      select count(*) as count from job j left join organization o on o.id = j.organization_id
      where j.status = 'queued' and j.run_at < now() - interval '1 hour'
        and o.suspended_at is null and o.deleted_at is null`),
  ]);
  return {
    failed: failed.map((j) => ({
      id: String(j.id),
      type: String(j.type),
      organization: j.organization_id ? { id: String(j.organization_id), name: String(j.name) } : null,
      attempts: Number(j.attempts),
      failedAt: iso(j.finished_at) ?? "",
    })),
    late: Number(late?.count),
  };
}

const record = (
  tx: Tx,
  ctx: StaffContext,
  values: Omit<typeof staffAction.$inferInsert, "staffId" | "staffName" | "id" | "at">,
) => tx.insert(staffAction).values({ ...values, staffId: ctx.user.id, staffName: ctx.user.name });

/** Changes one organization, and says so in the customer's activity log and in ours. */
export function changeCustomer(ctx: StaffContext, id: string, { change, reason }: CustomerChange) {
  return ctx.db.transaction(async (tx) => {
    await setScope(tx, { organizationId: id });
    const [org] = await tx.select().from(organization).where(eq(organization.id, id)).for("update");
    if (!org) throw notFound("Organization");
    const here = eq(organization.id, id);
    if (org.deletedAt && change !== "restore")
      throw new AppError(409, "This organization is deleted. Restore it first.");
    if (change === "suspend") {
      if (org.suspendedAt) throw new AppError(409, "It's already suspended");
      const now = new Date();
      await tx.update(organization).set({ suspendedAt: now }).where(here);
      // Nobody could see the results, and waiting scans would hold up everyone else's.
      await tx
        .update(scan)
        .set({ status: "failed", error: "The organization was suspended", finishedAt: now, leaseUntil: null })
        .where(and(eq(scan.organizationId, id), inArray(scan.status, ["queued", "running"])));
    } else if (change === "resume") {
      if (!org.suspendedAt) throw new AppError(409, "It isn't suspended");
      await tx.update(organization).set({ suspendedAt: null }).where(here);
    } else if (change === "restore") {
      if (!org.deletedAt) throw new AppError(409, "It isn't deleted");
      if (org.domain) {
        // The same turn-taking as signing up, so the company can't start again while this runs.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`domain:${org.domain}`}, 0))`);
        const [other] = await tx.execute<Raw>(
          sql`select name from organization where domain = ${org.domain} and deleted_at is null`,
        );
        if (other) {
          throw new AppError(409, `${other.name} signed up with ${org.domain} since then. Release its domain first.`);
        }
      }
      await tx.update(organization).set({ deletedAt: null }).where(here);
    } else {
      if (!org.domain) throw new AppError(409, "It has no domain to release");
      await tx.update(organization).set({ domain: null }).where(here);
    }
    const action = {
      suspend: "organization.suspended",
      resume: "organization.resumed",
      restore: "organization.restored",
      release_domain: "organization.domain_released",
    }[change];
    await audit(
      tx,
      { organizationId: id, user: US },
      {
        action,
        entity: { type: "organization", id, name: org.name },
        ...(change === "release_domain" ? { before: { domain: org.domain }, after: { domain: null } } : {}),
      },
    );
    await record(tx, ctx, { action, organizationId: id, target: org.name, reason });
  });
}

/** Helps one person with signing in. Their account may belong to several organizations, so each one's log says so. */
export function changeMember(ctx: StaffContext, id: string, memberId: string, { change, reason }: MemberChange) {
  return ctx.db.transaction(async (tx) => {
    const [who] = await tx
      .select({ userId: member.userId, name: user.name, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, id), eq(member.id, memberId)));
    if (!who) throw notFound("Member");
    if (change === "reset_two_step") {
      await tx.delete(twoFactor).where(eq(twoFactor.userId, who.userId));
      await tx.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, who.userId));
      await endTwoStepSkip(tx, who.userId);
    }
    await tx.delete(session).where(eq(session.userId, who.userId));
    const action = change === "reset_two_step" ? "member.two_step_reset" : "member.signed_out";
    const memberships = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, who.userId))
      // Always in the same order, so two of these can't wait for each other.
      .orderBy(asc(member.organizationId));
    for (const m of memberships) {
      await setScope(tx, { organizationId: m.organizationId });
      await tx
        .delete(apiToken)
        .where(and(eq(apiToken.organizationId, m.organizationId), eq(apiToken.userId, who.userId)));
      // This entry also ends the agents they connected there, which staff can't see. See 0024_connected_agents.sql.
      await audit(
        tx,
        { organizationId: m.organizationId, user: US },
        { action, entity: { type: "user", id: who.userId } },
      );
    }
    await record(tx, ctx, { action, organizationId: id, target: who.email, reason });
    return { email: who.email };
  });
}

export async function listStaffActions(ctx: StaffContext, organizationId?: string): Promise<StaffAction[]> {
  const rows = await ctx.db
    .select()
    .from(staffAction)
    .where(organizationId ? eq(staffAction.organizationId, organizationId) : undefined)
    .orderBy(desc(staffAction.at))
    .limit(100);
  return rows.map(({ staffId, ...row }) => ({ ...row, at: row.at.toISOString() }));
}

export async function listStaff(ctx: StaffContext): Promise<StaffMember[]> {
  const rows = await ctx.accounts.select().from(user).orderBy(asc(user.name));
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    twoStep: u.twoFactorEnabled,
    isYou: u.id === ctx.user.id,
  }));
}

/** They choose their own password from a link that only their mailbox gets. */
export function addStaff(ctx: StaffContext, input: AddStaffInput) {
  return ctx.accounts.transaction(async (tx) => {
    const [row] = await tx
      .insert(user)
      .values({ id: randomUUID(), ...input })
      .onConflictDoNothing()
      .returning({ id: user.id });
    if (!row) throw new AppError(409, "That person already has access");
    await record(tx, ctx, { action: "staff.added", target: input.email });
  });
}

export function removeStaff(ctx: StaffContext, id: string) {
  if (id === ctx.user.id) throw new AppError(409, "Ask someone else to remove you, so that somebody always has access");
  return ctx.accounts.transaction(async (tx) => {
    // Everyone's row, so two people can't remove each other at the same moment.
    const all = await tx.select({ id: user.id, email: user.email }).from(user).orderBy(asc(user.id)).for("update");
    const target = all.find((u) => u.id === id);
    if (!target || !all.some((u) => u.id === ctx.user.id)) throw notFound("Person");
    // Their sessions go with the account.
    await tx.delete(user).where(eq(user.id, id));
    await record(tx, ctx, { action: "staff.removed", target: target.email });
  });
}

/** Gives the first person access, once. After that, staff add each other. */
export async function ensureFirstStaff(accounts: Db, email: string) {
  await accounts.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(727002)`);
    const [anyone] = await tx.select({ id: user.id }).from(user).limit(1);
    if (anyone) return;
    const address = email.trim().toLowerCase();
    await tx.insert(user).values({ id: randomUUID(), name: address.split("@")[0] ?? address, email: address });
    await tx
      .insert(staffAction)
      .values({ staffId: "", staffName: "Palouse", action: "staff.added", target: address, reason: "First person" });
  });
}
