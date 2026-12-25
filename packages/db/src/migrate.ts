import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate as run } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

type Login = "palouse_app" | "palouse_staff";
function passwordIn(url: string, login: Login, setting: string) {
  const { username, password } = new URL(url);
  if (decodeURIComponent(username) !== login) throw new Error(`The user in ${setting} must be ${login}`);
  if (!password) throw new Error(`${setting} needs a password`);
  return decodeURIComponent(password);
}

/**
 * Runs migrations as the database owner, and keeps the restricted logins in step with their addresses. Without
 * `staffUrl` nobody can sign in to the database as the admin portal, which is how a self-hosted Palouse runs.
 */
export async function migrate(ownerUrl: string, appUrl: string, staffUrl?: string) {
  const passwords: Record<Login, string | null> = {
    palouse_app: passwordIn(appUrl, "palouse_app", "DATABASE_URL"),
    palouse_staff: staffUrl ? passwordIn(staffUrl, "palouse_staff", "STAFF_DATABASE_URL") : null,
  };
  const client = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    // One migration at a time, even if two deploys overlap.
    await client`select pg_advisory_lock(727001)`;
    for (const [login, password] of Object.entries(passwords)) {
      const [{ exists } = { exists: false }] = await client<{ exists: boolean }[]>`
        select exists (select 1 from pg_roles where rolname = ${login})`;
      if (!exists) await client.unsafe(`create role ${login}`);
      const rights = "nosuperuser nobypassrls nocreatedb nocreaterole";
      const [{ statement } = { statement: "" }] = await client<{ statement: string }[]>`
        select format(${`alter role ${login} ${password ? "login" : "nologin"} ${rights} password %L`}, ${password}::text) as statement`;
      await client.unsafe(statement);
    }
    await run(drizzle(client), { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  } finally {
    await client.end();
  }
}
