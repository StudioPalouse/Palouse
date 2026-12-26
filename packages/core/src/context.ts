import { type Db, type Tx, withScope } from "@palouse/db";
import type { Role, TokenScope } from "@palouse/schemas";
import { AppError } from "./errors.ts";

/** Who is asking, and for which organization. Built from a checked membership, never from request input. */
export type Context = {
  db: Db;
  organizationId: string;
  user: { id: string; name: string; email: string };
  role: Role;
  /** Set when a script or an agent is acting for the person. */
  token?: { id: string; name: string; scope: TokenScope };
};

export const inTenant = <T>(ctx: Context, run: (tx: Tx) => Promise<T>) =>
  withScope(ctx.db, { organizationId: ctx.organizationId }, run);

export function requireRole(ctx: Context, ...roles: Role[]) {
  if (!roles.includes(ctx.role)) throw new AppError(403, `Only ${roles.join("s and ")}s can do this`);
}
