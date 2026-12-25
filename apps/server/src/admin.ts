import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deleteExpiredSignIns, ensureFirstStaff } from "@palouse/core";
import { assertRestrictedRole, createDb } from "@palouse/db";
import { createAdminServer, createStaffAuth } from "./admin-app.ts";
import { config } from "./config.ts";
import { run } from "./run.ts";

/** The admin portal at admin.palouse.ai. Only the hosted Palouse runs it. See docs/operations.md. */
const customerUrl = process.env.PALOUSE_CUSTOMER_URL;
if (!customerUrl) throw new Error("Set PALOUSE_CUSTOMER_URL to the address customers use");

// Few connections, because the database is small and shares them with the customer app.
const db = createDb(config.databaseUrl, 3);
const accounts = createDb(config.databaseUrl, 3, "staff");
await assertRestrictedRole(db, "palouse_staff");
if (process.env.PALOUSE_STAFF_EMAIL) await ensureFirstStaff(accounts, process.env.PALOUSE_STAFF_EMAIL);

const webRoot = fileURLToPath(new URL("../../web/dist-admin", import.meta.url));
const app = createAdminServer({
  db,
  accounts,
  auth: createStaffAuth(accounts, config),
  config: { ...config, customerUrl },
  ...(existsSync(webRoot) ? { webRoot } : {}),
});
run(app, {
  config,
  cleanUp: () => deleteExpiredSignIns(accounts),
  close: () => Promise.all([db.close(), accounts.close()]),
});
