import { migrate } from "@palouse/db/migrate";
import { UNNAMED_ORGANIZATION } from "@palouse/schemas";
import { bootstrap } from "./bootstrap.ts";
import { invitationEmail, invitationUrl, mailConfig, sendMail } from "./mail.ts";

const env = process.env;
const { MIGRATION_DATABASE_URL, DATABASE_URL, STAFF_DATABASE_URL } = env;
if (!MIGRATION_DATABASE_URL || !DATABASE_URL) throw new Error("Set MIGRATION_DATABASE_URL and DATABASE_URL");
// Checked first, so a missing key stops here and not after an invitation was made.
const mail = mailConfig(env);

await migrate(MIGRATION_DATABASE_URL, DATABASE_URL, STAFF_DATABASE_URL || undefined);
console.log("Database is up to date");

if (env.PALOUSE_ADMIN_EMAIL) {
  const first = await bootstrap(MIGRATION_DATABASE_URL, {
    organization: env.PALOUSE_ORG_NAME || UNNAMED_ORGANIZATION,
    adminEmail: env.PALOUSE_ADMIN_EMAIL,
  });
  if (first) {
    const url = invitationUrl(new URL(env.PALOUSE_BASE_URL || "http://localhost:3100").origin, first.token);
    await sendMail(invitationEmail({ to: first.email, organization: first.organization, url }), mail);
  }
}
