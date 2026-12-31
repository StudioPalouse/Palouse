import { type Db, type Tx, withScope } from "@palouse/db";
import { anyModuleOn, type Module, moduleOn, type Role, type TokenScope } from "@palouse/schemas";
import { AppError } from "./errors.ts";

/** Who is asking, and for which organization. Built from a checked membership, never from request input. */
export type Context = {
  db: Db;
  organizationId: string;
  user: { id: string; name: string; email: string };
  role: Role;
  /** The ones an admin chose. */
  modules: Module[];
  /** Set when a script or an agent is acting for the person. */
  token?: { id: string; name: string; scope: TokenScope; appId: string | null };
  /** The database refuses every change. For agents and tokens that may only read, whatever they manage to call. */
  readOnly?: boolean;
};

/** What Postgres answers when a read-only transaction tries to change something. */
const refusedChange = (error: unknown): boolean =>
  error instanceof Error && ((error as { code?: string }).code === "25006" || refusedChange(error.cause));

export async function inTenant<T>(ctx: Context, run: (tx: Tx) => Promise<T>): Promise<T> {
  const scope = { organizationId: ctx.organizationId };
  if (!ctx.readOnly) return withScope(ctx.db, scope, run);
  try {
    return await withScope(ctx.db, scope, run, { readOnly: true });
  } catch (error) {
    if (refusedChange(error)) throw new AppError(403, "This connection can only read");
    throw error;
  }
}

export function requireRole(ctx: Context, ...roles: Role[]) {
  if (!roles.includes(ctx.role)) throw new AppError(403, `Only ${roles.join("s and ")}s can do this`);
}

/** A part that's off isn't there, for anyone. */
/** For what every module shares. */
export function requireAnyModule(ctx: Context) {
  if (!anyModuleOn(ctx.modules)) throw new AppError(404, "Your organization doesn't use this part of Palouse");
}
export function requireModule(ctx: Context, module: Module) {
  if (!moduleOn(ctx.modules, module)) throw new AppError(404, "Your organization doesn't use this part of Palouse");
}
