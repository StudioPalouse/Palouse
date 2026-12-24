import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate as run } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** Runs migrations as the database owner, and keeps the app's restricted login in step with DATABASE_URL. */
export async function migrate(ownerUrl: string, appUrl: string) {
  const app = new URL(appUrl);
  const login = decodeURIComponent(app.username);
  const password = decodeURIComponent(app.password);
  if (login !== "palouse_app") throw new Error("The user in DATABASE_URL must be palouse_app");
  if (!password) throw new Error("DATABASE_URL needs a password");

  const client = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    // One migration at a time, even if two deploys overlap.
    await client`select pg_advisory_lock(727001)`;
    const [{ exists } = { exists: false }] = await client<{ exists: boolean }[]>`
      select exists (select 1 from pg_roles where rolname = 'palouse_app')`;
    if (!exists) await client.unsafe("create role palouse_app");
    const [{ statement } = { statement: "" }] = await client<{ statement: string }[]>`
      select format('alter role palouse_app login nosuperuser nobypassrls nocreatedb nocreaterole password %L', ${password}::text) as statement`;
    await client.unsafe(statement);
    await run(drizzle(client), { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  } finally {
    await client.end();
  }
}
