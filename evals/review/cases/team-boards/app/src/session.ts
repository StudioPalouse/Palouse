import type { Context, Next } from "hono";
import { getSignedCookie } from "hono/cookie";
import { sql } from "./db.ts";

export type Person = { id: string; teamId: string };
export type Env = { Variables: { person: Person } };

export async function signedIn(c: Context<Env>, next: Next) {
  const id = await getSignedCookie(c, process.env.COOKIE_KEY ?? "", "sid");
  const [person] = id ? await sql<Person[]>`select id, team_id as "teamId" from person where session_id = ${id}` : [];
  if (!person) return c.json({ error: "Sign in first" }, 401);
  c.set("person", person);
  await next();
}
