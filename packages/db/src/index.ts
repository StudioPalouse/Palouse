import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export { schema };

/** `schemaName` is where tables are looked for, when that isn't the usual place. */
export function createDb(url: string, max = 10, schemaName?: string) {
  const client = postgres(url, {
    max,
    onnotice: () => {},
    ...(schemaName ? { connection: { search_path: schemaName } } : {}),
  });
  return Object.assign(drizzle(client, { schema }), { close: () => client.end() });
}
export type Db = ReturnType<typeof createDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * What a transaction may see. Row-level security reads these settings, so a
 * query that forgets its organization filter still can't cross tenants.
 * userId and invitationHash only allow reading a person's own memberships and
 * the one invitation they hold the link for. tokenHash only allows reading the
 * API token that was sent. domain only allows reading the
 * organization that signed up with it. installationId only allows reading the
 * connections to the GitHub account that a signed message came from. worker
 * only allows seeing which scans and jobs are waiting, and running the jobs
 * that belong to no organization.
 */
export type Scope = {
  organizationId?: string;
  userId?: string;
  invitationHash?: string;
  tokenHash?: string;
  domain?: string;
  installationId?: string;
  worker?: true;
};

export async function setScope(tx: Tx, scope: Scope) {
  await tx.execute(sql`select
    set_config('app.organization_id', ${scope.organizationId ?? ""}, true),
    set_config('app.user_id', ${scope.userId ?? ""}, true),
    set_config('app.invitation_hash', ${scope.invitationHash ?? ""}, true),
    set_config('app.token_hash', ${scope.tokenHash ?? ""}, true),
    set_config('app.sign_up_domain', ${scope.domain ?? ""}, true),
    set_config('app.installation_id', ${scope.installationId ?? ""}, true),
    set_config('app.worker', ${scope.worker ? "on" : ""}, true)`);
}

export function withScope<T>(db: Db, scope: Scope, run: (tx: Tx) => Promise<T>, { readOnly = false } = {}): Promise<T> {
  return db.transaction(
    async (tx) => {
      await setScope(tx, scope);
      return run(tx);
    },
    readOnly ? { accessMode: "read only" } : undefined,
  );
}

/** Refuse to run as the wrong login, or as one that row-level security doesn't apply to. */
export async function assertRestrictedRole(db: Db, login: "palouse_app" | "palouse_staff") {
  const [row] = await db.execute<{ unsafe: boolean }>(sql`
    select current_user <> ${login} or r.rolsuper or r.rolbypassrls or exists (
      select 1 from pg_tables t where t.schemaname = 'public' and pg_has_role(current_user, t.tableowner, 'member')
    ) as unsafe from pg_roles r where r.rolname = current_user`);
  if (row?.unsafe !== false) {
    throw new Error(`DATABASE_URL must use the restricted login ${login}, not the database owner. See .env.example.`);
  }
}
