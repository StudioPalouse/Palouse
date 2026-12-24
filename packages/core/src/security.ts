import { createHash } from "node:crypto";
import { type Db, schema } from "@palouse/db";
import { and, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import { AppError } from "./errors.ts";

const { attempt, securityEvent, session, verification } = schema;

const keyOf = (name: string) => createHash("sha256").update(name.toLowerCase()).digest("hex");

/**
 * Counts one try and says whether it's still within the limit. Kept in the database, so a
 * restart or a second server doesn't start the count again. Names are hashed.
 */
export async function withinLimit(db: Db, name: string, limit: { max: number; minutes: number }): Promise<boolean> {
  const windowStart = sql`now() - make_interval(mins => ${limit.minutes})`;
  const [row] = await db
    .insert(attempt)
    .values({ key: keyOf(name), count: 1 })
    .onConflictDoUpdate({
      target: attempt.key,
      set: {
        count: sql`case when ${attempt.startedAt} < ${windowStart} then 1 else ${attempt.count} + 1 end`,
        startedAt: sql`case when ${attempt.startedAt} < ${windowStart} then now() else ${attempt.startedAt} end`,
      },
    })
    .returning({ count: attempt.count });
  return !!row && row.count <= limit.max;
}
export async function limit(db: Db, name: string, rule: { max: number; minutes: number; message: string }) {
  if (!(await withinLimit(db, name, rule))) throw new AppError(429, rule.message);
}
export const clearLimit = (db: Db, name: string) => db.delete(attempt).where(eq(attempt.key, keyOf(name)));

export type SecurityEvent = {
  type:
    | "sign_in"
    | "sign_out"
    | "password_reset_requested"
    | "password_reset"
    | "password_changed"
    | "two_step_started"
    | "two_step_on"
    | "two_step_off"
    | "two_step_code"
    | "backup_code"
    | "backup_codes_replaced"
    | "refused";
  ok: boolean;
  userId?: string | undefined;
  /** What was typed at sign-in, which may not belong to anyone. */
  email?: string | undefined;
  ip?: string | undefined;
  userAgent?: string | undefined;
  detail?: string | undefined;
};
/** For working out what happened to an account. The app can add to this and never read, change or delete it. */
export const recordSecurityEvent = (db: Db, event: SecurityEvent) =>
  db.insert(securityEvent).values({
    ...event,
    email: event.email?.slice(0, 254),
    userAgent: event.userAgent?.slice(0, 300),
    detail: event.detail?.slice(0, 200),
  });

const CONFIRMED_MINUTES = 15;
/** Whether the person proved who they are lately, by signing in or by entering a code. */
export async function confirmedRecently(db: Db, sessionId: string) {
  const since = new Date(Date.now() - CONFIRMED_MINUTES * 60_000);
  const [row] = await db
    .select({ id: session.id })
    .from(session)
    .where(and(eq(session.id, sessionId), or(gt(session.createdAt, since), gt(session.confirmedAt, since))));
  return !!row;
}
export const confirmSession = (db: Db, sessionId: string) =>
  db.update(session).set({ confirmedAt: new Date() }).where(eq(session.id, sessionId));
export const endOtherSessions = (db: Db, current: { id: string; userId: string }) =>
  db.delete(session).where(and(eq(session.userId, current.userId), ne(session.id, current.id)));

/** Run daily. Sign-in records go after a year, everything else once it has expired. */
export async function deleteExpired(db: Db) {
  const now = new Date();
  await db.delete(session).where(lt(session.expiresAt, now));
  await db.delete(verification).where(lt(verification.expiresAt, now));
  await db.delete(attempt).where(lt(attempt.startedAt, new Date(now.getTime() - 2 * 86_400_000)));
  await db.execute(sql`select delete_old_security_events()`);
}
