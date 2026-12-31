import { schema } from "@palouse/db";
import { and, eq, gt, isNull, or, type SQL, sql } from "drizzle-orm";

const { finding, waiver } = schema;
const rank = (column: typeof finding.severity | typeof waiver.severity) =>
  sql`array_position(array['critical', 'high', 'medium', 'low'], ${column})`;

/**
 * Joins the answer that stands for a finding: a reviewer accepted it for now, or said that it's not a problem. Worked out
 * when it's read, so it stops on time by itself. It also stops when the finding is more serious than what was accepted.
 * There's never more than one.
 */
export const standing = and(
  eq(waiver.organizationId, finding.organizationId),
  eq(waiver.findingId, finding.id),
  eq(waiver.state, "approved"),
  or(isNull(waiver.expiresAt), gt(waiver.expiresAt, sql`now()`)),
  sql`${rank(finding.severity)} >= ${rank(waiver.severity)}`,
);
const stands = sql`exists (select 1 from ${waiver} where ${standing})`;
export const notStanding: SQL = sql`not ${stands}`;
/** Someone still has to act on it. A finding can be open in the code and accepted by a reviewer. */
export const isOpen = and(eq(finding.state, "open"), notStanding);
