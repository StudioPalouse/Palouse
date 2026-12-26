import { createHash, randomUUID } from "node:crypto";
import { schema, type Tx } from "@palouse/db";
import type { AuditCheck, AuditEvent } from "@palouse/schemas";
import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { type Context, inTenant, requireRole } from "./context.ts";

const { auditEvent, user } = schema;
type Row = typeof auditEvent.$inferSelect;
type Values = Record<string, unknown>;

const FIRST = "0".repeat(64);

/** JSON with sorted keys, because Postgres doesn't keep key order in jsonb. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hashOf(row: Omit<Row, "hash">) {
  return createHash("sha256")
    .update(canonical({ ...row, at: row.at.toISOString(), before: row.before ?? null, after: row.after ?? null }))
    .digest("hex");
}

/** Call in the same transaction as the change, so neither can exist without the other. */
export async function audit(
  tx: Tx,
  /** The id is empty when Palouse did it by itself, such as finishing a scan. */
  ctx: { organizationId: string; user: { id: string | null; name: string }; token?: { name: string } },
  event: { action: string; entity: { type: string; id: string; name: string }; before?: Values; after?: Values },
) {
  // Writers in one organization take turns, so the chain never forks.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`audit:${ctx.organizationId}`}, 0))`);
  const [last] = await tx
    .select({ seq: auditEvent.seq, hash: auditEvent.hash })
    .from(auditEvent)
    .where(eq(auditEvent.organizationId, ctx.organizationId))
    .orderBy(desc(auditEvent.seq))
    .limit(1);
  const row = {
    id: randomUUID(),
    organizationId: ctx.organizationId,
    seq: (last?.seq ?? 0) + 1,
    at: new Date(),
    actorUserId: ctx.user.id,
    actorName: ctx.token ? `${ctx.user.name} (token: ${ctx.token.name})` : ctx.user.name,
    action: event.action,
    entityType: event.entity.type,
    entityId: event.entity.id,
    entityName: event.entity.name,
    before: event.before ?? null,
    after: event.after ?? null,
    prevHash: last?.hash ?? FIRST,
  };
  await tx.insert(auditEvent).values({ ...row, hash: hashOf(row) });
}

/** Only the fields that changed, or null if none did. */
export function diff(before: Values, after: Values) {
  const keys = Object.keys(after).filter((k) => canonical(before[k]) !== canonical(after[k]));
  if (!keys.length) return null;
  const pick = (from: Values) => Object.fromEntries(keys.map((k) => [k, from[k] ?? null]));
  return { before: pick(before), after: pick(after) };
}

export async function listAudit(ctx: Context, opts: { before?: number; limit?: number } = {}): Promise<AuditEvent[]> {
  requireRole(ctx, "admin", "reviewer");
  const rows = await inTenant(ctx, (tx) =>
    tx
      .select({ event: auditEvent, actorEmail: user.email })
      .from(auditEvent)
      .leftJoin(user, eq(user.id, auditEvent.actorUserId))
      .where(
        and(
          eq(auditEvent.organizationId, ctx.organizationId),
          opts.before ? lt(auditEvent.seq, opts.before) : undefined,
        ),
      )
      .orderBy(desc(auditEvent.seq))
      .limit(opts.limit ?? 50),
  );
  // Two people can share a name, so the address says which one it was.
  return rows.map(({ event: { organizationId, actorUserId, prevHash, hash, ...row }, actorEmail }) => ({
    ...row,
    actorEmail,
    at: row.at.toISOString(),
  }));
}

/**
 * Recompute the whole chain. Reports the first event that was changed, reordered or taken out of the middle.
 * It can't tell if the newest events were cut off the end, because nothing after them points back.
 */
export async function verifyAudit(ctx: Context): Promise<AuditCheck> {
  requireRole(ctx, "admin", "reviewer");
  return inTenant(ctx, async (tx) => {
    let prev = { seq: 0, hash: FIRST };
    for (;;) {
      const rows = await tx
        .select()
        .from(auditEvent)
        .where(and(eq(auditEvent.organizationId, ctx.organizationId), gt(auditEvent.seq, prev.seq)))
        .orderBy(asc(auditEvent.seq))
        .limit(1000);
      for (const { hash, ...row } of rows) {
        if (row.seq !== prev.seq + 1 || row.prevHash !== prev.hash || hashOf(row) !== hash) {
          return { ok: false, brokenAt: prev.seq + 1 };
        }
        prev = { seq: row.seq, hash };
      }
      if (rows.length < 1000) return { ok: true, count: prev.seq };
    }
  });
}
