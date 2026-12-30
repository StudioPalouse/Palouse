import { schema } from "@palouse/db";
import { and, eq, or, type SQL } from "drizzle-orm";
import type { Context } from "./context.ts";

const { app, person } = schema;

/** Findings say what's wrong with an app, so members see only those of apps they added or own. */
export const visibleTo = (ctx: Context): SQL | undefined =>
  ctx.role === "member" ? or(eq(app.createdBy, ctx.user.id), eq(person.userId, ctx.user.id)) : undefined;
export const ownerJoin = and(eq(person.organizationId, app.organizationId), eq(person.id, app.ownerId));
